import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';

/// 한국관광공사 TourAPI에서 받은 관광정보·사진을 보여주는 화면에 붙이는 출처 표기.
///
/// 한국관광콘텐츠랩 출처 표기 정책: 관광정보는 "출처 : ⓒ한국관광공사",
/// 워터마크 없는 사진은 "데이터 제공: ⓒ한국관광콘텐츠랩"으로 표기한다.
/// 목록에는 두 경우를 함께 담은 한 줄을 쓴다.
class TourDataAttribution extends StatelessWidget {
  final EdgeInsetsGeometry padding;
  final TextAlign textAlign;

  const TourDataAttribution({
    super.key,
    this.padding = const EdgeInsets.fromLTRB(20, 12, 20, 12),
    this.textAlign = TextAlign.center,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: padding,
      child: Text(
        'tour_data_attribution'.tr(),
        key: const Key('tour-data-attribution'),
        textAlign: textAlign,
        style: TextStyle(fontSize: 11, color: Colors.grey.shade600),
      ),
    );
  }
}
