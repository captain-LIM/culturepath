'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  CULTURE_CATEGORIES,
  CULTURE_MATCH_STRENGTH,
  CULTURE_OFFICIAL_QUERY_CODES,
  classifyTourPlace,
  getCultureMatchStrength,
} = require('../src/config/cultureCategoryMap');

test('keeps official candidate queries limited to the seven exact culture mappings', () => {
  assert.deepEqual(CULTURE_OFFICIAL_QUERY_CODES, {
    '독립서점·책방': {
      lclsSystm1: 'VE', lclsSystm2: 'VE12', lclsSystm3: 'VE120100',
    },
    '커피·카페': { lclsSystm1: 'FD', lclsSystm2: 'FD05' },
    '공예·공방': { lclsSystm1: 'EX', lclsSystm2: 'EX02' },
    '미술·갤러리': {
      lclsSystm1: 'VE', lclsSystm2: 'VE07', lclsSystm3: 'VE070600',
    },
    음악: {
      lclsSystm1: 'VE', lclsSystm2: 'VE06', lclsSystm3: 'VE060100',
    },
    '영화·애니메이션': {
      lclsSystm1: 'VE', lclsSystm2: 'VE06', lclsSystm3: 'VE060200',
    },
    '근대 문화유산': {
      lclsSystm1: 'HS', lclsSystm2: 'HS01', lclsSystm3: 'HS011100',
    },
  });
});

test('classifies with conservative official-code and keyword rules', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '박경리 문학관', lclsSystm1: 'VE' }),
    ['문학'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: '전통주 양조장과 커피 카페', lclsSystm1: 'FD' }),
    ['전통주·양조장', '커피·카페'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: '원조 할매국밥', lclsSystm1: 'FD' }),
    ['로컬 미식'],
  );
});

test('no longer force-buckets unmatched food places into 로컬 미식', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '지역 음식점', lclsSystm1: 'FD' }),
    [],
  );
});

test('official classification prevents unrelated keyword assignment', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '커피가 있는 현대미술관', lclsSystm1: 'VE' }),
    ['미술·갤러리'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: '음악분수', lclsSystm1: 'NA' }),
    [],
  );
  assert.deepEqual(classifyTourPlace({ title: '음악 공연장' }), ['음악']);
});

test('contentId override is authoritative and follows category order', () => {
  const categories = classifyTourPlace(
    { contentid: '123', title: '분류 불가능 장소' },
    {
      contentIdOverrides: {
        123: ['커피·카페', '문학', '존재하지 않는 분류'],
      },
    },
  );

  assert.deepEqual(categories, ['문학', '커피·카페']);
  assert.ok(categories.every(category => CULTURE_CATEGORIES.includes(category)));
});

test('uses only the two MySQL-verified modern-history museum overrides', () => {
  assert.deepEqual(
    classifyTourPlace({
      contentId: '1684836',
      title: '군산근대역사박물관',
      lclsSystmCodes: ['VE', 'VE07', 'VE070100'],
    }),
    ['근대 문화유산'],
  );
  assert.deepEqual(
    classifyTourPlace({
      contentId: '2607311',
      title: '목포근대역사관 1관',
      lclsSystmCodes: ['VE', 'VE07', 'VE070300'],
    }),
    ['근대 문화유산'],
  );
  assert.deepEqual(
    classifyTourPlace({
      contentId: '999999',
      title: '지역 역사관',
      lclsSystmCodes: ['VE', 'VE07', 'VE070100'],
    }),
    [],
  );
});

test('keeps unmapped places without forcing a culture', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '일반 관광 안내소', lclsSystm1: 'NA' }),
    [],
  );
});

test('uses verified lclsSystm3 sub-codes even without a title keyword', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '오션뷰', lclsSystm1: 'VE', lclsSystm2: 'VE07', lclsSystm3: 'VE070600' }),
    ['미술·갤러리'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: '오후의 시간', lclsSystm1: 'VE', lclsSystm2: 'VE06', lclsSystm3: 'VE060100' }),
    ['음악'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: 'CGV', lclsSystm1: 'VE', lclsSystm2: 'VE06', lclsSystm3: 'VE060200' }),
    ['영화·애니메이션'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: '구 벨기에 영사관', lclsSystm1: 'HS', lclsSystm2: 'HS01', lclsSystm3: 'HS011100' }),
    ['근대 문화유산'],
  );
});

test('uses verified lclsSystm2 mid-codes even without a title keyword', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '온기', lclsSystm1: 'FD', lclsSystm2: 'FD05' }),
    ['커피·카페'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: '흙손', lclsSystm1: 'EX', lclsSystm2: 'EX02' }),
    ['공예·공방'],
  );
});

test('does not map unrelated TourAPI sub-codes such as generic museums', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '지역 역사관', lclsSystm1: 'VE', lclsSystm2: 'VE07', lclsSystm3: 'VE070100' }),
    [],
  );
});

test('code-based and keyword-based matches for the same category do not duplicate', () => {
  assert.deepEqual(
    classifyTourPlace({ title: '동네 카페', lclsSystm1: 'FD', lclsSystm2: 'FD05' }),
    ['커피·카페'],
  );
});

test('ranks override, official code, and title evidence without exposing search terms as evidence', () => {
  assert.equal(
    getCultureMatchStrength(
      { contentId: '123', title: '분류 불가능 장소' },
      '문학',
      { contentIdOverrides: { 123: ['문학'] } },
    ),
    CULTURE_MATCH_STRENGTH.CONTENT_ID_OVERRIDE,
  );
  assert.equal(
    getCultureMatchStrength(
      { title: '오후의 시간', lclsSystmCodes: ['VE', 'VE06', 'VE060100'] },
      '음악',
    ),
    CULTURE_MATCH_STRENGTH.OFFICIAL_CLASSIFICATION,
  );
  assert.equal(
    getCultureMatchStrength({ title: '작은 음악 공연장' }, '음악'),
    CULTURE_MATCH_STRENGTH.TITLE_KEYWORD,
  );
  assert.equal(
    getCultureMatchStrength(
      { title: '음악분수', lclsSystmCodes: ['NA'] },
      '음악',
    ),
    CULTURE_MATCH_STRENGTH.NONE,
  );
});

test('classifies normalized PlaceSummary code arrays with the same rules as raw TourAPI rows', () => {
  assert.deepEqual(
    classifyTourPlace({
      contentId: '1',
      title: '오션뷰',
      lclsSystmCodes: ['VE', 'VE07', 'VE070600'],
    }),
    ['미술·갤러리'],
  );
});

test('keeps one deterministic positive fixture for every supported culture', () => {
  const fixtures = [
    ['독립서점·책방', { title: '바다 독립서점' }],
    ['문학', { title: '지역 문학관', lclsSystmCodes: ['VE'] }],
    ['음악', { title: '오후의 시간', lclsSystmCodes: ['VE', 'VE06', 'VE060100'] }],
    ['전통주·양조장', { title: '마을 양조장', lclsSystmCodes: ['FD'] }],
    ['로컬 미식', { title: '중앙 전통시장', lclsSystmCodes: ['FD'] }],
    ['공예·공방', { title: '흙손', lclsSystmCodes: ['EX', 'EX02'] }],
    ['근대 문화유산', { title: '옛 건물', lclsSystmCodes: ['HS', 'HS01', 'HS011100'] }],
    ['미술·갤러리', { title: '오션뷰', lclsSystmCodes: ['VE', 'VE07', 'VE070600'] }],
    ['영화·애니메이션', { title: '시네마', lclsSystmCodes: ['VE', 'VE06', 'VE060200'] }],
    ['커피·카페', { title: '온기', lclsSystmCodes: ['FD', 'FD05'] }],
  ];

  assert.equal(fixtures.length, CULTURE_CATEGORIES.length);
  for (const [culture, item] of fixtures) {
    assert.ok(classifyTourPlace(item).includes(culture), culture);
  }
});

test('relaxed mode only reopens known-but-wrong-bucket top-level codes', () => {
  // FD(음식) top-level은 우리가 아는 그룹이지만 그 후보 목록에
  // 독립서점·책방은 없다 — relaxed에서만 다시 열어준다.
  assert.deepEqual(
    classifyTourPlace(
      { title: '책방 카페', lclsSystmCodes: ['FD', 'FD05'] },
      { relaxed: true },
    ),
    ['독립서점·책방', '커피·카페'],
  );
  assert.deepEqual(
    classifyTourPlace({ title: '책방 카페', lclsSystmCodes: ['FD', 'FD05'] }),
    ['커피·카페'],
  );
});

test('relaxed mode never reopens a top-level code outside every known group', () => {
  // 'NA'처럼 우리가 아예 추적하지 않는 top-level 코드는 문화와 무관함이
  // 이미 공식분류로 확인된 것이므로 relaxed에서도 절대 통과시키지 않는다.
  assert.deepEqual(
    classifyTourPlace({ title: '음악분수', lclsSystm1: 'NA' }, { relaxed: true }),
    [],
  );
});

test('relaxed mode still excludes franchise branch names for 독립서점·책방', () => {
  for (const title of ['이마트 수서점', '올리브영 연신내범서점', '교보문고 이화여대 교내서점']) {
    assert.deepEqual(
      classifyTourPlace({ title }, { relaxed: true }).includes('독립서점·책방'),
      false,
      title,
    );
  }
});

// 2026-12-26 전국 '서점'·'책방' 키워드 검색과 VE120100 지역 조회 결과에서 가져온 실제 사례.
test('treats the official bookstore code VE120100 as 독립서점·책방 even without a keyword in the title', () => {
  for (const title of ['유어마인드', '별책부록', '스토리지북앤필름', '다시서점', '봄날의 책방']) {
    assert.ok(
      classifyTourPlace({ title, lclsSystmCodes: ['VE', 'VE12', 'VE120100'] }).includes('독립서점·책방'),
      title,
    );
  }
});

test('accepts bookstore titles in culture facilities outside the bookstore code', () => {
  assert.ok(classifyTourPlace({ title: '청계천 헌책방거리', lclsSystmCodes: ['VE', 'VE04', 'VE040100'] })
    .includes('독립서점·책방'));
  assert.ok(classifyTourPlace({ title: '고정순책방', lclsSystmCodes: ['VE', 'VE01', 'VE010100'] })
    .includes('독립서점·책방'));
});

test('excludes chain bookstores even when TourAPI files them under the bookstore code', () => {
  for (const title of ['교보문고', '영풍문고 종로점', '알라딘 중고서점 강남점']) {
    assert.equal(
      classifyTourPlace({ title, lclsSystmCodes: ['VE', 'VE12', 'VE120100'] }).includes('독립서점·책방'),
      false,
      title,
    );
  }
});

test('does not read branch names ending in 서+점 as bookstores in shopping, lodging or food', () => {
  const cases = [
    ['금강제화 랜드로바 대구성서점', ['SH', 'SH04', 'SH040300']],
    ['LG전자 베스트샵 내서점', ['SH', 'SH04', 'SH040300']],
    ['호텔크라페 대구성서점', ['AC', 'AC01', 'AC010100']],
    ['보배쭈꾸미 구서점', ['FD', 'FD01', 'FD010100']],
  ];
  for (const [title, lclsSystmCodes] of cases) {
    for (const relaxed of [false, true]) {
      assert.equal(
        classifyTourPlace({ title, lclsSystmCodes }, { relaxed }).includes('독립서점·책방'),
        false,
        `${title} relaxed=${relaxed}`,
      );
    }
  }
  // 지점명과 헷갈리지 않는 표현은 같은 분류에서도 그대로 인정한다.
  assert.ok(classifyTourPlace({ title: '책방 소리소문', lclsSystmCodes: ['SH', 'SH05', 'SH050200'] })
    .includes('독립서점·책방'));
  assert.ok(classifyTourPlace({ title: '군산 작은 책방', lclsSystmCodes: ['AC', 'AC06', 'AC060200'] })
    .includes('독립서점·책방'));
});
