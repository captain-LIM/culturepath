const cachedPlacesService = require('../services/cachedPlacesService');
const relatedPlacesService = require('../services/relatedPlacesService');
const { ExternalApiError } = require('../utils/externalApiError');
const {
  DEFAULT_CULTURE_RESULTS,
  MAX_CULTURE_PAGE,
  MAX_CULTURE_RESULTS,
} = require('../config/cultureCategoryMap');
const {
  collectCulturePlacePage,
  isSupportedCulture,
  selectPlacesForCulture,
} = require('../services/culturePlaceSelection');
const { publicPlaceError } = require('../utils/publicPlaceError');
const { MAX_PLACE_DETAIL_IMAGES } = require('../config/placeMedia');
const { resolveLang } = require('../utils/resolveLang');
const { normalizePagination } = require('../utils/publicDataValidation');

function toPublicPlace(place) {
  const result = {
    ...place,
    address: place.address || '',
    tel: place.tel || '',
    openTime: place.openTime || '',
    category: place.category || '기타',
    region: place.regionName || null,
  };
  if (Array.isArray(result.images)) {
    result.images = result.images.slice(0, MAX_PLACE_DETAIL_IMAGES);
  }
  return result;
}

function setPaginationHeaders(res, pagination, returnedCount) {
  const values = {
    'X-Page-No': pagination?.pageNo ?? 1,
    'X-Num-Of-Rows': pagination?.numOfRows ?? returnedCount,
    'X-Total-Count': pagination?.totalCount ?? returnedCount,
  };

  if (typeof res.set === 'function') {
    res.set(values);
    return;
  }
  for (const [name, value] of Object.entries(values)) {
    res.setHeader?.(name, String(value));
  }
}

function setCacheStatusHeader(res, cacheStatus) {
  if (!cacheStatus) {
    return;
  }
  if (typeof res.set === 'function') {
    res.set({ 'X-Cache-Status': cacheStatus });
    return;
  }
  res.setHeader?.('X-Cache-Status', cacheStatus);
}

const publicError = publicPlaceError;

// 한글 호환 자모(ㄱ~ㅎ, ㅏ~ㅣ)는 IME가 음절을 조합하는 도중에만 단독으로 나타난다.
const INCOMPLETE_HANGUL_PATTERN = /[ㄱ-ㆎ]/;

function hasIncompleteHangul(value) {
  return INCOMPLETE_HANGUL_PATTERN.test(String(value || ''));
}

function createPlacesController(options = {}) {
  const service =
    options.placesService ||
    options.tourApiService ||
    cachedPlacesService;
  const relatedService =
    options.relatedPlacesService ||
    relatedPlacesService;
  const logger = options.logger || console;

  async function searchPlaces(req, res) {
    try {
      const query = String(req.query?.q || '').trim();
      const culture = String(req.query?.culture || '').trim();
      const lDongRegnCd = req.query?.lDongRegnCd;
      const lDongSignguCd = req.query?.lDongSignguCd;
      if (!query && !lDongRegnCd) {
        throw new ExternalApiError('q 또는 lDongRegnCd가 필요합니다.', {
          code: 'VALIDATION_ERROR',
          service: 'tour',
          operation: 'placesSearch',
        });
      }
      if (query && query.length < 2) {
        throw new ExternalApiError('q는 2자 이상이어야 합니다.', {
          code: 'VALIDATION_ERROR',
          service: 'tour',
          operation: 'placesSearch',
        });
      }
      if (culture && !isSupportedCulture(culture)) {
        throw new ExternalApiError('지원하지 않는 문화 카테고리입니다.', {
          code: 'VALIDATION_ERROR',
          service: 'tour',
          operation: 'placesSearch',
        });
      }
      // 한글 입력 중에는 '경ㅂ', '경복ㄱ'처럼 조합이 끝나지 않은 자모가 섞인 검색어가
      // 키 입력마다 들어온다. 이런 검색어는 TourAPI에서 결과가 나올 수 없으므로
      // 외부 호출과 할당량을 쓰지 않고 빈 결과를 바로 돌려준다.
      if (query && hasIncompleteHangul(query)) {
        setPaginationHeaders(res, { pageNo: 1, numOfRows: 0, totalCount: 0 }, 0);
        return res.json([]);
      }

      const request = {
        lDongRegnCd,
        lDongSignguCd,
        contentTypeId: req.query?.contentTypeId,
        arrange: req.query?.arrange,
        pageNo: req.query?.pageNo,
        numOfRows: req.query?.numOfRows,
      };
      const culturePagination = culture && !query
        ? normalizePagination(
            request.pageNo,
            request.numOfRows,
            { service: 'tour', operation: 'placesSearch' },
            {
              defaultNumOfRows: DEFAULT_CULTURE_RESULTS,
              maxPageNo: MAX_CULTURE_PAGE,
              maxNumOfRows: MAX_CULTURE_RESULTS,
            },
          )
        : null;
      let filteredItems;
      let pagination;
      let cacheStatus;

      if (culture && !query) {
        const cultureResult = await collectCulturePlacePage({
          placesService: service,
          culture,
          request: {
            ...request,
            ...culturePagination,
          },
          limit: culturePagination.numOfRows,
          logger,
        });
        filteredItems = cultureResult.items;
        cacheStatus = cultureResult.cacheStatus;
        pagination = {
          pageNo: culturePagination.pageNo,
          numOfRows: culturePagination.numOfRows,
          totalCount: filteredItems.length,
        };
      } else {
        const result = query
          ? await service.searchPlacesByKeyword({ ...request, keyword: query })
          : await service.getAreaBasedPlaces(request);
        cacheStatus = result.cacheStatus;
        const cultureLimit = Number(result.pagination?.numOfRows) ||
          DEFAULT_CULTURE_RESULTS;
        filteredItems = culture
          ? selectPlacesForCulture([result.items], culture, {
              limit: cultureLimit,
            })
          : result.items;
        pagination = culture
          ? {
              ...result.pagination,
              numOfRows: cultureLimit,
              totalCount: filteredItems.length,
            }
          : result.pagination;
      }

      setCacheStatusHeader(res, cacheStatus);
      setPaginationHeaders(res, pagination, filteredItems.length);
      return res.json(filteredItems.map(toPublicPlace));
    } catch (error) {
      const response = publicError(error);
      if (response.status === 500) {
        logger?.error?.('장소 검색 처리에 실패했습니다.', {
          errorName: error?.name || 'Error',
        });
      }
      return res.status(response.status).json(response.body);
    }
  }

  async function getPlaceDetail(req, res) {
    try {
      const result = await service.getPlaceDetail({
        contentId: req.params?.id,
        lang: resolveLang(req),
      });
      const wrapped =
        result &&
        Object.prototype.hasOwnProperty.call(result, 'item') &&
        Object.prototype.hasOwnProperty.call(result, 'cacheStatus');
      const place = wrapped ? result.item : result;
      setCacheStatusHeader(res, wrapped ? result.cacheStatus : null);
      if (!place) {
        return res.status(404).json({
          code: 'PLACE_NOT_FOUND',
          message: '장소를 찾을 수 없습니다.',
          retryable: false,
        });
      }
      return res.json(toPublicPlace(place));
    } catch (error) {
      const response = publicError(error);
      if (response.status === 500) {
        logger?.error?.('장소 상세 처리에 실패했습니다.', {
          errorName: error?.name || 'Error',
        });
      }
      return res.status(response.status).json(response.body);
    }
  }

  async function getRelatedPlaces(req, res) {
    try {
      const lang = resolveLang(req);
      const result = await relatedService.getRelatedPlaces({
        contentId: req.params?.id,
      });
      if (!result) {
        return res.status(404).json({
          code: 'PLACE_NOT_FOUND',
          message: '장소를 찾을 수 없습니다.',
          retryable: false,
        });
      }
      setCacheStatusHeader(res, result.cacheStatus);
      // 연관 장소 목록은 국문으로만 캐시되어 있어, 목록 화면/상세 화면과
      // 같은 번역 오버레이를 요청 시점에 덧씌워야 다른 언어에서도 보인다.
      const items = lang !== 'ko'
        ? await service.attachTranslationOverlay(result.items, lang)
        : result.items;
      return res.json(items.map(toPublicPlace));
    } catch (error) {
      const response = publicError(error);
      if (response.status === 500) {
        logger?.error?.('연관 장소 처리에 실패했습니다.', {
          errorName: error?.name || 'Error',
        });
      }
      return res.status(response.status).json(response.body);
    }
  }

  return Object.freeze({ getPlaceDetail, getRelatedPlaces, searchPlaces });
}

const defaultController = createPlacesController();
const { getPlaceDetail, getRelatedPlaces, searchPlaces } = defaultController;

module.exports = {
  createPlacesController,
  getPlaceDetail,
  getRelatedPlaces,
  publicError,
  setCacheStatusHeader,
  searchPlaces,
  toPublicPlace,
};
