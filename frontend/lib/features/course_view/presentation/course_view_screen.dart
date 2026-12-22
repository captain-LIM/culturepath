import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:share_plus/share_plus.dart';
import '../../../core/theme/app_theme.dart';
import '../../course_builder/data/course_model.dart';
import '../../course_builder/data/course_repository.dart';
import '../../course_builder/data/my_courses_provider.dart';
import '../../course_builder/presentation/course_builder_screen.dart';
import '../../completion/presentation/completion_sheet.dart';
import 'widgets/fork_badge.dart';
import 'widgets/course_track_map_preview.dart';
import 'widgets/course_track_view.dart';

const _defaultCourseSharePage =
    'https://culturepath-backend-production.up.railway.app/course-share';

String courseShareUrl(int courseId, {String? lang}) {
  const configured = String.fromEnvironment(
    'COURSE_SHARE_PAGE_URL',
    defaultValue: _defaultCourseSharePage,
  );
  final base = Uri.parse(configured);
  return base
      .replace(
        queryParameters: {
          ...base.queryParameters,
          'id': '$courseId',
          if (lang != null && lang.isNotEmpty) 'lang': lang,
        },
      )
      .toString();
}

bool canShareCourseLink(CourseItem course, int? guestCourseIndex) =>
    course.id != null && guestCourseIndex == null && course.isPublic;

final courseDetailProvider = FutureProvider.autoDispose.family<CourseItem, int>(
  (ref, id) => CourseRepository().getCourse(id),
);

bool shouldRefreshCourseDetail(CourseItem course, int? guestCourseIndex) =>
    course.id != null && guestCourseIndex == null;

class CourseViewScreen extends ConsumerStatefulWidget {
  final CourseItem course;
  final bool isOwner;
  final int? guestCourseIndex;
  final Future<void> Function(String text, String subject)? shareInvoker;

  const CourseViewScreen({
    super.key,
    required this.course,
    this.isOwner = false,
    this.guestCourseIndex,
    this.shareInvoker,
  });

  @override
  ConsumerState<CourseViewScreen> createState() => _CourseViewScreenState();
}

class _CourseViewScreenState extends ConsumerState<CourseViewScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabCtrl;
  bool _forking = false;
  bool _completed = false;
  late CourseItem _course;

  @override
  void initState() {
    super.initState();
    _course = widget.course;
    _tabCtrl = TabController(length: _course.tracks.length, vsync: this);
  }

  @override
  void dispose() {
    _tabCtrl.dispose();
    super.dispose();
  }

  Future<void> _handleFork() async {
    final repo = CourseRepository();
    final loggedIn = await repo.isLoggedIn();

    if (!loggedIn) {
      final forkedLocally = _course.createLocalFork(
        titleSuffix: 'fork_suffix'.tr(),
        unknownAuthor: 'unknown_author'.tr(),
      );
      if (!mounted) return;
      _navigateToEdit(forkedLocally);
      return;
    }

    if (_course.id == null) {
      final forkedLocally = _course.copyWith(
        title: '${_course.title} ${'fork_suffix'.tr()}',
      );
      if (!mounted) return;
      _navigateToEdit(forkedLocally);
      return;
    }

    setState(() => _forking = true);
    try {
      final forked = await repo.forkCourse(_course.id!);
      if (mounted) _navigateToEdit(forked);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('fork_failed'.tr(namedArgs: {'error': e.toString()})),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _forking = false);
    }
  }

  void _navigateToEdit(CourseItem forked) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => CourseBuilderScreen(initialCourse: forked),
      ),
    );
  }

  Future<void> _shareCourse() async {
    final course = _course;
    final isServerCourse = course.id != null && widget.guestCourseIndex == null;
    if (isServerCourse && !course.isPublic) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text('share_public_required'.tr())));
      return;
    }
    // 공유 실패 시 클립보드 폴백은 await 이후에 실행되므로, BuildContext를
    // 비동기 구간 너머에서 읽지 않도록 언어 코드를 미리 확보한다.
    final shareLang = context.locale.languageCode;
    try {
      final activeDays = course.tracks.where((t) => t.places.isNotEmpty).length;
      final buffer = StringBuffer()
        ..writeln('📍 ${course.title}')
        ..writeln(
          'share_course_summary'.tr(
            namedArgs: {
              'days': '$activeDays',
              'count': '${course.totalPlaces}',
            },
          ),
        );
      if (course.description.isNotEmpty) {
        buffer
          ..writeln()
          ..writeln(course.description);
      }
      if (canShareCourseLink(course, widget.guestCourseIndex)) {
        buffer
          ..writeln()
          ..write(
            'share_view_in_app'.tr(
              namedArgs: {
                'app': 'app_name'.tr(),
                'url': courseShareUrl(course.id!, lang: shareLang),
              },
            ),
          );
      }
      final text = buffer.toString().trim();
      if (widget.shareInvoker != null) {
        await widget.shareInvoker!(text, course.title);
      } else {
        await Share.share(text, subject: course.title);
      }
    } catch (e) {
      debugPrint('Share error: $e');
      // 네이티브 공유 실패 시 클립보드 폴백
      final course = _course;
      final activeDays = course.tracks.where((t) => t.places.isNotEmpty).length;
      final fallback = StringBuffer()
        ..writeln('📍 ${course.title}')
        ..writeln(
          'share_course_summary'.tr(
            namedArgs: {
              'days': '$activeDays',
              'count': '${course.totalPlaces}',
            },
          ),
        );
      if (course.description.isNotEmpty) {
        fallback
          ..writeln()
          ..writeln(course.description);
      }
      if (canShareCourseLink(course, widget.guestCourseIndex)) {
        fallback
          ..writeln()
          ..write(
            'share_view_in_app'.tr(
              namedArgs: {
                'app': 'app_name'.tr(),
                'url': courseShareUrl(course.id!, lang: shareLang),
              },
            ),
          );
      }
      await Clipboard.setData(ClipboardData(text: fallback.toString().trim()));
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('share_link_copied'.tr()),
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    }
  }

  Future<void> _handleEdit() async {
    final saved = await Navigator.of(context).push<CourseItem>(
      MaterialPageRoute(
        builder: (_) => CourseBuilderScreen(
          initialCourse: _course,
          guestCourseIndex: widget.guestCourseIndex,
        ),
      ),
    );
    if (mounted && saved != null) {
      ref.invalidate(myCoursesProvider);
      Navigator.of(context).pop();
    }
  }

  Future<void> _handleDelete() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('delete_course'.tr()),
        content: Text('delete_confirm'.tr(namedArgs: {'title': _course.title})),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text('cancel'.tr()),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text('delete'.tr()),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    try {
      final repository = CourseRepository();
      if (widget.guestCourseIndex != null) {
        await repository.deleteGuestCourseAt(
          widget.guestCourseIndex!,
          expected: _course,
        );
      } else if (_course.id != null) {
        await repository.deleteCourse(_course.id!);
      }
      ref.invalidate(myCoursesProvider);
      if (mounted) Navigator.of(context).pop();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('delete_failed'.tr())));
      }
    }
  }

  Future<void> _handleAiEdit() async {
    if (_course.id == null || widget.guestCourseIndex != null) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text('save_before_ai'.tr())));
      return;
    }
    if (!await CourseRepository().isLoggedIn()) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('login_required_ai'.tr())));
      }
      return;
    }
    if (!mounted) return;
    var aiCourse = _course;
    if (!(widget.isOwner || _course.isOwner)) {
      final shouldFork = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text('ai_fork_before_edit_title'.tr()),
          content: Text('ai_fork_before_edit_message'.tr()),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: Text('cancel'.tr()),
            ),
            FilledButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: Text('fork_course'.tr()),
            ),
          ],
        ),
      );
      if (shouldFork != true || !mounted) return;
      setState(() => _forking = true);
      try {
        aiCourse = await CourseRepository().forkCourse(_course.id!);
      } catch (_) {
        if (mounted) {
          ScaffoldMessenger.of(
            context,
          ).showSnackBar(SnackBar(content: Text('fork_failed_simple'.tr())));
        }
        return;
      } finally {
        if (mounted) setState(() => _forking = false);
      }
    }
    if (!mounted) return;
    await context.push('/ai-assistant?courseId=${aiCourse.id}');
    if (!mounted) return;
    if (aiCourse.id != _course.id) {
      ref.invalidate(myCoursesProvider);
      return;
    }
    try {
      final refreshed = await CourseRepository().getCourse(_course.id!);
      if (!mounted) return;
      setState(() => _course = refreshed);
      ref.invalidate(myCoursesProvider);
    } catch (_) {
      // 대화 중 저장하지 않았거나 코스가 삭제된 경우 현재 상세를 그대로 유지한다.
    }
  }

  String? _primaryCulture() {
    final counts = <String, int>{};
    for (final track in _course.tracks) {
      for (final place in track.places) {
        if (place.category.isNotEmpty) {
          counts[place.category] = (counts[place.category] ?? 0) + 1;
        }
      }
    }
    if (counts.isEmpty) return null;
    return counts.entries.reduce((a, b) => a.value >= b.value ? a : b).key;
  }

  Future<void> _handleComplete() async {
    if (_course.id == null || widget.guestCourseIndex != null) return;

    final loggedIn = await CourseRepository().isLoggedIn();
    if (!mounted) return;
    if (!loggedIn) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('login_required_complete'.tr()),
          behavior: SnackBarBehavior.floating,
        ),
      );
      return;
    }

    final success = await showCompletionSheet(
      context,
      courseId: _course.id!,
      courseTitle: _course.title,
      culture: _primaryCulture(),
    );

    if (success && mounted) {
      setState(() => _completed = true);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('completion_saved'.tr()),
          backgroundColor: AppColors.accentGold,
          behavior: SnackBarBehavior.floating,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(10),
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final courseId = _course.id;
    if (shouldRefreshCourseDetail(_course, widget.guestCourseIndex)) {
      ref.listen<AsyncValue<CourseItem>>(courseDetailProvider(courseId!), (
        previous,
        next,
      ) {
        next.whenData((updated) {
          if (mounted) setState(() => _course = updated);
        });
      });
    }
    final course = _course;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () => Navigator.of(context).pop(),
        ),
        title: Text(
          course.title,
          style: Theme.of(context).textTheme.titleMedium,
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          if (widget.isOwner || course.isOwner)
            IconButton(
              icon: const Icon(Icons.edit_outlined),
              tooltip: 'edit_course'.tr(),
              onPressed: _handleEdit,
            ),
          PopupMenuButton<String>(
            key: const ValueKey('course-actions-menu'),
            onSelected: (value) {
              if (value == 'share') _shareCourse();
              if (value == 'ai') _handleAiEdit();
              if (value == 'delete') _handleDelete();
            },
            itemBuilder: (_) => [
              PopupMenuItem(value: 'share', child: Text('share_course'.tr())),
              PopupMenuItem(value: 'ai', child: Text('ai_course_edit'.tr())),
              if (widget.isOwner || course.isOwner)
                PopupMenuItem(
                  value: 'delete',
                  child: Text('delete_course'.tr()),
                ),
            ],
          ),
        ],
        bottom: TabBar(
          controller: _tabCtrl,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          indicatorColor: AppColors.accent,
          labelColor: AppColors.primary,
          unselectedLabelColor: AppColors.muted,
          labelStyle: const TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w600,
          ),
          tabs: course.tracks
              .map(
                (t) => Tab(
                  text:
                      'Day ${t.trackNumber} (${'place_count'.tr(namedArgs: {'n': t.places.length.toString()})})',
                ),
              )
              .toList(),
        ),
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (course.description.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              child: Text(
                course.description,
                style: TextStyle(
                  fontSize: 13,
                  color: Colors.grey.shade600,
                  height: 1.5,
                ),
              ),
            ),
          if (course.authorId != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
              child: Text(
                'by ${course.authorId}',
                style: TextStyle(fontSize: 11, color: Colors.grey.shade500),
              ),
            ),
          if (course.forkedFrom != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: ForkBadge(forkedFrom: course.forkedFrom!),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(
              AppSpacing.md,
              AppSpacing.sm,
              AppSpacing.md,
              0,
            ),
            child: OutlinedButton.icon(
              onPressed:
                  _completed ||
                      course.id == null ||
                      widget.guestCourseIndex != null
                  ? null
                  : _handleComplete,
              icon: Icon(_completed ? Icons.check_circle : Icons.flag_outlined),
              label: Text(
                _completed ? 'completed_badge'.tr() : 'complete_course'.tr(),
              ),
            ),
          ),
          Expanded(
            child: TabBarView(
              controller: _tabCtrl,
              children: course.tracks
                  .map(
                    (t) => SingleChildScrollView(
                      padding: const EdgeInsets.fromLTRB(0, 16, 0, 100),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          CourseTrackMapPreview(course: course, track: t),
                          CourseTrackView(track: t),
                        ],
                      ),
                    ),
                  )
                  .toList(),
            ),
          ),
        ],
      ),
      floatingActionButton: widget.isOwner || course.isOwner
          ? null
          : FloatingActionButton.extended(
              onPressed: _forking ? null : _handleFork,
              backgroundColor: AppColors.accent,
              icon: _forking
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        color: Colors.white,
                        strokeWidth: 2,
                      ),
                    )
                  : const Icon(Icons.call_split, color: Colors.white),
              label: Text(
                _forking ? 'forking'.tr() : 'fork_course'.tr(),
                style: const TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
    );
  }
}
