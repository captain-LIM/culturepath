import 'package:dio/dio.dart';
import 'package:easy_localization/easy_localization.dart';

/// 인증 요청 실패를 사용자에게 보여줄 문구로 바꾼다.
///
/// 서버 응답 원문이나 예외 문자열은 화면에 노출하지 않는다.
/// [statusMessages]로 화면별 상태 코드 문구(예: 로그인 401)를 지정한다.
String authErrorMessage(
  Object error, {
  required String fallbackKey,
  Map<int, String> statusMessages = const {},
}) {
  if (error is DioException) {
    final status = error.response?.statusCode;
    if (status != null && statusMessages.containsKey(status)) {
      return statusMessages[status]!.tr();
    }
    if (status == 429) return 'auth_too_many_attempts'.tr();
    switch (error.type) {
      case DioExceptionType.connectionError:
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
        return 'auth_network_error'.tr();
      default:
        break;
    }
  }
  return fallbackKey.tr();
}
