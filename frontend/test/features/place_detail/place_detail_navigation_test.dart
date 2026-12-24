import 'dart:convert';

import 'package:culturepath/features/course_builder/data/place_item.dart';
import 'package:culturepath/features/culture_detail/data/region_model.dart';
import 'package:culturepath/features/home/data/culture_model.dart';
import 'package:culturepath/features/course_builder/presentation/course_builder_screen.dart';
import 'package:culturepath/features/place_detail/data/place_detail_model.dart';
import 'package:culturepath/features/place_detail/data/place_detail_repository.dart';
import 'package:culturepath/features/place_detail/presentation/place_detail_screen.dart';
import 'package:culturepath/features/region_detail/data/spot_model.dart';
import 'package:culturepath/features/region_detail/presentation/region_detail_screen.dart';
import 'package:culturepath/features/region_detail/presentation/widgets/spot_card.dart';
import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _UncachedRootBundleAssetLoader extends AssetLoader {
  const _UncachedRootBundleAssetLoader();

  @override
  Future<Map<String, dynamic>> load(String path, Locale locale) async {
    final localeName = locale.toString().replaceAll('_', '-');
    final contents = await rootBundle.loadString(
      '$path/$localeName.json',
      cache: false,
    );
    return (jsonDecode(contents) as Map).cast<String, dynamic>();
  }
}

Widget _localizedRouter(GoRouter router, {List<Override> overrides = const []}) {
  return EasyLocalization(
    supportedLocales: const [Locale('ko')],
    path: 'assets/translations',
    assetLoader: const _UncachedRootBundleAssetLoader(),
    fallbackLocale: const Locale('ko'),
    startLocale: const Locale('ko'),
    saveLocale: false,
    child: Builder(
      builder: (context) => ProviderScope(
        overrides: overrides,
        child: MaterialApp.router(
          localizationsDelegates: context.localizationDelegates,
          supportedLocales: context.supportedLocales,
          locale: context.locale,
          routerConfig: router,
        ),
      ),
    ),
  );
}

class _RoutingRepository extends PlaceDetailRepository {
  final bool includeRelated;

  _RoutingRepository({this.includeRelated = false});

  @override
  Future<PlaceDetailItem> getPlaceDetail(String contentId) async =>
      PlaceDetailItem(
        contentId: contentId,
        title: contentId == '1' ? '기준 장소' : '연관 장소 2',
        address: '통영시',
        tel: '',
        openTime: '',
        category: '문학',
        images: const [],
      );

  @override
  Future<List<PlaceItem>> getRelatedPlaces(String contentId) async {
    if (!includeRelated || contentId != '1') return const [];
    return const [
      PlaceItem(
        contentId: '2',
        title: '연관 장소 2',
        address: '통영시',
        tel: '',
        openTime: '',
        category: '문학',
      ),
    ];
  }
}

class _SelectionHost extends StatefulWidget {
  final bool selectForCourse;

  const _SelectionHost({this.selectForCourse = true});

  @override
  State<_SelectionHost> createState() => _SelectionHostState();
}

class _SelectionHostState extends State<_SelectionHost> {
  PlaceItem? selected;

  Future<void> _open() async {
    final result = await context.push<PlaceItem>(
      placeDetailLocation('1', selectForCourse: widget.selectForCourse),
      extra: const PlaceItem(
        contentId: '1',
        title: '기준 장소',
        address: '통영시',
        tel: '',
        openTime: '',
        category: '문학',
      ),
    );
    if (mounted) setState(() => selected = result);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: Column(
          children: [
            Text(selected?.title ?? '선택 없음'),
            ElevatedButton(
              key: const ValueKey('open-detail'),
              onPressed: _open,
              child: const Text('상세 열기'),
            ),
          ],
        ),
      );
}

GoRouter _router(PlaceDetailRepository repository, {bool selectForCourse = true}) => GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => _SelectionHost(selectForCourse: selectForCourse),
        ),
        GoRoute(
          path: '/places/:id',
          builder: (_, state) => PlaceDetailScreen(
            contentId: state.pathParameters['id']!,
            initialPlace: state.extra as PlaceItem?,
            repository: repository,
            returnsSelection: state.uri.queryParameters['pick'] == '1',
          ),
        ),
      ],
    );

GoRouter _regionRouter(PlaceDetailRepository repository) => GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => const RegionDetailScreen(
            region: RegionItem(
              areaCode: 'tongyeong',
              name: '통영',
              description: '문학 도시',
              spotCount: 1,
              score: 90,
            ),
            culture: CultureCategory(
              id: 2,
              name: '문학',
              description: '문학 여행',
              color: Colors.indigo,
              emoji: '책',
            ),
          ),
        ),
        GoRoute(
          path: '/places/:id',
          builder: (_, state) => PlaceDetailScreen(
            contentId: state.pathParameters['id']!,
            initialPlace: state.extra as PlaceItem?,
            repository: repository,
            returnsSelection: state.uri.queryParameters['pick'] == '1',
          ),
        ),
      ],
    );

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await EasyLocalization.ensureInitialized();
  });

  testWidgets('returns a detail add result to the calling basket screen',
      (tester) async {
    final router = _router(_RoutingRepository());
    addTearDown(router.dispose);
    await tester.pumpWidget(_localizedRouter(router));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('open-detail')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('이 장소를 코스에 담기'),
      300,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.text('이 장소를 코스에 담기'));
    await tester.pumpAndSettle();

    expect(find.text('기준 장소'), findsOneWidget);
    expect(find.byKey(const ValueKey('open-detail')), findsOneWidget);
  });

  testWidgets('returns a detail selection into the actual region basket',
      (tester) async {
    final router = _regionRouter(_RoutingRepository());
    addTearDown(router.dispose);
    await tester.pumpWidget(
      _localizedRouter(
        router,
        overrides: [
          spotsProvider.overrideWith(
            (ref, args) async => const [
              SpotItem(
                contentId: '1',
                title: '기준 장소',
                address: '통영시',
                tel: '',
                openTime: '',
                category: '문학',
              ),
            ],
          ),
        ],
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('spot-open-image-1')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('이 장소를 코스에 담기'),
      300,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.text('이 장소를 코스에 담기'));
    await tester.pumpAndSettle();

    final card = tester.widget<SpotCard>(find.byType(SpotCard));
    expect(card.isSelected, isTrue);
  });

  testWidgets('propagates a related detail selection through nested routes',
      (tester) async {
    final router = _router(_RoutingRepository(includeRelated: true));
    addTearDown(router.dispose);
    await tester.pumpWidget(_localizedRouter(router));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('open-detail')));
    await tester.pumpAndSettle();
    final verticalScrollable = find.byWidgetPredicate(
      (widget) => widget is Scrollable &&
          (widget.axisDirection == AxisDirection.down ||
              widget.axisDirection == AxisDirection.up),
    ).first;
    final relatedTitle = find.text('연관 장소 2').last;
    await tester.scrollUntilVisible(
      relatedTitle,
      300,
      scrollable: verticalScrollable,
    );
    await tester.pumpAndSettle();
    expect(relatedTitle.hitTestable(), findsOneWidget);
    await tester.tap(relatedTitle.hitTestable());
    await tester.pumpAndSettle();
    final relatedDetailScrollable = find.byWidgetPredicate(
      (widget) => widget is Scrollable &&
          (widget.axisDirection == AxisDirection.down ||
              widget.axisDirection == AxisDirection.up),
    ).last;
    final addButton = find.text('이 장소를 코스에 담기');
    await tester.scrollUntilVisible(
      addButton,
      300,
      scrollable: relatedDetailScrollable,
    );
    await tester.pumpAndSettle();
    expect(addButton.hitTestable(), findsOneWidget);
    await tester.tap(addButton.hitTestable());
    await tester.pumpAndSettle();

    expect(find.text('연관 장소 2'), findsOneWidget);
    expect(find.byKey(const ValueKey('open-detail')), findsOneWidget);
  });

  testWidgets('starts a new course when opened from a screen that does not take a result',
      (tester) async {
    // 홈 검색·AI 장소 카드·코스 화면처럼 결과를 받지 않는 곳에서 연 상세.
    final router = _router(_RoutingRepository(), selectForCourse: false);
    addTearDown(router.dispose);
    await tester.pumpWidget(_localizedRouter(router));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('open-detail')));
    await tester.pumpAndSettle();
    final scrollable = find.byWidgetPredicate(
      (widget) => widget is Scrollable &&
          (widget.axisDirection == AxisDirection.down ||
              widget.axisDirection == AxisDirection.up),
    ).last;
    final addButton = find.text('이 장소를 코스에 담기');
    await tester.scrollUntilVisible(addButton, 300, scrollable: scrollable);
    await tester.pumpAndSettle();
    await tester.tap(addButton.hitTestable());
    await tester.pumpAndSettle();

    // 예전에는 화면만 닫히고 아무 일도 일어나지 않았다.
    expect(find.byType(CourseBuilderScreen), findsOneWidget);
    expect(find.text('선택 없음'), findsNothing);
  });
}
