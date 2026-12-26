import 'dart:convert';

import 'package:culturepath/features/ai_assistant/presentation/ai_assistant_screen.dart';
import 'package:culturepath/features/course_builder/data/course_model.dart';
import 'package:culturepath/features/course_builder/data/place_item.dart';
import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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

PlaceItem _place(String title) => PlaceItem(
      contentId: title,
      title: title,
      address: '',
      tel: '',
      openTime: '',
      category: '독립서점·책방',
    );

CourseItem _course(List<List<String>> days) => CourseItem(
      title: '코스',
      description: '',
      tracks: [
        for (var i = 0; i < days.length; i += 1)
          CourseTrack(trackNumber: i + 1, places: days[i].map(_place).toList()),
      ],
    );

Future<void> _pumpKorean(WidgetTester tester) async {
  await tester.pumpWidget(
    EasyLocalization(
      supportedLocales: const [Locale('ko')],
      path: 'assets/translations',
      assetLoader: const _AssetLoader(),
      fallbackLocale: const Locale('ko'),
      startLocale: const Locale('ko'),
      saveLocale: false,
      child: Builder(
        builder: (context) => MaterialApp(
          localizationsDelegates: context.localizationDelegates,
          supportedLocales: context.supportedLocales,
          locale: context.locale,
          home: const SizedBox(),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await EasyLocalization.ensureInitialized();
  });

  testWidgets('builds edit examples from the current course places', (tester) async {
    await _pumpKorean(tester);
    expect(courseQuickPrompts(_course([['과학책방 갈다', '다시서점'], [], []])), [
      '다시서점 2일차로 옮겨줘',
      '다시서점 맨 앞으로 옮겨줘',
      '과학책방 갈다 빼줘',
    ]);
  });

  testWidgets('never suggests an edit the server would reject', (tester) async {
    await _pumpKorean(tester);
    // 장소가 1곳이면 빼기·옮기기 모두 코스를 비우거나 Day 1을 비운다.
    expect(courseQuickPrompts(_course([['다시서점']])), isEmpty);
    // Day 1에 1곳뿐이면 Day 2로 옮길 때 Day 1이 빈다.
    expect(courseQuickPrompts(_course([['다시서점'], ['과학책방 갈다']])), [
      '과학책방 갈다 맨 앞으로 옮겨줘',
      '다시서점 빼줘',
    ]);
  });
}
