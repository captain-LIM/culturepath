'use strict';

const { ExternalApiError } = require('../utils/externalApiError');

// 공공데이터(TourAPI 등) 호출을 한 줄로 세워 동시 실행 수와 호출 간격을 제한한다.
// NCP API Gateway는 초당 5회를 넘으면 429를 돌려주는데, 지역·문화 후보 수집처럼
// 한 요청이 수십 개의 하위 호출을 동시에 내보내면 그 제한에 바로 걸린다.
// 같은 프로세스 안의 모든 호출이 이 대기열을 거치므로 어떤 경로에서 몰려도
// 상한을 넘지 않는다. 여러 인스턴스 사이의 전역 제한은 제공하지 않는다.

function createRateLimiter(options = {}) {
  const maxConcurrent = Math.max(1, Number(options.maxConcurrent) || 1);
  const minIntervalMs = Math.max(0, Number(options.minIntervalMs) || 0);
  const maxQueueWaitMs = Math.max(0, Number(options.maxQueueWaitMs) || 0);
  const now = options.now || Date.now;
  const queue = [];
  let active = 0;
  let lastStartedAt = -Infinity;
  let timer = null;

  function rejectExpired(item) {
    item.reject(new ExternalApiError('공공데이터 요청 대기 시간이 초과되었습니다.', {
      code: 'RATE_LIMITED',
      service: item.service,
      operation: item.operation,
      retryable: true,
      errorLayer: 'client',
    }));
  }

  function pump() {
    timer = null;
    while (active < maxConcurrent && queue.length > 0) {
      const current = now();
      const head = queue[0];
      if (maxQueueWaitMs > 0 && current - head.enqueuedAt > maxQueueWaitMs) {
        queue.shift();
        rejectExpired(head);
        continue;
      }
      const delay = lastStartedAt + minIntervalMs - current;
      if (delay > 0) {
        timer = setTimeout(pump, delay);
        return;
      }
      queue.shift();
      active += 1;
      lastStartedAt = current;
      Promise.resolve()
        .then(head.task)
        .then(head.resolve, head.reject)
        .finally(() => {
          active -= 1;
          if (!timer) pump();
        });
    }
  }

  function schedule(task, context = {}) {
    return new Promise((resolve, reject) => {
      queue.push({
        task,
        resolve,
        reject,
        enqueuedAt: now(),
        service: context.service,
        operation: context.operation,
      });
      if (!timer) pump();
    });
  }

  return Object.freeze({
    schedule,
    stats: () => ({ active, queued: queue.length }),
  });
}

// 같은 외부 대상(NCP Gateway 또는 서비스별 직접 호출)을 쓰는 클라이언트는
// 하나의 대기열을 공유해야 의미가 있다. 서비스 모듈마다 클라이언트를 따로
// 만들기 때문에 키별로 한 번만 생성해 재사용한다.
const sharedLimiters = new Map();

function getSharedRateLimiter(key, options) {
  if (!sharedLimiters.has(key)) {
    sharedLimiters.set(key, createRateLimiter(options));
  }
  return sharedLimiters.get(key);
}

module.exports = { createRateLimiter, getSharedRateLimiter };
