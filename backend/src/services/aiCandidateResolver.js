'use strict';

const cachedPlacesService = require('./cachedPlacesService');
const placeCacheRepository = require('../repositories/placeCacheRepository');
const { CULTURE_CATEGORIES } = require('../config/cultureCategoryMap');
const { REGION_DEFINITIONS } = require('../config/regionCatalog');
const { getTourRegionCodes } = require('../config/tourRegionCodes');
const {
  collectAllCulturePlaces,
  combineCultureCacheStatus,
  selectPlacesForCulture,
} = require('./culturePlaceSelection');

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;
const MAX_CULTURES_PER_RESOLUTION = 2;
// 캐시 서비스 하위 조회 상한(캐시 적중도 포함). 지역 장소 목록과 같은 집계는
// 지역 목록 최대 5페이지와 문화 검색어 최대 3개를 쓰므로, 두 개 시군구로 나뉜
// 지역(전주·포항)까지 한 문화에 20회 안팎이 필요하다. 실제 TourAPI 호출은
// 공공데이터 속도 제한기를 거친다.
const MAX_CANDIDATE_SERVICE_CALLS = 40;

class CandidateBudgetError extends Error {
  constructor() {
    super('AI 관광지 후보 조회 호출 한도를 초과했습니다.');
    this.name = 'CandidateBudgetError';
    this.code = 'AI_CANDIDATE_BUDGET_EXHAUSTED';
  }
}

function normalizeLimit(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(parsed, MAX_LIMIT)
    : DEFAULT_LIMIT;
}

function toSource(place, region, culture) {
  const contentId = String(place?.contentId || '').trim();
  const title = String(place?.title || '').trim();
  if (!/^\d+$/.test(contentId) || !title) return null;
  return Object.freeze({
    contentId,
    title: title.slice(0, 200),
    address: String(place.address || '').slice(0, 500),
    category: culture,
    cultures: Array.isArray(place.cultures) ? [...place.cultures] : [culture],
    region,
    regionName: REGION_DEFINITIONS[region]?.name || region,
    contentTypeId: place.contentTypeId == null ? null : String(place.contentTypeId),
    imageUrl: place.imageUrl || null,
    thumbnailUrl: place.thumbnailUrl || null,
    latitude: place.latitude ?? null,
    longitude: place.longitude ?? null,
    trustedSource: true,
  });
}

function isPlaceInRegion(place, regionRequests) {
  const regionCode = String(place?.lDongRegnCd || '').trim();
  const districtCode = String(place?.lDongSignguCd || '').trim();
  return regionRequests.some(request =>
    regionCode === request.lDongRegnCd &&
    (!request.lDongSignguCd || districtCode === request.lDongSignguCd),
  );
}

function createAiCandidateResolver(options = {}) {
  const placesService = options.placesService || cachedPlacesService;
  const cacheRepository = options.cacheRepository || placeCacheRepository;
  const logger = options.logger || console;

  function createBudgetedPlacesService(maxCalls = MAX_CANDIDATE_SERVICE_CALLS) {
    let used = 0;
    async function call(method, input) {
      if (used >= maxCalls) throw new CandidateBudgetError();
      used += 1;
      return placesService[method](input);
    }
    return Object.freeze({
      getAreaBasedPlaces: input => call('getAreaBasedPlaces', input),
      searchPlacesByKeyword: input => call('searchPlacesByKeyword', input),
      used: () => used,
    });
  }

  async function collectCulture(region, culture, limit, scopedPlacesService) {
    if (!CULTURE_CATEGORIES.includes(culture)) {
      throw new RangeError('지원하지 않는 문화 카테고리입니다.');
    }
    const tourCodes = getTourRegionCodes(region);
    if (!tourCodes) throw new RangeError('지원하지 않는 지역입니다.');

    // 지역 장소 목록 화면(GET /regions/:code/spots)과 같은 집계를 쓴다. 예전처럼
    // 지역 목록 1페이지의 앞부분만 보면 통영 '박경리 기념관'처럼 뒤쪽 원본
    // 페이지에 있는 문화 장소를 놓쳐, 같은 조건인데 목록에는 3곳·AI에는 1곳만
    // 나왔다. 같은 캐시 키를 공유하므로 한 화면이 받아 둔 결과를 다른 화면이 쓴다.
    // 호출 한도를 넘긴 하위 조회는 집계 안에서 부분 실패로 처리된다.
    const candidateService = scopedPlacesService || createBudgetedPlacesService();
    const result = await collectAllCulturePlaces(candidateService, tourCodes, culture, logger);
    return {
      items: result.items.slice(0, limit),
      cacheStatus: result.cacheStatus ?? null,
      partial: Boolean(result.partial),
    };
  }

  async function resolve({ region, cultures, limit } = {}) {
    const normalizedRegion = String(region || '').trim();
    if (!REGION_DEFINITIONS[normalizedRegion]) {
      throw new RangeError('지원하지 않는 지역입니다.');
    }
    const normalizedCultures = [...new Set(Array.isArray(cultures) ? cultures : [])]
      .filter(culture => CULTURE_CATEGORIES.includes(culture));
    if (normalizedCultures.length === 0) {
      return Object.freeze({
        items: [],
        cacheStatus: null,
        partial: false,
        region: normalizedRegion,
      });
    }
    if (normalizedCultures.length > MAX_CULTURES_PER_RESOLUTION) {
      throw new RangeError(`한 번에 문화 카테고리는 최대 ${MAX_CULTURES_PER_RESOLUTION}개까지 조회할 수 있습니다.`);
    }

    const maxItems = normalizeLimit(limit);
    const perCultureLimit = Math.max(3, Math.ceil(maxItems / normalizedCultures.length));
    const callsPerCulture = Math.floor(
      MAX_CANDIDATE_SERVICE_CALLS / normalizedCultures.length,
    );
    const successes = [];
    const failures = [];
    for (const culture of normalizedCultures) {
      try {
        const result = await collectCulture(
          normalizedRegion,
          culture,
          perCultureLimit,
          createBudgetedPlacesService(callsPerCulture),
        );
        successes.push({ ...result, culture });
      } catch (error) {
        failures.push({ status: 'rejected', reason: error });
      }
    }
    if (successes.length === 0 && failures.length > 0) throw failures[0].reason;

    const byId = new Map();
    for (const result of successes) {
      for (const place of result.items) {
        const source = toSource(place, normalizedRegion, result.culture);
        if (source && !byId.has(source.contentId)) byId.set(source.contentId, source);
      }
    }
    return Object.freeze({
      items: [...byId.values()].slice(0, maxItems),
      cacheStatus: successes
        .map(result => result.cacheStatus)
        .reduce(combineCultureCacheStatus, undefined),
      partial: failures.length > 0 || successes.some(result => result.partial),
      region: normalizedRegion,
    });
  }

  async function rehydrate({ contentIds, region, cultures, limit } = {}) {
    const normalizedIds = [...new Set(Array.isArray(contentIds) ? contentIds.map(String) : [])]
      .filter(contentId => /^\d+$/.test(contentId));
    const normalizedCultures = [...new Set(Array.isArray(cultures) ? cultures : [])]
      .filter(culture => CULTURE_CATEGORIES.includes(culture));
    const regionRequests = getTourRegionCodes(region);
    if (!REGION_DEFINITIONS[region] || !regionRequests) {
      throw new RangeError('지원하지 않는 지역입니다.');
    }
    if (normalizedIds.length === 0 || normalizedCultures.length === 0) {
      return resolve({ region, cultures: normalizedCultures, limit });
    }

    try {
      const records = await cacheRepository.findPlaces(normalizedIds);
      if (!records) return resolve({ region, cultures: normalizedCultures, limit });
      const summaries = records
        .map(record => record?.summary)
        .filter(place => place && isPlaceInRegion(place, regionRequests));
      const cultureById = new Map();
      for (const culture of normalizedCultures) {
        for (const place of selectPlacesForCulture([summaries], culture, {
          limit: MAX_LIMIT,
        })) {
          const contentId = String(place.contentId);
          if (!cultureById.has(contentId)) cultureById.set(contentId, culture);
        }
      }
      const byId = new Map(summaries.map(place => [String(place.contentId), place]));
      const items = normalizedIds
        .map(contentId => {
          const culture = cultureById.get(contentId);
          return culture ? toSource(byId.get(contentId), region, culture) : null;
        })
        .filter(Boolean)
        .slice(0, normalizeLimit(limit));
      return Object.freeze({
        items,
        cacheStatus: 'HIT',
        partial: items.length < normalizedIds.length,
        region,
      });
    } catch (error) {
      logger?.warn?.('AI 세션 후보 MySQL 재검증 실패 후 조건 검색으로 복구합니다.', {
        errorName: error?.name || 'Error',
      });
      return resolve({ region, cultures: normalizedCultures, limit });
    }
  }

  async function getDetail({ contentId } = {}) {
    const normalizedId = String(contentId || '').trim();
    if (!/^\d+$/.test(normalizedId)) {
      throw new RangeError('올바른 TourAPI contentId가 필요합니다.');
    }
    const result = await placesService.getPlaceDetail({ contentId: normalizedId });
    const item = result?.item;
    if (!item) {
      return Object.freeze({ item: null, cacheStatus: result?.cacheStatus || null });
    }
    if (String(item.contentId || '') !== normalizedId) {
      throw new RangeError('관광지 상세 contentId가 요청과 일치하지 않습니다.');
    }
    return Object.freeze({
      item: Object.freeze({
        overview: String(item.overview || '').slice(0, 1500),
        openTime: String(item.openTime || '').slice(0, 300),
        restDate: String(item.restDate || '').slice(0, 300),
        parking: String(item.parking || '').slice(0, 300),
        tel: String(item.tel || '').slice(0, 100),
        homepage: String(item.homepage || '').slice(0, 500),
      }),
      cacheStatus: result?.cacheStatus || null,
    });
  }

  return Object.freeze({ collectCulture, getDetail, rehydrate, resolve });
}

module.exports = {
  CandidateBudgetError,
  DEFAULT_LIMIT,
  MAX_CANDIDATE_SERVICE_CALLS,
  MAX_CULTURES_PER_RESOLUTION,
  MAX_LIMIT,
  createAiCandidateResolver,
  normalizeLimit,
  isPlaceInRegion,
  toSource,
};
