import 'dart:async';
import 'dart:convert';

import 'package:culturepath/features/course_builder/data/place_item.dart';
import 'package:culturepath/features/course_builder/presentation/widgets/place_search_sheet.dart';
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

Widget _localized(Widget child) => EasyLocalization(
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
          home: Scaffold(body: child),
        ),
      ),
    );

PlaceItem _place(String title) => PlaceItem(
      contentId: '${title.hashCode.abs()}',
      title: title,
      address: '서울특별시',
      tel: '',
      openTime: '',
      category: '기타',
    );

const _debounce = Duration(milliseconds: 400);

Future<void> _pumpSheet(
  WidgetTester tester,
  Future<List<PlaceItem>> Function(String) search,
) async {
  await tester.pumpWidget(
    _localized(
      PlaceSearchSheet(
        onPlaceSelected: (_) {},
        searchPlaces: search,
        debounce: _debounce,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

/// 한글 IME가 음절을 조합하는 순서대로 입력값을 바꾼다.
Future<void> _typeLikeIme(WidgetTester tester, List<String> steps) async {
  for (final step in steps) {
    await tester.enterText(find.byType(TextField), step);
    await tester.pump(const Duration(milliseconds: 80));
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await EasyLocalization.ensureInitialized();
  });

  test('isSearchablePlaceQuery rejects short or still-composing queries', () {
    expect(isSearchablePlaceQuery(''), isFalse);
    expect(isSearchablePlaceQuery('경'), isFalse);
    expect(isSearchablePlaceQuery('경ㅂ'), isFalse);
    expect(isSearchablePlaceQuery('경복ㄱ'), isFalse);
    expect(isSearchablePlaceQuery('  경복  '), isTrue);
    expect(isSearchablePlaceQuery('경복궁'), isTrue);
    expect(isSearchablePlaceQuery('N Seoul Tower'), isTrue);
  });

  testWidgets('does not search when opened and shows the minimum length hint',
      (tester) async {
    final queries = <String>[];
    await _pumpSheet(tester, (q) async {
      queries.add(q);
      return [];
    });

    expect(queries, isEmpty);
    expect(find.text('장소 이름을 2글자 이상 입력해 주세요'), findsOneWidget);
    expect(find.text('검색 결과가 없습니다'), findsNothing);
  });

  testWidgets('sends one request after Korean IME composition settles',
      (tester) async {
    final queries = <String>[];
    await _pumpSheet(tester, (q) async {
      queries.add(q);
      return [_place('경복궁')];
    });

    await _typeLikeIme(tester, [
      'ㄱ', '겨', '경', '경ㅂ', '경보', '경복', '경복ㄱ', '경복구', '경복궁',
    ]);
    await tester.pump(_debounce);
    await tester.pumpAndSettle();

    expect(queries, ['경복궁']);
    expect(find.text('경복궁'), findsWidgets);
  });

  testWidgets('ignores a slower earlier response that arrives last',
      (tester) async {
    final pending = <String, Completer<List<PlaceItem>>>{};
    await _pumpSheet(tester, (q) {
      final completer = Completer<List<PlaceItem>>();
      pending[q] = completer;
      return completer.future;
    });

    await tester.enterText(find.byType(TextField), '경복');
    await tester.pump(_debounce);
    await tester.enterText(find.byType(TextField), '경복궁');
    await tester.pump(_debounce);

    pending['경복궁']!.complete([_place('경복궁 결과')]);
    await tester.pump();
    pending['경복']!.complete([_place('경복 결과')]);
    await tester.pumpAndSettle();

    expect(find.text('경복궁 결과'), findsOneWidget);
    expect(find.text('경복 결과'), findsNothing);
  });

  testWidgets('shows an error with retry instead of an empty result',
      (tester) async {
    var calls = 0;
    await _pumpSheet(tester, (q) async {
      calls += 1;
      if (calls == 1) throw Exception('429');
      return [_place('경복궁')];
    });

    await tester.enterText(find.byType(TextField), '경복궁');
    await tester.pump(_debounce);
    await tester.pumpAndSettle();

    expect(find.text('검색 결과가 없습니다'), findsNothing);
    expect(find.textContaining('검색 중 문제가 발생했습니다'), findsOneWidget);

    await tester.tap(find.text('다시 시도'));
    await tester.pumpAndSettle();

    expect(calls, 2);
    expect(find.textContaining('검색 중 문제가 발생했습니다'), findsNothing);
    expect(find.text('경복궁'), findsWidgets);
  });

  testWidgets('shows the empty state only for a real empty result',
      (tester) async {
    await _pumpSheet(tester, (q) async => []);

    await tester.enterText(find.byType(TextField), '없는장소');
    await tester.pump(_debounce);
    await tester.pumpAndSettle();

    expect(find.text('검색 결과가 없습니다'), findsOneWidget);
  });

  testWidgets('shows the KTO attribution under search results', (tester) async {
    await _pumpSheet(tester, (q) async => [_place('경복궁')]);

    await tester.enterText(find.byType(TextField), '경복궁');
    await tester.pump(_debounce);
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('tour-data-attribution')), findsOneWidget);
    expect(
      find.text('출처: ⓒ한국관광공사 · 데이터 제공: ⓒ한국관광콘텐츠랩'),
      findsOneWidget,
    );
  });
}
