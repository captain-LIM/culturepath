import 'dart:async';
import 'dart:convert';

import 'package:culturepath/core/network/api_client.dart';
import 'package:culturepath/features/auth/data/auth_repository.dart';
import 'package:culturepath/features/course_builder/data/course_model.dart';
import 'package:culturepath/features/course_builder/data/course_repository.dart';
import 'package:culturepath/features/course_builder/data/place_item.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _MigrationApiClient extends ApiClient {
  final List<String> paths = [];
  final List<Map<String, dynamic>> bodies = [];
  int failOnCall = -1;
  Completer<void>? gate;

  _MigrationApiClient()
      : super(
          dio: Dio(BaseOptions(baseUrl: 'https://api.example.test')),
          tokenLoader: () async => null,
        );

  @override
  Future<Response<dynamic>> post(
    String path,
    Map<String, dynamic> data, {
    Map<String, dynamic>? headers,
  }) async {
    paths.add(path);
    bodies.add(data);
    if (gate != null) await gate!.future;
    if (paths.length - 1 == failOnCall) {
      throw DioException(
        requestOptions: RequestOptions(path: path),
        type: DioExceptionType.connectionError,
      );
    }
    if (path == '/auth/login') {
      return Response<dynamic>(
        data: {'token': 'login-token', 'userId': 12, 'nickname': '심사위원'},
        statusCode: 200,
        requestOptions: RequestOptions(path: path),
      );
    }
    final count = (data['guestCourses'] as List).length;
    return Response<dynamic>(
      data: {'migratedCount': count},
      statusCode: 200,
      requestOptions: RequestOptions(path: path),
    );
  }
}

CourseItem _guest(String title) => CourseItem(
      title: title,
      description: '',
      tracks: const [
        CourseTrack(trackNumber: 1, places: [
          PlaceItem(
            contentId: '2369504',
            title: '박경리 기념관',
            address: '통영시',
            tel: '',
            openTime: '',
            category: '문학',
            latitude: 34.8,
            longitude: 128.4,
          ),
        ]),
      ],
    );

Future<void> _seedGuests(int count) async {
  SharedPreferences.setMockInitialValues({
    'guest_courses': jsonEncode([
      for (var i = 0; i < count; i++) _guest('게스트 $i').toJson(),
    ]),
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('login posts credentials to /auth/login and stores the token', () async {
    SharedPreferences.setMockInitialValues({});
    final client = _MigrationApiClient();

    final token = await AuthRepository(client: client).login(
      email: 'tester@example.com',
      password: 'test-password',
    );

    expect(token, 'login-token');
    expect(client.paths.single, '/auth/login');
    expect(client.bodies.single, {
      'email': 'tester@example.com',
      'password': 'test-password',
    });
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('auth_token'), 'login-token');
  });

  test('moves guest courses to the account with coordinates and clears them locally', () async {
    await _seedGuests(2);
    final client = _MigrationApiClient();
    final repository = CourseRepository(client: client);

    final migrated = await repository.migrateGuestCoursesToAccount();

    expect(migrated, 2);
    expect(client.paths.single, '/auth/migrate-guest');
    final sent = client.bodies.single['guestCourses'] as List;
    expect(sent, hasLength(2));
    final place = ((sent.first as Map)['tracks'] as List).first['places'].first as Map;
    expect(place['latitude'], 34.8);
    expect(await repository.getGuestCourses(), isEmpty);
  });

  test('does not call the server when there are no guest courses', () async {
    await _seedGuests(0);
    final client = _MigrationApiClient();

    expect(await CourseRepository(client: client).migrateGuestCoursesToAccount(), 0);
    expect(client.paths, isEmpty);
  });

  test('sends batches of 20 and keeps the unsent batch when one fails', () async {
    await _seedGuests(45);
    final client = _MigrationApiClient()..failOnCall = 1;
    final repository = CourseRepository(client: client);

    await expectLater(repository.migrateGuestCoursesToAccount(), throwsA(isA<DioException>()));

    expect(client.paths, hasLength(2));
    expect((client.bodies.first['guestCourses'] as List), hasLength(20));
    // 첫 묶음 20개는 옮겨져 지워지고, 실패한 묶음부터 25개가 기기에 남는다.
    expect(await repository.getGuestCourses(), hasLength(25));
  });

  test('runs only once when called concurrently so courses are not duplicated', () async {
    await _seedGuests(1);
    final client = _MigrationApiClient()..gate = Completer<void>();
    final repository = CourseRepository(client: client);

    final first = repository.migrateGuestCoursesToAccount();
    final second = CourseRepository(client: client).migrateGuestCoursesToAccount();
    client.gate!.complete();

    expect(await first, 1);
    expect(await second, 1);
    expect(client.paths, hasLength(1));
  });
}
