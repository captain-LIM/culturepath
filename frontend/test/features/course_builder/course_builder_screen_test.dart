import 'dart:convert';

import 'package:culturepath/features/course_builder/data/course_model.dart';
import 'package:culturepath/features/course_builder/data/course_repository.dart';
import 'package:culturepath/features/course_builder/data/place_item.dart';
import 'package:culturepath/features/course_builder/presentation/course_builder_screen.dart';
import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _AssetLoader extends AssetLoader {
  const _AssetLoader();

  @override
  Future<Map<String, dynamic>> load(String path, Locale locale) async {
    final contents = await rootBundle.loadString(
      '$path/${locale.languageCode}.json',
      cache: false,
    );
    return (jsonDecode(contents) as Map).cast<String, dynamic>();
  }
}

class _RecordingCourseRepository extends CourseRepository {
  final List<CourseItem> created = [];
  int updateCalls = 0;

  @override
  Future<bool> isLoggedIn() async => true;

  @override
  Future<CourseItem> createCourse(CourseItem course) async {
    created.add(course);
    return CourseItem(
      id: created.length,
      title: course.title,
      description: course.description,
      isPublic: course.isPublic,
      tracks: course.tracks,
      isOwner: true,
    );
  }

  @override
  Future<CourseItem> updateCourse(CourseItem course) async {
    updateCalls += 1;
    return course;
  }
}

PlaceItem _place(String id) => PlaceItem(
      contentId: id,
      title: '장소 $id',
      address: '통영시',
      tel: '',
      openTime: '',
      category: '문학',
    );

Future<ProviderContainer> _pumpTabBuilder(
  WidgetTester tester,
  CourseRepository repository, {
  CourseItem? initialCourse,
  int? guestCourseIndex,
}) async {
  final container = ProviderContainer();
  addTearDown(container.dispose);
  await tester.pumpWidget(
    EasyLocalization(
      supportedLocales: const [Locale('ko')],
      path: 'assets/translations',
      assetLoader: const _AssetLoader(),
      fallbackLocale: const Locale('ko'),
      startLocale: const Locale('ko'),
      saveLocale: false,
      child: UncontrolledProviderScope(
        container: container,
        child: Builder(
          builder: (context) => MaterialApp(
            localizationsDelegates: context.localizationDelegates,
            supportedLocales: context.supportedLocales,
            locale: context.locale,
            // 하단 "만들기" 탭과 같은 상태: 시작 코스가 없고 닫을 수 없는 화면.
            home: CourseBuilderScreen(
              courseRepository: repository,
              initialCourse: initialCourse,
              guestCourseIndex: guestCourseIndex,
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return container;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await EasyLocalization.ensureInitialized();
  });

  testWidgets('the create tab starts a fresh course after each save', (tester) async {
    final repository = _RecordingCourseRepository();
    final container = await _pumpTabBuilder(tester, repository);
    final notifier = container.read(courseBuilderProvider(null).notifier);

    await tester.enterText(find.byType(TextField).first, '첫 번째 코스');
    notifier.addPlace(0, _place('1'));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('course-save-button')));
    await tester.pumpAndSettle();

    expect(find.text('첫 번째 코스'), findsNothing, reason: '저장 후 제목 입력이 비워져야 한다');
    expect(container.read(courseBuilderProvider(null)).id, isNull);

    await tester.enterText(find.byType(TextField).first, '두 번째 코스');
    notifier.addPlace(0, _place('2'));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('course-save-button')));
    await tester.pumpAndSettle();

    expect(repository.created.map((course) => course.title), ['첫 번째 코스', '두 번째 코스']);
    expect(repository.updateCalls, 0, reason: '두 번째 코스가 첫 번째 코스를 덮어쓰면 안 된다');
  });

  testWidgets('does not add the same place twice', (tester) async {
    final container = await _pumpTabBuilder(tester, _RecordingCourseRepository());
    final notifier = container.read(courseBuilderProvider(null).notifier);

    expect(notifier.addPlace(0, _place('1')), isTrue);
    expect(notifier.addPlace(1, _place('1')), isFalse);
    final course = container.read(courseBuilderProvider(null));
    expect(course.totalPlaces, 1);
  });

  testWidgets('dragging a place down drops it exactly where it was released', (tester) async {
    final container = await _pumpTabBuilder(tester, _RecordingCourseRepository());
    final notifier = container.read(courseBuilderProvider(null).notifier);
    for (final id in ['a', 'b', 'c']) {
      notifier.addPlace(0, _place(id));
    }
    await tester.pump();

    // 첫 장소를 두 번째 장소 아래로 끌어 놓으면 ReorderableListView는 newIndex=2를 준다.
    final list = tester.widget<ReorderableListView>(find.byType(ReorderableListView));
    // onReorder는 CI(Flutter 3.41)에서는 non-null, 최신 Flutter에서는 nullable이라
    // 어느 쪽 타입으로 받아도 다른 버전에서 lint가 난다. dynamic으로 받아 호출한다.
    // ignore: deprecated_member_use
    final dynamic onReorder = list.onReorder;
    onReorder(0, 2);
    await tester.pump();

    final ids = container
        .read(courseBuilderProvider(null))
        .tracks[0]
        .places
        .map((place) => place.contentId)
        .toList();
    expect(ids, ['b', 'a', 'c']);
  });

  testWidgets('a one-day draft from AI still offers Day 2 and Day 3 and is titled as a new course',
      (tester) async {
    final draft = CourseItem(
      title: '강릉 독립서점·책방 코스',
      description: '',
      tracks: [CourseTrack(trackNumber: 1, places: [_place('1')])],
    );
    final container = await _pumpTabBuilder(
      tester,
      _RecordingCourseRepository(),
      initialCourse: draft,
    );

    final course = container.read(courseBuilderProvider(draft));
    expect(course.tracks.map((track) => track.trackNumber), [1, 2, 3]);
    expect(course.tracks[0].places.single.contentId, '1');
    expect(find.text('Day 2'), findsOneWidget);
    expect(find.text('Day 3'), findsOneWidget);
    expect(find.text('코스 만들기'), findsOneWidget);
    expect(find.text('코스 수정'), findsNothing);
  });

  testWidgets('a saved course keeps the edit title', (tester) async {
    final saved = CourseItem(
      id: 5,
      title: '저장된 코스',
      description: '',
      tracks: [CourseTrack(trackNumber: 1, places: [_place('1')])],
      isOwner: true,
    );
    await _pumpTabBuilder(tester, _RecordingCourseRepository(), initialCourse: saved);
    expect(find.text('코스 수정'), findsOneWidget);
  });
}
