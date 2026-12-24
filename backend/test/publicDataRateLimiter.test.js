'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createRateLimiter } = require('../src/services/publicDataRateLimiter');
const { createPublicDataClient } = require('../src/services/publicDataClient');
const { getExternalApiConfig } = require('../src/config/externalApis');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('never runs more tasks at once than maxConcurrent', async () => {
  const limiter = createRateLimiter({ maxConcurrent: 3, minIntervalMs: 0 });
  let active = 0;
  let peak = 0;
  const tasks = Array.from({ length: 20 }, () => limiter.schedule(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await sleep(5);
    active -= 1;
  }));
  await Promise.all(tasks);
  assert.equal(peak, 3);
});

test('spaces task starts by at least minIntervalMs', async () => {
  const limiter = createRateLimiter({ maxConcurrent: 10, minIntervalMs: 30 });
  const starts = [];
  await Promise.all(Array.from({ length: 5 }, () => limiter.schedule(async () => {
    starts.push(Date.now());
  })));
  for (let i = 1; i < starts.length; i += 1) {
    assert.ok(starts[i] - starts[i - 1] >= 25, `간격 ${starts[i] - starts[i - 1]}ms`);
  }
});

test('rejects queued work that waited longer than maxQueueWaitMs', async () => {
  const limiter = createRateLimiter({ maxConcurrent: 1, minIntervalMs: 0, maxQueueWaitMs: 20 });
  const slow = limiter.schedule(() => sleep(60));
  const queued = limiter.schedule(async () => 'never', { service: 'tour', operation: 'areaBasedList2' });
  await assert.rejects(queued, error => error.code === 'RATE_LIMITED' && error.service === 'tour');
  await slow;
});

test('propagates task results and errors without blocking the queue', async () => {
  const limiter = createRateLimiter({ maxConcurrent: 1, minIntervalMs: 0 });
  await assert.rejects(limiter.schedule(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await limiter.schedule(async () => 42), 42);
  await sleep(0); // 실행 슬롯은 결과 전달 직후 finally에서 반환된다.
  assert.deepEqual(limiter.stats(), { active: 0, queued: 0 });
});

test('public data client sends requests through the limiter and does not retry RATE_LIMITED', async () => {
  let scheduled = 0;
  const rateLimiter = {
    schedule: async () => {
      scheduled += 1;
      const { ExternalApiError } = require('../src/utils/externalApiError');
      throw new ExternalApiError('대기 초과', { code: 'RATE_LIMITED', retryable: true });
    },
  };
  const client = createPublicDataClient({
    serviceName: 'tour',
    baseUrl: 'https://apis.data.go.kr/B551011/KorService2',
    apiKey: 'test-key',
    maxRetries: 1,
    retryDelayMs: 0,
    fetchImpl: async () => { throw new Error('fetch must not run'); },
    logger: { warn() {} },
    rateLimiter,
  });
  await assert.rejects(client.get('areaBasedList2'), error => error.code === 'RATE_LIMITED');
  assert.equal(scheduled, 1, '대기 초과 요청은 다시 줄을 세우지 않는다');
});

test('default pacing stays under the NCP gateway limit of 5 requests per second', () => {
  const { rateLimit } = getExternalApiConfig({});
  assert.equal(rateLimit.maxConcurrent, 3);
  assert.ok(1000 / rateLimit.minIntervalMs <= 4, '초당 4회 이하');
  const custom = getExternalApiConfig({
    PUBLIC_DATA_MAX_CONCURRENCY: '2',
    PUBLIC_DATA_MIN_INTERVAL_MS: '500',
    PUBLIC_DATA_MAX_QUEUE_WAIT_MS: '3000',
  }).rateLimit;
  assert.deepEqual(custom, { maxConcurrent: 2, minIntervalMs: 500, maxQueueWaitMs: 3000 });
});
