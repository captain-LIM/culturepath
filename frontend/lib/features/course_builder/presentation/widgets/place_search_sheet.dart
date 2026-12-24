import 'dart:async';

import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import '../../../../core/i18n/category_localization.dart';
import '../../../../core/theme/app_theme.dart';
import '../../data/place_item.dart';
import '../../data/course_repository.dart';
import '../../../../shared/widgets/place_network_image.dart';
import '../../../../shared/widgets/tour_data_attribution.dart';

/// 서버의 `/places/search`가 키워드 검색에 요구하는 최소 글자 수.
const placeSearchMinLength = 2;

// 한글 호환 자모(ㄱ~ㅎ, ㅏ~ㅣ)는 IME가 음절을 조합하는 도중에만 단독으로 나타난다.
final _incompleteHangul = RegExp('[ㄱ-ㆎ]');

/// 입력값이 검색 요청을 보낼 만한 완성된 검색어인지 판단한다.
bool isSearchablePlaceQuery(String query) {
  final trimmed = query.trim();
  return trimmed.length >= placeSearchMinLength &&
      !_incompleteHangul.hasMatch(trimmed);
}

enum _SearchStatus { idle, loading, results, empty, error }

class PlaceSearchSheet extends StatefulWidget {
  final void Function(PlaceItem) onPlaceSelected;

  /// 테스트에서 네트워크 대신 주입할 검색 함수. 기본값은 실제 장소 검색 API다.
  final Future<List<PlaceItem>> Function(String query)? searchPlaces;

  /// 입력이 멈춘 뒤 검색을 보내기까지 기다리는 시간.
  final Duration debounce;

  const PlaceSearchSheet({
    super.key,
    required this.onPlaceSelected,
    this.searchPlaces,
    this.debounce = const Duration(milliseconds: 400),
  });

  @override
  State<PlaceSearchSheet> createState() => _PlaceSearchSheetState();
}

class _PlaceSearchSheetState extends State<PlaceSearchSheet> {
  final _searchCtrl = TextEditingController();
  late final Future<List<PlaceItem>> Function(String) _searchPlaces =
      widget.searchPlaces ?? CourseRepository().searchPlaces;
  Timer? _debounceTimer;
  List<PlaceItem> _results = [];
  _SearchStatus _status = _SearchStatus.idle;
  String _lastText = '';
  String? _lastSearchedQuery;
  // 가장 최근에 보낸 요청의 번호. 늦게 도착한 이전 요청의 결과는 버린다.
  int _requestSeq = 0;

  @override
  void initState() {
    super.initState();
    // 창을 열 때는 요청하지 않는다. 서버는 빈 검색어를 거절하므로 안내만 보여준다.
    _searchCtrl.addListener(_onTextChanged);
  }

  @override
  void dispose() {
    _debounceTimer?.cancel();
    _searchCtrl.removeListener(_onTextChanged);
    _searchCtrl.dispose();
    super.dispose();
  }

  void _onTextChanged() {
    final text = _searchCtrl.text;
    // 커서 이동·선택 변경도 리스너를 부르므로 실제 글자가 바뀐 경우만 처리한다.
    if (text == _lastText) return;
    _lastText = text;
    _debounceTimer?.cancel();

    final query = text.trim();
    if (!isSearchablePlaceQuery(query)) {
      // 진행 중이던 요청의 결과가 나중에 도착해도 반영되지 않게 한다.
      _requestSeq++;
      _lastSearchedQuery = null;
      setState(() {
        _results = [];
        _status = _SearchStatus.idle;
      });
      return;
    }
    if (query == _lastSearchedQuery && _status != _SearchStatus.error) {
      setState(() {});
      return;
    }
    setState(() {});
    _debounceTimer = Timer(widget.debounce, () => _search(query));
  }

  Future<void> _search(String query) async {
    final seq = ++_requestSeq;
    _lastSearchedQuery = query;
    setState(() => _status = _SearchStatus.loading);
    try {
      final places = await _searchPlaces(query);
      if (!mounted || seq != _requestSeq) return;
      setState(() {
        _results = places;
        _status = places.isEmpty ? _SearchStatus.empty : _SearchStatus.results;
      });
    } catch (_) {
      if (!mounted || seq != _requestSeq) return;
      setState(() {
        _results = [];
        _status = _SearchStatus.error;
      });
    }
  }

  void _retry() {
    final query = _searchCtrl.text.trim();
    if (isSearchablePlaceQuery(query)) _search(query);
  }

  Widget _buildMessage(IconData icon, String message, {Widget? action}) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 40, color: Colors.grey.shade400),
            const SizedBox(height: 8),
            Text(
              message,
              textAlign: TextAlign.center,
              style: TextStyle(color: Colors.grey.shade500),
            ),
            if (action != null) ...[const SizedBox(height: 12), action],
          ],
        ),
      ),
    );
  }

  Widget _buildBody(ScrollController scrollController) {
    switch (_status) {
      case _SearchStatus.idle:
        return _buildMessage(Icons.search, 'place_search_min_length'.tr());
      case _SearchStatus.loading:
        return const Center(child: CircularProgressIndicator());
      case _SearchStatus.empty:
        return _buildMessage(Icons.search_off, 'place_no_results'.tr());
      case _SearchStatus.error:
        return _buildMessage(
          Icons.cloud_off,
          'place_search_error'.tr(),
          action: OutlinedButton(onPressed: _retry, child: Text('retry'.tr())),
        );
      case _SearchStatus.results:
        return ListView.builder(
          controller: scrollController,
          padding: const EdgeInsets.symmetric(vertical: 8),
          itemCount: _results.length + 1,
          itemBuilder: (_, i) => i == _results.length
              ? const TourDataAttribution()
              : _PlaceResultTile(
                  place: _results[i],
                  onTap: () {
                    widget.onPlaceSelected(_results[i]);
                    Navigator.pop(context);
                  },
                ),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    return DraggableScrollableSheet(
      initialChildSize: 0.75,
      minChildSize: 0.5,
      maxChildSize: 0.95,
      expand: false,
      builder: (context, scrollController) {
        return Column(
          children: [
            _buildHandle(),
            _buildSearchBar(),
            const Divider(height: 1),
            Expanded(child: _buildBody(scrollController)),
          ],
        );
      },
    );
  }

  Widget _buildHandle() {
    return Padding(
      padding: const EdgeInsets.only(top: 12, bottom: 8),
      child: Column(
        children: [
          Container(
            width: 36,
            height: 4,
            decoration: BoxDecoration(
              color: Colors.grey.shade300,
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(height: 12),
          Text(
            'place_search_title'.tr(),
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.bold,
              color: AppColors.primary,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSearchBar() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
      child: TextField(
        controller: _searchCtrl,
        autofocus: true,
        decoration: InputDecoration(
          hintText: 'place_search_hint'.tr(),
          hintStyle: TextStyle(color: Colors.grey.shade400, fontSize: 14),
          prefixIcon: Icon(Icons.search, color: Colors.grey.shade400),
          suffixIcon: _searchCtrl.text.isNotEmpty
              ? IconButton(
                  icon: const Icon(Icons.clear, size: 18),
                  onPressed: () => _searchCtrl.clear(),
                )
              : null,
          filled: true,
          fillColor: Colors.grey.shade100,
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: BorderSide.none,
          ),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 12,
          ),
        ),
      ),
    );
  }
}

class _PlaceResultTile extends StatelessWidget {
  final PlaceItem place;
  final VoidCallback onTap;

  const _PlaceResultTile({required this.place, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return ListTile(
      onTap: onTap,
      contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 4),
      leading: SizedBox(
        width: 40,
        height: 40,
        child: PlaceNetworkImage(
          placeTitle: place.title,
          thumbnailUrl: place.thumbnailUrl,
          imageUrl: place.imageUrl,
          category: place.category,
          borderRadius: BorderRadius.circular(10),
        ),
      ),
      title: Text(
        place.title,
        style: const TextStyle(
          fontSize: 14,
          fontWeight: FontWeight.w600,
          color: AppColors.primary,
        ),
      ),
      subtitle: Text(
        '${place.region != null ? "[${place.region}] " : ""}${localizedCategory(place.category)} · ${place.address}',
        style: TextStyle(fontSize: 11, color: Colors.grey.shade500),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: Icon(
        Icons.add_circle_outline,
        color: AppColors.accent,
        size: 22,
      ),
    );
  }
}
