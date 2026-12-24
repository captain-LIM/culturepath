'use strict';

const {
  CULTURE_CATEGORIES,
  CULTURE_OFFICIAL_QUERY_CODES,
  CULTURE_SEARCH_KEYWORDS,
  MAX_CULTURE_PAGE,
  MAX_CULTURE_RESULTS,
  classifyTourPlace,
  getCultureMatchStrength,
} = require('../config/cultureCategoryMap');

const CACHE_STATUS_PRIORITY = Object.freeze({
  HIT: 1,
  REFRESHED: 2,
  BYPASS: 3,
  STALE: 4,
});

// 지역·문화 조합의 결과가 이보다 적으면 relaxed 재선별로 채운다.
const CULTURE_RESULT_FLOOR = 5;

function isSupportedCulture(culture) {
  return CULTURE_CATEGORIES.includes(culture);
}

function reclassifyPlace(place, options = {}) {
  const cultures = classifyTourPlace(place, options);
  return {
    ...place,
    cultures,
    category: cultures[0] || '기타',
  };
}

function selectPlacesForCulture(placeGroups, culture, options = {}) {
  if (!isSupportedCulture(culture)) {
    throw new RangeError('지원하지 않는 문화 카테고리입니다.');
  }

  const requestedLimit = Number(options.limit);
  const maximumLimit = options.allowCumulative === true
    ? Number.MAX_SAFE_INTEGER
    : MAX_CULTURE_RESULTS;
  const limit = Number.isInteger(requestedLimit) && requestedLimit > 0
    ? Math.min(requestedLimit, maximumLimit)
    : MAX_CULTURE_RESULTS;
  const candidates = new Map();
  let discoveryIndex = 0;

  for (const group of placeGroups) {
    for (const originalPlace of Array.isArray(group) ? group : []) {
      const place = reclassifyPlace(originalPlace, { relaxed: options.relaxed === true });
      const strength = getCultureMatchStrength(place, culture, { relaxed: options.relaxed === true });
      const contentId = String(place.contentId || '').trim();
      const index = discoveryIndex;
      discoveryIndex += 1;

      if (!contentId || strength === 0) {
        continue;
      }

      const existing = candidates.get(contentId);
      if (!existing) {
        candidates.set(contentId, { place, strength, index });
        continue;
      }

      if (strength > existing.strength) {
        candidates.set(contentId, {
          place,
          strength,
          index: existing.index,
        });
      }
    }
  }

  return [...candidates.values()]
    .sort((left, right) =>
      right.strength - left.strength || left.index - right.index,
    )
    .slice(0, limit)
    .map(candidate => candidate.place);
}

function combineCultureCacheStatus(primaryStatus, secondaryStatus) {
  return [primaryStatus, secondaryStatus]
    .filter(Boolean)
    .sort((left, right) =>
      (CACHE_STATUS_PRIORITY[right] || 0) -
      (CACHE_STATUS_PRIORITY[left] || 0),
    )[0];
}

function resultHasNextPage(result) {
  const pageNo = Number(result?.pagination?.pageNo);
  const numOfRows = Number(result?.pagination?.numOfRows);
  const totalCount = Number(result?.pagination?.totalCount);
  return Number.isInteger(pageNo) && pageNo > 0 &&
    Number.isInteger(numOfRows) && numOfRows > 0 &&
    Number.isFinite(totalCount) && pageNo * numOfRows < totalCount;
}

async function collectAreaPlacePage({ placesService, requests, pagination, logger = console }) {
  const pageNo = pagination.pageNo;
  const pageSize = pagination.numOfRows;
  const offset = (pageNo - 1) * pageSize;
  const calls = [];

  for (let upstreamPage = 1; upstreamPage <= pageNo; upstreamPage += 1) {
    for (const baseRequest of requests) {
      calls.push(placesService.getAreaBasedPlaces({
        ...baseRequest,
        pageNo: upstreamPage,
        numOfRows: pageSize,
      }));
    }
  }

  const settled = await Promise.allSettled(calls);
  const latestResults = settled
    .slice((pageNo - 1) * requests.length)
    .filter(result => result.status === 'fulfilled')
    .map(result => result.value);
  const successes = [];
  const failures = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      successes.push(result.value);
      return;
    }
    failures.push(result.reason);
    logger?.warn?.('지역 장소 후보 일부를 불러오지 못했습니다.', {
      candidateSource: `area:${index}`,
      errorName: result.reason?.name || 'Error',
    });
  });
  if (successes.length === 0) {
    throw failures[0];
  }

  const unique = new Map();
  for (const result of successes) {
    for (const place of result.items || []) {
      const contentId = String(place?.contentId || '').trim();
      if (contentId && !unique.has(contentId)) {
        unique.set(contentId, place);
      }
    }
  }
  // culture 파라미터 없이 지역 전체를 조회하는 이 경로는 원래 TourAPI
  // 원본 항목을 그대로 반환해 category가 분류되지 않은 채(=기본값 '기타')
  // 내려갔다 — "지역 전체 보기" 토글에서 문화가 뒤섞인 카드마다 실제
  // 문화가 표시돼야 의미가 있으므로, 문화 필터 경로와 동일하게
  // classifyTourPlace 기반 재분류를 거친다.
  const candidates = [...unique.values()].map(place => reclassifyPlace(place));
  return Object.freeze({
    items: candidates.slice(offset, offset + pageSize),
    cacheStatus: successes
      .map(result => result.cacheStatus)
      .reduce(combineCultureCacheStatus, undefined),
    hasMore: candidates.length > offset + pageSize ||
      latestResults.some(resultHasNextPage),
    partial: failures.length > 0,
  });
}

async function collectCulturePlacePage({
  placesService,
  culture,
  request,
  requests,
  limit,
  candidateFilter = () => true,
  logger = console,
}) {
  if (!placesService || typeof placesService.getAreaBasedPlaces !== 'function' ||
      typeof placesService.searchPlacesByKeyword !== 'function') {
    throw new TypeError('문화 장소 수집에는 장소 조회 서비스가 필요합니다.');
  }
  if (!isSupportedCulture(culture)) {
    throw new RangeError('지원하지 않는 문화 카테고리입니다.');
  }
  if (typeof candidateFilter !== 'function') {
    throw new TypeError('문화 장소 후보 필터는 함수여야 합니다.');
  }

  const requestedLimit = Number(limit);
  const pageSize = Number.isInteger(requestedLimit) && requestedLimit > 0
    ? Math.min(requestedLimit, MAX_CULTURE_RESULTS)
    : MAX_CULTURE_RESULTS;
  const requestedPage = Number(request?.pageNo);
  const pageNo = Number.isInteger(requestedPage) && requestedPage > 0
    ? requestedPage
    : 1;
  const offset = (pageNo - 1) * pageSize;
  const requestedEnd = offset + pageSize;
  const selectionLimit = requestedEnd + 1;
  const baseRequests = Array.isArray(requests) && requests.length > 0
    ? requests
    : [request];
  const keywords = CULTURE_SEARCH_KEYWORDS[culture];
  const successes = [];
  const pageSuccesses = Array.from({ length: pageNo }, () => []);
  const failures = [];

  function record(settled, source, pageIndex) {
    if (settled.status === 'fulfilled') {
      const filtered = {
        ...settled.value,
        items: (settled.value.items || []).filter(candidateFilter),
      };
      successes.push(filtered);
      pageSuccesses[pageIndex].push(filtered);
      return;
    }
    failures.push(settled.reason);
    logger?.warn?.('문화 장소 후보 일부를 불러오지 못했습니다.', {
      candidateSource: source,
      errorName: settled.reason?.name || 'Error',
    });
  }

  async function fetchSources(upstreamPage, sources) {
    const calls = [];
    for (const keyword of sources) {
      for (const baseRequest of baseRequests) {
        const pageRequest = {
          ...baseRequest,
          pageNo: upstreamPage,
          numOfRows: pageSize,
        };
        calls.push(keyword === null
          ? placesService.getAreaBasedPlaces(pageRequest)
          : placesService.searchPlacesByKeyword({ ...pageRequest, keyword }));
      }
    }
    const results = await Promise.allSettled(calls);
    results.forEach((result, index) =>
      record(result, `page:${upstreamPage}:candidate:${index}`, upstreamPage - 1));
  }

  const activeSources = [null, keywords[0]];
  await fetchSources(1, activeSources);
  let firstPageMatches = selectPlacesForCulture(
    pageSuccesses[0].map(result => result.items),
    culture,
    { limit: pageSize },
  );
  let keywordIndex = 1;
  while (firstPageMatches.length < pageSize && keywordIndex < keywords.length) {
    const keyword = keywords[keywordIndex];
    await fetchSources(1, [keyword]);
    activeSources.push(keyword);
    keywordIndex += 1;
    firstPageMatches = selectPlacesForCulture(
      pageSuccesses[0].map(result => result.items),
      culture,
      { limit: pageSize },
    );
  }

  for (let upstreamPage = 2; upstreamPage <= pageNo; upstreamPage += 1) {
    await fetchSources(upstreamPage, activeSources);
  }

  const selectedById = new Map();
  for (const pageResults of pageSuccesses) {
    const rankedPage = selectPlacesForCulture(
      pageResults.map(result => result.items),
      culture,
      { limit: selectionLimit, allowCumulative: true },
    );
    for (const place of rankedPage) {
      if (!selectedById.has(place.contentId)) {
        selectedById.set(place.contentId, place);
      }
    }
  }

  // 지역·문화 조합에 엄격 기준 결과가 너무 적으면(예: 특정 지역에 정말
  // 몇 곳밖에 없는 카테고리), 이미 받아온 같은 원본 후보들 안에서 공식
  // 분류 top-level 게이트만 완화해 부족한 만큼만 채운다. 새 API 호출은
  // 없고, 프랜차이즈 제외는 정규식 자체에 내장돼 있어 relaxed에서도
  // 그대로 적용된다. 엄격 매칭이 이미 항상 먼저 채워지므로 관련도 순서는
  // 유지된다.
  if (selectedById.size < CULTURE_RESULT_FLOOR) {
    outer:
    for (const pageResults of pageSuccesses) {
      const relaxedPage = selectPlacesForCulture(
        pageResults.map(result => result.items),
        culture,
        { limit: selectionLimit, allowCumulative: true, relaxed: true },
      );
      for (const place of relaxedPage) {
        if (selectedById.size >= CULTURE_RESULT_FLOOR) {
          break outer;
        }
        if (!selectedById.has(place.contentId)) {
          selectedById.set(place.contentId, place);
        }
      }
    }
  }

  const selected = [...selectedById.values()].slice(0, selectionLimit);

  if (successes.length === 0) {
    throw failures[0];
  }

  return Object.freeze({
    items: selected.slice(offset, offset + pageSize),
    cacheStatus: successes
      .map(result => result.cacheStatus)
      .reduce(combineCultureCacheStatus, undefined),
    hasMore: selected.length > requestedEnd ||
      pageSuccesses[pageNo - 1].some(resultHasNextPage),
    partial: failures.length > 0,
  });
}


// collectCulturePlacePage는 "요청한 pageNo 하나당 새 매칭이 pageSize개씩
// 나온다"고 가정하고 오프셋을 (pageNo-1)*pageSize로 계산한다. 문학·음악처럼
// 실제 매칭이 희귀한 카테고리는 이 가정이 깨져서, 뒤쪽 원본 페이지에서
// 분명히 찾아낸 매칭인데도 그 오프셋 밖으로 밀려나 어떤 페이지 응답에도
// 나타나지 않고 사라져 버린다 (예: 통영의 '박경리 기념관'이 문학 필터에서
// 이렇게 누락되는 걸 실제로 확인했다 — 3번째 원본 페이지에서 발견은 되지만
// 오프셋 100~149 구간에는 아무것도 없어 빈 배열로만 응답됨). 원본 후보를
// 최대 MAX_CULTURE_PAGE 페이지까지 전부 모아 한 번에 분류·선별하면 이
// 오프셋 불일치가 생기지 않는다 — 이후 페이지네이션은 이 완전한 목록을
// 그대로 잘라서 쓰면 되므로 항상 정확하다.
async function fetchAllRawPages(fetchPage, baseParams, logger) {
  const items = [];
  let cacheStatus;
  let firstPageError = null;
  let partialFailure = false;

  for (let pageNo = 1; pageNo <= MAX_CULTURE_PAGE; pageNo += 1) {
    let result;
    try {
      result = await fetchPage({ ...baseParams, pageNo, numOfRows: MAX_CULTURE_RESULTS });
    } catch (error) {
      partialFailure = true;
      if (pageNo === 1) {
        firstPageError = error;
      }
      logger?.warn?.('원본 장소 후보 일부를 불러오지 못했습니다.', {
        errorName: error?.name || 'Error',
      });
      break;
    }
    items.push(...result.items);
    cacheStatus = combineCultureCacheStatus(cacheStatus, result.cacheStatus);
    if (result.items.length < MAX_CULTURE_RESULTS) {
      break;
    }
  }

  // 첫 페이지부터 실패해서 이 소스에서 아무것도 못 건진 경우에만
  // "이 소스는 완전히 실패했다"로 표시한다 (collectAllCulturePlaces가
  // 모든 소스가 이렇게 실패했을 때만 에러를 전파하도록 쓴다).
  return {
    items,
    cacheStatus,
    error: items.length === 0 ? firstPageError : null,
    partialFailure,
  };
}

// 문화 필터로 실제 매칭되는 관광지를 전부(상한 없음) 모은다.
// getSpotsByRegion의 목록과 countLiveCulturePlaces의 배지 개수가
// 이 함수 하나로 항상 일치한다.
async function collectAllCulturePlaces(placesService, tourCodes, cultureName, logger) {
  const baseRequests = Array.isArray(tourCodes) ? tourCodes : [tourCodes];
  const keywords = CULTURE_SEARCH_KEYWORDS[cultureName] || [];
  const officialQuery = CULTURE_OFFICIAL_QUERY_CODES[cultureName];

  const [primaryAreaResults, keywordResults] = await Promise.all([
    Promise.all(
      baseRequests.map(request =>
        fetchAllRawPages(
          params => placesService.getAreaBasedPlaces(params),
          officialQuery ? { ...request, ...officialQuery } : request,
          logger,
        )),
    ),
    Promise.all(
      baseRequests.flatMap(request =>
        keywords.map(keyword =>
          fetchAllRawPages(
            params => placesService.searchPlacesByKeyword(params),
            { ...request, keyword },
            logger,
          ))),
    ),
  ]);
  const sourceResults = [
    ...primaryAreaResults,
    ...keywordResults,
  ];

  // 하나의 TourAPI 신분류 코드와 정확히 대응되는 문화는 광범위한 지역
  // 목록 대신 공식 코드 조회를 기본 후보 소스로 쓴다. 다만 분류 누락으로
  // 실제 장소가 사라지거나 공식 조회 장애가 전체 목록 장애로 번지지 않도록,
  // 엄격한 결과가 floor보다 적거나 공식 소스 하나라도 실패했을 때만 기존
  // 지역 전체 목록을 추가 후보로 조회한다.
  const primaryStrictItems = selectPlacesForCulture(
    sourceResults.map(result => result.items),
    cultureName,
    { limit: Number.MAX_SAFE_INTEGER, allowCumulative: true },
  );
  const needsUnfilteredFallback = officialQuery && (
    primaryStrictItems.length < CULTURE_RESULT_FLOOR ||
    primaryAreaResults.some(result => result.partialFailure)
  );

  if (needsUnfilteredFallback) {
    const fallbackResults = await Promise.all(
      baseRequests.map(request =>
        fetchAllRawPages(
          params => placesService.getAreaBasedPlaces(params),
          request,
          logger,
        )),
    );
    sourceResults.push(...fallbackResults);
  }

  /*
   * 부분 성공 계약: 후보 source 하나라도 성공하면 검증된 부분 결과를 쓰고,
   * 공식·키워드·조건부 fallback이 전부 첫 페이지부터 실패했을 때만 오류를
   * 전파한다.
   */
  if (sourceResults.every(result => result.error)) {
    throw sourceResults[0].error;
  }

  const rawGroups = sourceResults.map(result => result.items);
  const cacheStatus = sourceResults
    .map(result => result.cacheStatus)
    .reduce((combined, status) => combineCultureCacheStatus(combined, status), undefined);

  const items = selectPlacesForCulture(rawGroups, cultureName, {
    limit: Number.MAX_SAFE_INTEGER,
    allowCumulative: true,
  });

  if (items.length < CULTURE_RESULT_FLOOR) {
    const relaxed = selectPlacesForCulture(rawGroups, cultureName, {
      limit: Number.MAX_SAFE_INTEGER,
      allowCumulative: true,
      relaxed: true,
    });
    const seen = new Set(items.map(place => place.contentId));
    for (const place of relaxed) {
      if (items.length >= CULTURE_RESULT_FLOOR) {
        break;
      }
      if (!seen.has(place.contentId)) {
        items.push(place);
        seen.add(place.contentId);
      }
    }
  }

  return {
    items,
    cacheStatus,
    // 후보 소스 중 일부 페이지라도 실패했으면 결과가 불완전할 수 있다.
    partial: sourceResults.some(result => result.partialFailure),
  };
}

module.exports = {
  CULTURE_RESULT_FLOOR,
  collectAllCulturePlaces,
  collectAreaPlacePage,
  collectCulturePlacePage,
  combineCultureCacheStatus,
  isSupportedCulture,
  resultHasNextPage,
  reclassifyPlace,
  selectPlacesForCulture,
};
