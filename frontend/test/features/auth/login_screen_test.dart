import 'dart:convert';

import 'package:culturepath/features/auth/data/auth_repository.dart';
import 'package:culturepath/features/auth/presentation/login_screen.dart';
import 'package:dio/dio.dart';
import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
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

class _FakeAuthRepository extends AuthRepository {
  final Object? loginError;
  final List<Map<String, String>> logins = [];

  _FakeAuthRepository({this.loginError}) : super(googleSignOut: () async {});

  @override
  Future<String> login({required String email, required String password}) async {
    logins.add({'email': email, 'password': password});
    if (loginError != null) throw loginError!;
    return 'token';
  }
}

DioException _httpError(int status) => DioException(
      requestOptions: RequestOptions(path: '/auth/login'),
      response: Response<dynamic>(
        statusCode: status,
        requestOptions: RequestOptions(path: '/auth/login'),
      ),
      type: DioExceptionType.badResponse,
    );

Future<void> _pumpLogin(WidgetTester tester, AuthRepository repository) async {
  final router = GoRouter(
    initialLocation: '/login',
    routes: [
      GoRoute(
        path: '/login',
        builder: (_, _) => LoginScreen(authRepository: repository),
      ),
      GoRoute(
        path: '/home',
        builder: (_, _) => const Scaffold(body: Text('HOME')),
      ),
    ],
  );
  await tester.pumpWidget(
    EasyLocalization(
      supportedLocales: const [Locale('ko')],
      path: 'assets/translations',
      assetLoader: const _AssetLoader(),
      fallbackLocale: const Locale('ko'),
      startLocale: const Locale('ko'),
      saveLocale: false,
      child: ProviderScope(
        child: Builder(
          builder: (context) => MaterialApp.router(
            localizationsDelegates: context.localizationDelegates,
            supportedLocales: context.supportedLocales,
            locale: context.locale,
            routerConfig: router,
          ),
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

  testWidgets('offers email login, Google login, sign-up and guest entry', (tester) async {
    await _pumpLogin(tester, _FakeAuthRepository());

    expect(find.byKey(const Key('login-email')), findsOneWidget);
    expect(find.byKey(const Key('login-password')), findsOneWidget);
    expect(find.text('이메일로 로그인'), findsOneWidget);
    expect(find.text('Google로 계속하기'), findsOneWidget);
    expect(find.text('계정이 없으신가요? 회원가입'), findsOneWidget);
    expect(find.text('게스트로 둘러보기'), findsOneWidget);
  });

  testWidgets('validates empty fields before calling the server', (tester) async {
    final repository = _FakeAuthRepository();
    await _pumpLogin(tester, repository);

    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();

    expect(repository.logins, isEmpty);
    expect(find.text('유효한 이메일을 입력해주세요.'), findsOneWidget);
    expect(find.text('비밀번호를 입력해주세요.'), findsOneWidget);
  });

  testWidgets('logs in with email and password and goes home', (tester) async {
    final repository = _FakeAuthRepository();
    await _pumpLogin(tester, repository);

    await tester.enterText(find.byKey(const Key('login-email')), ' tester@example.com ');
    await tester.enterText(find.byKey(const Key('login-password')), 'test-password');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();

    expect(repository.logins.single, {
      'email': 'tester@example.com',
      'password': 'test-password',
    });
    expect(find.text('HOME'), findsOneWidget);
  });

  testWidgets('explains a wrong password without exposing the raw error', (tester) async {
    await _pumpLogin(tester, _FakeAuthRepository(loginError: _httpError(401)));

    await tester.enterText(find.byKey(const Key('login-email')), 'tester@example.com');
    await tester.enterText(find.byKey(const Key('login-password')), 'wrong');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();

    expect(find.text('이메일 또는 비밀번호가 올바르지 않습니다.'), findsOneWidget);
    expect(find.textContaining('DioException'), findsNothing);
    expect(find.text('HOME'), findsNothing);
  });

  testWidgets('explains rate limiting separately', (tester) async {
    await _pumpLogin(tester, _FakeAuthRepository(loginError: _httpError(429)));

    await tester.enterText(find.byKey(const Key('login-email')), 'tester@example.com');
    await tester.enterText(find.byKey(const Key('login-password')), 'wrong');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();

    expect(find.text('시도가 너무 많습니다. 잠시 후 다시 시도해주세요.'), findsOneWidget);
  });

  testWidgets('opens the existing sign-up screen', (tester) async {
    await _pumpLogin(tester, _FakeAuthRepository());

    await tester.tap(find.byKey(const Key('login-register')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('register-nickname')), findsOneWidget);
    expect(find.byKey(const Key('register-submit')), findsOneWidget);
  });
}
