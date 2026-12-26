import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';
import '../data/auth_repository.dart';
import '../../../core/theme/app_theme.dart';
import 'auth_error_message.dart';
import 'register_screen.dart';

class LoginScreen extends ConsumerStatefulWidget {
  /// 테스트에서 네트워크 대신 주입할 인증 저장소. 기본값은 실제 저장소다.
  final AuthRepository? authRepository;

  const LoginScreen({super.key, this.authRepository});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();
  late final AuthRepository _authRepo = widget.authRepository ?? AuthRepository();
  bool _isLoading = false;
  String? _errorMessage;

  @override
  void dispose() {
    _emailCtrl.dispose();
    _passwordCtrl.dispose();
    super.dispose();
  }

  void _onSignedIn() {
    ref.invalidate(authStateProvider);
    if (mounted) context.go('/home');
  }

  Future<void> _signInWithEmail() async {
    if (_isLoading || !_formKey.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      await _authRepo.login(
        email: _emailCtrl.text.trim(),
        password: _passwordCtrl.text,
      );
      _onSignedIn();
    } catch (error) {
      if (mounted) {
        setState(() {
          _errorMessage = authErrorMessage(
            error,
            fallbackKey: 'login_failed_generic',
            statusMessages: const {
              400: 'login_invalid_credentials',
              401: 'login_invalid_credentials',
            },
          );
        });
      }
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _signInWithGoogle() async {
    if (_isLoading) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      await _authRepo.signInWithGoogle();
      _onSignedIn();
    } catch (e) {
      if (mounted) {
        final message = e.toString().contains('GOOGLE_SIGNIN_CANCELLED')
            ? 'login_cancelled'.tr()
            : e.toString().contains('GOOGLE_TOKEN_MISSING')
                ? 'login_token_missing'.tr()
                : authErrorMessage(
                    e,
                    fallbackKey: 'login_failed_generic',
                    statusMessages: const {409: 'login_google_conflict'},
                  );
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(message),
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  void _openRegister() {
    Navigator.of(context).push(
      MaterialPageRoute(builder: (_) => const RegisterScreen()),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      body: SafeArea(
        // 이메일 입력 중 키보드가 올라와도 버튼이 가려지지 않도록 스크롤한다.
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 32),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight),
              child: IntrinsicHeight(
                child: Column(
                  children: [
                    const Spacer(flex: 2),
                    const SizedBox(height: 24),
                    // 앱 아이콘
                    Container(
                      width: 88,
                      height: 88,
                      decoration: BoxDecoration(
                        color: AppColors.primary,
                        borderRadius: BorderRadius.circular(22),
                        boxShadow: [
                          BoxShadow(
                            color: AppColors.primary.withValues(alpha: 0.3),
                            blurRadius: 20,
                            offset: const Offset(0, 8),
                          ),
                        ],
                      ),
                      child: const Icon(Icons.map_outlined, color: Colors.white, size: 44),
                    ),
                    const SizedBox(height: 28),
                    Text(
                      'app_name'.tr(),
                      style: GoogleFonts.notoSerifKr(
                        fontSize: 30,
                        fontWeight: FontWeight.bold,
                        color: AppColors.primary,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'app_tagline'.tr(),
                      style: TextStyle(fontSize: 14, color: Colors.grey.shade500),
                    ),
                    const Spacer(flex: 2),
                    const SizedBox(height: 24),
                    _buildEmailForm(),
                    const SizedBox(height: 20),
                    _buildDivider(),
                    const SizedBox(height: 20),
                    _buildGoogleButton(),
                    const SizedBox(height: 12),
                    TextButton(
                      key: const Key('login-register'),
                      onPressed: _isLoading ? null : _openRegister,
                      child: Text('login_register_prompt'.tr()),
                    ),
                    TextButton(
                      onPressed: () => context.go('/home'),
                      child: Text(
                        'login_guest'.tr(),
                        style: TextStyle(color: Colors.grey.shade400, fontSize: 13),
                      ),
                    ),
                    const SizedBox(height: 24),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildEmailForm() {
    return AutofillGroup(
      child: Form(
        key: _formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextFormField(
              key: const Key('login-email'),
              controller: _emailCtrl,
              keyboardType: TextInputType.emailAddress,
              textInputAction: TextInputAction.next,
              autofillHints: const [AutofillHints.email],
              decoration: InputDecoration(labelText: 'email_label'.tr()),
              validator: (v) => (v == null || !v.trim().contains('@')) ? 'email_invalid'.tr() : null,
            ),
            const SizedBox(height: 12),
            TextFormField(
              key: const Key('login-password'),
              controller: _passwordCtrl,
              obscureText: true,
              textInputAction: TextInputAction.done,
              autofillHints: const [AutofillHints.password],
              onFieldSubmitted: (_) => _signInWithEmail(),
              decoration: InputDecoration(labelText: 'password_label'.tr()),
              validator: (v) => (v == null || v.isEmpty) ? 'password_required'.tr() : null,
            ),
            if (_errorMessage != null) ...[
              const SizedBox(height: 12),
              Text(
                _errorMessage!,
                key: const Key('login-error'),
                style: const TextStyle(color: AppColors.accent, fontSize: 13),
              ),
            ],
            const SizedBox(height: 20),
            SizedBox(
              height: 54,
              child: ElevatedButton(
                key: const Key('login-submit'),
                onPressed: _isLoading ? null : _signInWithEmail,
                style: ElevatedButton.styleFrom(
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                ),
                child: _isLoading
                    ? const SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                      )
                    : Text('login_email_button'.tr()),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildDivider() {
    return Row(
      children: [
        Expanded(child: Divider(color: Colors.grey.shade300)),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Text('login_or'.tr(), style: TextStyle(fontSize: 12, color: Colors.grey.shade500)),
        ),
        Expanded(child: Divider(color: Colors.grey.shade300)),
      ],
    );
  }

  Widget _buildGoogleButton() {
    return SizedBox(
      width: double.infinity,
      height: 54,
      child: OutlinedButton(
        onPressed: _isLoading ? null : _signInWithGoogle,
        style: OutlinedButton.styleFrom(
          backgroundColor: Colors.white,
          side: BorderSide(color: Colors.grey.shade300),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Text(
              'G',
              style: TextStyle(
                fontSize: 20,
                fontWeight: FontWeight.bold,
                color: Color(0xFF4285F4),
              ),
            ),
            const SizedBox(width: 12),
            Text(
              'login_google'.tr(),
              style: const TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w600,
                color: Colors.black87,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
