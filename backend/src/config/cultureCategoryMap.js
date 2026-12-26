'use strict';

const CULTURE_CATEGORIES = Object.freeze([
  '독립서점·책방',
  '문학',
  '음악',
  '전통주·양조장',
  '로컬 미식',
  '공예·공방',
  '근대 문화유산',
  '미술·갤러리',
  '영화·애니메이션',
  '커피·카페',
]);

const DEFAULT_CULTURE_RESULTS = 20;
const MAX_CULTURE_PAGE = 5;
const MAX_CULTURE_RESULTS = 50;

const CULTURE_MATCH_STRENGTH = Object.freeze({
  NONE: 0,
  TITLE_KEYWORD: 1,
  OFFICIAL_CLASSIFICATION: 2,
  CONTENT_ID_OVERRIDE: 3,
});

// TourAPI 분류만으로 구분하기 어려운 장소를 contentId 기준으로 보정한다.
// 검증되지 않은 ID는 추측해서 추가하지 않는다.
const CONTENT_ID_OVERRIDES = Object.freeze({
  // TourAPI 신분류는 일반 박물관(VE07)으로만 제공하지만 장소 자체가
  // 근대사를 직접 다루는 것이 2026-08-24 국문 상세조회로 확인됐다.
  1684836: Object.freeze(['근대 문화유산']), // 군산근대역사박물관
  2607311: Object.freeze(['근대 문화유산']), // 목포근대역사관 1관
});

// culture만 지정되고 q가 없는 검색에서 searchKeyword2를 직접 호출할 때 쓰는
// 대표 검색어들. 문화 카테고리 하나당 검색어 하나만 쓰면 그 단어가 제목에
// 없는 실제 장소들이 후보에서 통째로 빠져 결과가 지나치게 적어진다. 문화별로
// 서로 다른 관점의 대표어 2개를 병렬 검색해 후보 폭을 넓힌다. KEYWORD_RULES·
// TourAPI 공식 소분류 명칭과 겹치는 안전한 단어만 사용한다.
const CULTURE_SEARCH_KEYWORDS = Object.freeze({
  '독립서점·책방': Object.freeze(['서점', '책방']),
  '문학': Object.freeze(['문학관', '문학']),
  '음악': Object.freeze(['공연장', '음악당', '콘서트홀']),
  '전통주·양조장': Object.freeze(['양조장', '전통주', '소주', '막걸리', '브루어리']),
  '로컬 미식': Object.freeze(['전통시장', '중앙시장', '향토음식']),
  '공예·공방': Object.freeze(['공방', '공예']),
  '근대 문화유산': Object.freeze(['근대건축물', '근대역사', '개항']),
  '미술·갤러리': Object.freeze(['미술관', '갤러리']),
  '영화·애니메이션': Object.freeze(['영화관', '애니메이션']),
  '커피·카페': Object.freeze(['카페', '커피']),
});

// lclsSystmCode2(신분류체계) 중분류·소분류 코드값은 getClassificationCodes()
// 라이브 조회로 확인했다(2026-08-06). 우리 10개 문화 카테고리와 명확히
// 일대일 대응되는 코드만 등록하고, 박물관/기념관/과학관처럼 애매한 코드는
// 추가하지 않는다.
const MID_CLASSIFICATION_CODE_RULES = Object.freeze({
  FD05: '커피·카페', // 카페/찻집
  EX02: '공예·공방', // 공예체험
});

const SUB_CLASSIFICATION_CODE_RULES = Object.freeze({
  VE070600: '미술·갤러리', // 미술관/화랑
  VE060100: '음악', // 공연장
  VE060200: '영화·애니메이션', // 영화관
  HS011100: '근대 문화유산', // 근대건축물
  // 2026-12-26 lclsSystmCode2 라이브 조회로 VE12(기타문화관광지) > VE120100이
  // '서점'임을 확인했다. 실제 동네 책방(다시서점·최인아책방·고래책방·봄날의 책방
  // 등)은 대부분 이 코드로 등록돼 있어, 제목 키워드만으로는 제목에 '서점·책방'이
  // 없는 곳(유어마인드·별책부록 등)이 빠지고 VE 게이트에도 걸려 지역마다 몇 곳만 나왔다.
  VE120100: '독립서점·책방', // 서점
});

// AI 후보 resolver와 문화 장소 목록이 공식 코드로 upstream 후보를 먼저 좁힐 때 쓴다.
// 하나의 코드로 의미가 충분히 명확한 문화만 등록한다.
const CULTURE_OFFICIAL_QUERY_CODES = Object.freeze({
  '독립서점·책방': Object.freeze({
    lclsSystm1: 'VE', lclsSystm2: 'VE12', lclsSystm3: 'VE120100',
  }),
  '커피·카페': Object.freeze({ lclsSystm1: 'FD', lclsSystm2: 'FD05' }),
  '공예·공방': Object.freeze({ lclsSystm1: 'EX', lclsSystm2: 'EX02' }),
  '미술·갤러리': Object.freeze({
    lclsSystm1: 'VE', lclsSystm2: 'VE07', lclsSystm3: 'VE070600',
  }),
  음악: Object.freeze({
    lclsSystm1: 'VE', lclsSystm2: 'VE06', lclsSystm3: 'VE060100',
  }),
  '영화·애니메이션': Object.freeze({
    lclsSystm1: 'VE', lclsSystm2: 'VE06', lclsSystm3: 'VE060200',
  }),
  '근대 문화유산': Object.freeze({
    lclsSystm1: 'HS', lclsSystm2: 'HS01', lclsSystm3: 'HS011100',
  }),
});

// 대형마트·올리브영·백화점 같은 프랜차이즈 지점명이 지명+'점'으로 끝날 때
// (예: '이마트 수서점', '올리브영 연신내범서점', 'NC백화점 강서점') 그
// 지명의 마지막 음절이 우연히 '서'로 끝나면 '서점'이라는 부분 문자열과
// 그대로 일치해 버려 실사용에서 다수의 오탐이 확인됐다. '독립'서점이라는
// 카테고리 취지상 체인점은 애초에 대상이 아니므로, 잘 알려진 프랜차이즈
// 표기가 제목에 포함되면 서점·책방 키워드가 있어도 매칭에서 제외한다.
const FRANCHISE_BRANDS =
  '이마트|홈플러스|롯데마트|다이소|올리브영|ABC\\s*마트|GS25|CU|세븐일레븐|스타벅스|투썸플레이스|백화점|아울렛|편의점|교보문고|영풍문고|반디앤루니스|알라딘|예스24|YES24';
const FRANCHISE_EXCLUSION_LOOKAHEAD = `(?!.*(?:${FRANCHISE_BRANDS}))`;
const FRANCHISE_BRAND_PATTERN = new RegExp(FRANCHISE_BRANDS, 'i');

// 쇼핑·숙박·음식·체험 분류에서 '서점'은 거의 항상 지명+'점'(예: '금강제화
// 랜드로바 대구성서점', '보배쭈꾸미 구서점')이었다(2026-12-26 전국 '서점' 검색
// 38건 확인). 이 분류에서는 지점명과 헷갈리지 않는 표현일 때만 책방으로 본다.
const BOOKSTORE_UNAMBIGUOUS_PATTERN = /독립\s*서점|책방|북스테이|헌책방|고서점/i;
const BOOKSTORE_BRANCH_PRONE_TOP_LEVELS = new Set(['SH', 'AC', 'FD', 'EX']);

const KEYWORD_RULES = Object.freeze([
  [
    '독립서점·책방',
    new RegExp(
      `^${FRANCHISE_EXCLUSION_LOOKAHEAD}.*(?:독립\\s*서점|서점|책방|북스테이|헌책방|고서점)`,
      'i',
    ),
  ],
  ['문학', /문학|문학관|작가|소설가|시인|박경리|유치환|청마/i],
  ['음악', /음악|공연장|콘서트|국악|오페라|재즈|뮤직/i],
  ['전통주·양조장', /전통주|막걸리|소주|양조장|브루어리|주조장|와이너리|술도가/i],
  ['로컬 미식', /향토\s*음식|로컬\s*푸드|맛집|전통시장|중앙시장|재래시장|원조|노포/i],
  ['공예·공방', /공예|공방|도예|나전칠기|한지|목공|금속공예/i],
  ['근대 문화유산', /근대|개항|적산가옥|일제강점기|등록문화재/i],
  ['미술·갤러리', /미술|미술관|갤러리|아트센터|예술관/i],
  ['영화·애니메이션', /영화|극장|시네마|애니메이션|만화/i],
  ['커피·카페', /커피|카페|로스터리|다방/i],
]);

const TOP_LEVEL_CANDIDATES = Object.freeze({
  AC: new Set(['독립서점·책방']),
  FD: new Set(['전통주·양조장', '로컬 미식', '커피·카페']),
  VE: new Set([
    '독립서점·책방',
    '문학',
    '음악',
    '전통주·양조장',
    '공예·공방',
    '미술·갤러리',
    '영화·애니메이션',
  ]),
  HS: new Set(['문학', '근대 문화유산']),
  SH: new Set(['독립서점·책방', '공예·공방']),
  EX: new Set(['전통주·양조장', '공예·공방']),
});

function normalizeCategories(categories) {
  const requested = new Set(Array.isArray(categories) ? categories : []);
  return CULTURE_CATEGORIES.filter(category => requested.has(category));
}

function getTopLevelCode(item) {
  const code = getClassificationCodes(item).find(value => value.length === 2) || '';
  return code.slice(0, 2);
}

function getClassificationCodes(item) {
  const values = [
    item?.lclsSystm1,
    item?.lclsSystm2,
    item?.lclsSystm3,
    item?.lclsSystmCode1,
    item?.lcls_systm1,
    item?.lcls_systm2,
    item?.lcls_systm3,
    ...(Array.isArray(item?.lclsSystmCodes) ? item.lclsSystmCodes : []),
  ];

  return values
    .map(value => String(value ?? '').trim().toUpperCase())
    .filter((value, index, all) => value && all.indexOf(value) === index);
}

function getCultureMatchStrengths(item, options = {}) {
  const contentId = String(item?.contentid ?? item?.contentId ?? '').trim();
  const overrides = options.contentIdOverrides || CONTENT_ID_OVERRIDES;

  if (Object.prototype.hasOwnProperty.call(overrides, contentId)) {
    return new Map(
      normalizeCategories(overrides[contentId]).map(category => [
        category,
        CULTURE_MATCH_STRENGTH.CONTENT_ID_OVERRIDE,
      ]),
    );
  }

  const title = String(item?.title || '').trim();
  const topLevelCode = getTopLevelCode(item);
  const hasClassificationCode = topLevelCode.length > 0;
  const allowedCategories = TOP_LEVEL_CANDIDATES[topLevelCode];
  const matches = new Map();

  // relaxed: 지역·문화 조합에 결과가 너무 적을 때만 쓰는 보조 통과 기준.
  // top-level 코드가 우리가 아는 문화 인접 그룹(FD/VE/HS/SH/EX/AC)인데
  // 그 그룹의 후보 목록에 이 카테고리만 빠져있는 경우에 한해 게이트를
  // 건너뛴다 — 예를 들어 카페/찻집(top-level FD)으로 분류된 장소를
  // 독립서점 후보로도 다시 볼 때. top-level 코드가 아예 우리 그룹에 없는
  // 경우('NA' 등, 문화와 무관함이 이미 확인된 분류)는 relaxed에서도
  // 절대 통과시키지 않는다. 프랜차이즈 제외(FRANCHISE_EXCLUSION_LOOKAHEAD)는
  // 정규식 자체에 내장돼 있어 relaxed에서도 그대로 적용된다.
  const skipTopLevelGate = options.relaxed === true;

  for (const [category, pattern] of KEYWORD_RULES) {
    const categoryAllowed = !hasClassificationCode
      ? true
      : allowedCategories
        ? (allowedCategories.has(category) || skipTopLevelGate)
        : false;
    const branchNameRisk = category === '독립서점·책방' &&
      BOOKSTORE_BRANCH_PRONE_TOP_LEVELS.has(topLevelCode) &&
      !BOOKSTORE_UNAMBIGUOUS_PATTERN.test(title);
    if (categoryAllowed && !branchNameRisk && pattern.test(title)) {
      matches.set(category, CULTURE_MATCH_STRENGTH.TITLE_KEYWORD);
    }
  }

  for (const code of getClassificationCodes(item)) {
    const category =
      MID_CLASSIFICATION_CODE_RULES[code] ||
      SUB_CLASSIFICATION_CODE_RULES[code];
    if (category) {
      matches.set(category, CULTURE_MATCH_STRENGTH.OFFICIAL_CLASSIFICATION);
    }
  }

  // 공식 '서점' 코드에도 교보문고 같은 대형 체인이 섞여 있다. 독립서점 취지에
  // 맞지 않으므로 분류 코드와 무관하게 제외한다.
  if (matches.has('독립서점·책방') && FRANCHISE_BRAND_PATTERN.test(title)) {
    matches.delete('독립서점·책방');
  }

  return matches;
}

function classifyTourPlace(item, options = {}) {
  const matches = getCultureMatchStrengths(item, options);
  return CULTURE_CATEGORIES.filter(category => matches.has(category));
}

function getCultureMatchStrength(item, culture, options = {}) {
  if (!CULTURE_CATEGORIES.includes(culture)) {
    return CULTURE_MATCH_STRENGTH.NONE;
  }
  return getCultureMatchStrengths(item, options).get(culture) ||
    CULTURE_MATCH_STRENGTH.NONE;
}

module.exports = {
  CONTENT_ID_OVERRIDES,
  CULTURE_CATEGORIES,
  CULTURE_OFFICIAL_QUERY_CODES,
  CULTURE_MATCH_STRENGTH,
  CULTURE_SEARCH_KEYWORDS,
  DEFAULT_CULTURE_RESULTS,
  MAX_CULTURE_PAGE,
  MAX_CULTURE_RESULTS,
  classifyTourPlace,
  getCultureMatchStrength,
};
