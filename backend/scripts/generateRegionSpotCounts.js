'use strict';

// 문화 10종 × 지역 10곳의 "문화에 맞는 장소 수"를 TourAPI로 세어
// src/config/regionSpotCounts.json에 기록한다.
//
// 앱의 문화별 지역 목록(GET /cultures/:id/regions)은 이 파일만 읽고 요청마다
// TourAPI를 부르지 않는다. 집계 로직은 지역 장소 목록(GET /regions/:code/spots)과
// 같은 collectAllCulturePlaces를 쓰므로 두 화면의 기준이 같다.
//
// 사용법 (TourAPI 일일 트래픽을 수백 건 쓰므로 한 달에 한 번 정도만 실행):
//   node scripts/generateRegionSpotCounts.js [--max-calls=900] [--dry-run] [--culture=이름 ...]
//
// --culture를 주면 그 문화만 다시 세고, 나머지 문화는 기존 파일의 값을 그대로 둔다.
//
// - 같은 요청은 한 번만 보낸다(메모이즈).
// - 모든 호출은 공공데이터 속도 제한기(기본 동시 3개, 초당 4회)를 거친다.
// - 호출 수가 상한을 넘으면 중단하고 파일을 쓰지 않는다.
// - 실패한 조합은 결과에서 빼서, 앱이 그 지역은 큐레이션 수치를 쓰게 한다.

require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const tourApiService = require('../src/services/tourApiService');
const { CULTURE_CATEGORIES } = require('../src/config/cultureCategoryMap');
const { REGION_TOUR_CODES } = require('../src/config/tourRegionCodes');
const {
  MIN_RELEVANT_REGION_SPOT_COUNT,
  countLiveCulturePlaces,
} = require('../src/controllers/regionsController');

const OUTPUT_PATH = path.join(__dirname, '..', 'src', 'config', 'regionSpotCounts.json');

function parseArgs(argv) {
  const options = { maxCalls: 900, dryRun: false, cultures: [] };
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true;
    if (arg.startsWith('--culture=')) options.cultures.push(arg.slice('--culture='.length));
    const match = /^--max-calls=(\d+)$/.exec(arg);
    if (match) options.maxCalls = Number(match[1]);
  }
  return options;
}

class CallBudgetExceeded extends Error {}

function createMemoizedPlacesService(upstream, maxCalls) {
  const memo = new Map();
  const stats = { calls: 0, reused: 0 };

  function memoized(operation, fetcher) {
    return params => {
      const key = `${operation}:${JSON.stringify(params)}`;
      if (memo.has(key)) {
        stats.reused += 1;
        return memo.get(key);
      }
      if (stats.calls >= maxCalls) {
        return Promise.reject(new CallBudgetExceeded(`TourAPI 호출 상한(${maxCalls}회)을 넘었습니다.`));
      }
      stats.calls += 1;
      const promise = fetcher(params).then(result => ({ ...result, cacheStatus: 'BYPASS' }));
      memo.set(key, promise);
      return promise;
    };
  }

  return {
    stats,
    service: {
      getAreaBasedPlaces: memoized('areaBasedList2', params => upstream.getAreaBasedPlaces(params)),
      searchPlacesByKeyword: memoized('searchKeyword2', params => upstream.searchPlacesByKeyword(params)),
    },
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { stats, service } = createMemoizedPlacesService(tourApiService, options.maxCalls);
  const logger = { warn() {}, error() {} };
  const unknown = options.cultures.filter(name => !CULTURE_CATEGORIES.includes(name));
  if (unknown.length > 0) {
    console.error(`알 수 없는 문화: ${unknown.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  const previous = options.cultures.length > 0 && fs.existsSync(OUTPUT_PATH)
    ? JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'))
    : null;
  const targetCultures = options.cultures.length > 0 ? options.cultures : CULTURE_CATEGORIES;
  const counts = { ...(previous?.counts || {}) };
  const failures = { ...(previous?.failures || {}) };
  for (const cultureName of targetCultures) delete failures[cultureName];
  const startedAt = Date.now();

  for (const cultureName of targetCultures) {
    counts[cultureName] = {};
    // 지역은 순서대로 처리해 동시 호출이 한꺼번에 몰리지 않게 한다.
    for (const [areaCode, tourCodes] of Object.entries(REGION_TOUR_CODES)) {
      try {
        counts[cultureName][areaCode] = await countLiveCulturePlaces(
          service,
          tourCodes,
          cultureName,
          logger,
        );
      } catch (error) {
        if (error instanceof CallBudgetExceeded) {
          console.error(`${error.message} 파일을 쓰지 않고 중단합니다.`);
          process.exitCode = 1;
          return;
        }
        failures[cultureName] = failures[cultureName] || {};
        failures[cultureName][areaCode] = error?.code || error?.name || 'Error';
      }
    }
    const qualified = Object.entries(counts[cultureName])
      .filter(([, count]) => count >= MIN_RELEVANT_REGION_SPOT_COUNT)
      .map(([areaCode, count]) => `${areaCode}:${count}`);
    console.log(`${cultureName} → ${qualified.join(', ') || '(기준 충족 지역 없음)'}`);
  }

  const snapshot = {
    generatedAt: new Date().toISOString(),
    minRelevantSpotCount: MIN_RELEVANT_REGION_SPOT_COUNT,
    source: 'TourAPI KorService2 via collectAllCulturePlaces',
    counts: Object.fromEntries(CULTURE_CATEGORIES.map(name => [name, counts[name] || {}])),
    ...(Object.keys(failures).length > 0 && { failures }),
  };

  console.log(
    `TourAPI 호출 ${stats.calls}회, 재사용 ${stats.reused}회, `
    + `${Math.round((Date.now() - startedAt) / 1000)}초`,
  );
  if (Object.keys(failures).length > 0) {
    console.log('실패한 조합(앱은 이 지역에 큐레이션 수치를 사용):', JSON.stringify(failures));
  }
  if (options.dryRun) {
    console.log('--dry-run: 파일을 쓰지 않았습니다.');
    return;
  }
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(`기록: ${path.relative(process.cwd(), OUTPUT_PATH)}`);
}

main().catch(error => {
  console.error('집계 실패:', error?.code || error?.name || error);
  process.exitCode = 1;
});
