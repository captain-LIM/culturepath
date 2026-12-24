'use strict';

const { getExternalApiConfig } = require('../config/externalApis');
const { ExternalApiError, publicDataErrorContext } = require('../utils/externalApiError');
const { resolvePublicDataTransport } = require('../config/publicDataTransport');
const { getSharedRateLimiter } = require('./publicDataRateLimiter');
const {
  normalizePublicDataResponse,
} = require('../utils/normalizePublicDataResponse');

const OPERATION_PATTERN = /^[A-Za-z0-9]+$/;
const RETRYABLE_STATUS_CODES = new Set([408, 425, 429]);

function normalizeServiceKey(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) {
    return '';
  }

  if (!/%[0-9A-Fa-f]{2}/.test(key)) {
    return key;
  }

  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}

function isRetryableStatus(status) {
  return RETRYABLE_STATUS_CODES.has(status) || status >= 500;
}

function wait(milliseconds) {
  if (milliseconds <= 0) {
    return Promise.resolve();
  }
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function createPublicDataClient(options) {
  const {
    serviceName,
    baseUrl,
    apiKey,
    mobileOs = 'ETC',
    mobileApp = 'CulturePath',
    timeoutMs = 8000,
    maxRetries = 1,
    retryDelayMs = 200,
    fetchImpl = globalThis.fetch,
    logger = console,
    gateway,
    rateLimiter = null,
  } = options || {};

  const normalizedKey = normalizeServiceKey(apiKey);
  const transport = resolvePublicDataTransport(serviceName, baseUrl, gateway);
  const retryLimit = Math.min(
    1,
    Math.max(0, Number.isInteger(Number(maxRetries)) ? Number(maxRetries) : 1),
  );

  if (!serviceName || !baseUrl || !normalizedKey) {
    throw new ExternalApiError('공공데이터 API 설정이 누락되었습니다.', {
      code: 'CONFIG_ERROR',
      service: serviceName,
    });
  }

  if (typeof fetchImpl !== 'function') {
    throw new ExternalApiError('사용 가능한 fetch 구현이 없습니다.', {
      code: 'CONFIG_ERROR',
      service: serviceName,
    });
  }

  let normalizedBaseUrl;
  try {
    const target = transport.name === 'ncp-gateway' ? transport.baseUrl : baseUrl;
    normalizedBaseUrl = new URL(target.endsWith('/') ? target : `${target}/`);
  } catch {
    throw new ExternalApiError('공공데이터 API Base URL이 올바르지 않습니다.', {
      code: 'CONFIG_ERROR',
      service: serviceName,
    });
  }

  function buildUrl(operation, params, pageNo, numOfRows) {
    if (!OPERATION_PATTERN.test(operation) ||
        (transport.name === 'ncp-gateway' && !transport.operations.includes(operation))) {
      throw new ExternalApiError('공공데이터 API 작업명이 올바르지 않습니다.', {
        code: 'VALIDATION_ERROR',
        service: serviceName,
        operation,
      });
    }

    if (
      !Number.isInteger(Number(pageNo)) ||
      Number(pageNo) < 1 ||
      !Number.isInteger(Number(numOfRows)) ||
      Number(numOfRows) < 1
    ) {
      throw new ExternalApiError('페이지 번호와 페이지 크기는 양의 정수여야 합니다.', {
        code: 'VALIDATION_ERROR',
        service: serviceName,
        operation,
      });
    }

    const url = new URL(operation, normalizedBaseUrl);
    for (const [name, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(name, String(value));
      }
    }

    url.searchParams.set('serviceKey', normalizedKey);
    url.searchParams.set('MobileOS', mobileOs);
    url.searchParams.set('MobileApp', mobileApp);
    url.searchParams.set('_type', 'json');
    url.searchParams.set('pageNo', String(pageNo));
    url.searchParams.set('numOfRows', String(numOfRows));
    return url;
  }

  async function execute(operation, url) {
    const started = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...(transport.name === 'ncp-gateway'
          ? { 'x-ncp-apigw-api-key': transport.apiKey } : {}) },
        redirect: 'error',
        signal: controller.signal,
      });

      if (!response.ok) {
        let gatewayErrorCode = null;
        if (transport.name === 'ncp-gateway') {
          // Do not retain provider bodies or their messages in exceptions.
          try {
            const code = String(JSON.parse(await response.text())?.error?.errorCode ?? '');
            if (['100', '200', '210', '230', '300', '400', '410', '420', '430', '440',
              '500', '510', '520', '530', '900'].includes(code)) gatewayErrorCode = code;
          } catch {
            if (controller.signal.aborted) throw new Error('Response timeout');
          }
        }
        throw new ExternalApiError(
          `공공데이터 HTTP 오류(${response.status})가 발생했습니다.`,
          {
            code: 'HTTP_ERROR',
            service: serviceName,
            operation,
            status: response.status,
            retryable: isRetryableStatus(response.status) &&
              !['100', '200', '210', '230', '300', '400', '430', '440'].includes(gatewayErrorCode),
            gatewayErrorCode,
            errorLayer: gatewayErrorCode ? 'gateway' : 'unknown',
          },
        );
      }

      const responseText = (await response.text()).replace(/^\uFEFF/, '');
      let payload;
      try {
        payload = JSON.parse(responseText);
      } catch {
        throw new ExternalApiError('공공데이터 JSON 응답을 해석하지 못했습니다.', {
          code: 'INVALID_RESPONSE',
          service: serviceName,
          operation,
        });
      }

      return normalizePublicDataResponse(payload, {
        service: serviceName,
        operation,
      });
    } catch (error) {
      if (error instanceof ExternalApiError) {
        error.transport = transport.name;
        error.elapsedMs = Date.now() - started;
        error.errorLayer ||= error.code === 'BUSINESS_ERROR' ? 'upstream' : 'unknown';
        throw error;
      }

      const timedOut = controller.signal.aborted || error?.name === 'AbortError';
      throw new ExternalApiError(
        timedOut
          ? '공공데이터 요청 시간이 초과되었습니다.'
          : '공공데이터 네트워크 요청에 실패했습니다.',
        {
          code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
          service: serviceName,
          operation,
          retryable: true,
          transport: transport.name,
          errorLayer: 'client',
          elapsedMs: Date.now() - started,
        },
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async function get(operation, requestOptions = {}) {
    const {
      params = {},
      pageNo = 1,
      numOfRows = 10,
    } = requestOptions;
    const url = buildUrl(operation, params, pageNo, numOfRows);

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await (rateLimiter
          ? rateLimiter.schedule(() => execute(operation, url), {
              service: serviceName,
              operation,
            })
          : execute(operation, url));
      } catch (error) {
        if (!(error instanceof ExternalApiError)) {
          throw error;
        }

        // 대기열에서 이미 오래 기다린 요청은 다시 줄을 세워도 더 늦어질 뿐이다.
        if (!error.retryable || attempt >= retryLimit || error.code === 'RATE_LIMITED') {
          throw error;
        }

        logger?.warn?.('공공데이터 요청을 재시도합니다.', {
          ...publicDataErrorContext(error),
          service: serviceName,
          operation,
          attempt: attempt + 1,
          reason: error.code,
        });
        await wait(retryDelayMs);
      }
    }
  }

  return Object.freeze({ get });
}

function createConfiguredPublicDataClient(serviceKey, options = {}) {
  const config = options.config || getExternalApiConfig();
  const service = config.services?.[serviceKey];

  if (!service) {
    throw new ExternalApiError(`알 수 없는 공공데이터 서비스 설정: ${serviceKey}`, {
      code: 'CONFIG_ERROR',
      service: serviceKey,
    });
  }

  const gatewayServices = config.gateway?.enabled ? config.gateway.services || [] : [];
  // NCP Gateway를 거치는 서비스들은 하나의 Gateway 초당 제한을 공유하므로 같은
  // 대기열을 쓰고, 공공데이터포털로 직접 가는 서비스는 서비스별로 나눈다.
  const limiterKey = gatewayServices.includes(service.name)
    ? 'ncp-gateway'
    : `direct:${service.name}`;
  const rateLimiter = options.rateLimiter === undefined
    ? getSharedRateLimiter(limiterKey, config.rateLimit)
    : options.rateLimiter;

  return createPublicDataClient({
    serviceName: service.name,
    baseUrl: service.baseUrl,
    apiKey: service.apiKey || config.apiKey,
    gateway: config.gateway,
    rateLimiter,
    mobileOs: config.mobileOs,
    mobileApp: config.mobileApp,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    retryDelayMs: config.retryDelayMs,
    fetchImpl: options.fetchImpl || globalThis.fetch,
    logger: options.logger || console,
  });
}

module.exports = {
  createConfiguredPublicDataClient,
  createPublicDataClient,
  normalizeServiceKey,
};
