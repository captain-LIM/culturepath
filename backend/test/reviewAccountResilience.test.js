'use strict';

// 공모전 심사처럼 여러 사람이 하나의 테스트 계정을 동시에 쓸 때 깨지던 동작의 회귀 테스트.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const pool = require('../src/config/db');
const { createRateLimit } = require('../src/middleware/rateLimit');
const authRoutes = require('../src/routes/auth');
const { AiSessionError, createAiSessionStore } = require('../src/services/aiSessionStore');
const { createAiChatService } = require('../src/services/aiChatService');
const {
  AccountProtectedError,
  deleteAccount,
  protectedAccountEmails,
} = require('../src/services/accountDeletionService');
const { deleteMyAccount } = require('../src/controllers/usersController');
const { createAccountDeletionController } = require('../src/controllers/accountDeletionController');

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, {
    statusCode: 200,
    headers: {},
    body: null,
    sent: false,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send() { this.sent = true; return this; },
  });
  return res;
}

function routeHandler(router, method, path, index = 0) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
  return layer.route.stack[index].handle;
}

// ─── 로그인 요청 제한 ─────────────────────────────────────────────────────────

test('skipSuccessfulRequests counts only failed attempts', () => {
  const limiter = createRateLimit({ max: 2, windowMs: 60000, skipSuccessfulRequests: true, keyGenerator: () => 'ip' });
  let passed = 0;
  for (let i = 0; i < 5; i += 1) {
    const res = fakeRes();
    limiter({}, res, () => { passed += 1; });
    res.statusCode = 200;
    res.emit('finish');
  }
  assert.equal(passed, 5, '성공한 로그인은 횟수에 들어가지 않는다');

  for (let i = 0; i < 2; i += 1) {
    const res = fakeRes();
    limiter({}, res, () => {});
    res.statusCode = 401;
    res.emit('finish');
  }
  const blocked = fakeRes();
  limiter({}, blocked, () => { passed += 1; });
  assert.equal(blocked.statusCode, 429, '실패한 시도는 계속 제한한다');
});

test('login limiter separates users behind the Railway proxy by X-Real-IP and ignores successes', t => {
  const previous = process.env.RAILWAY_ENVIRONMENT_ID;
  process.env.RAILWAY_ENVIRONMENT_ID = 'test-env';
  t.after(() => {
    if (previous === undefined) delete process.env.RAILWAY_ENVIRONMENT_ID;
    else process.env.RAILWAY_ENVIRONMENT_ID = previous;
  });
  const loginLimiter = routeHandler(authRoutes, 'post', '/login');
  const proxySocket = { remoteAddress: '100.64.0.2' }; // 모든 요청이 같은 프록시 주소로 들어온다
  const request = ip => ({ ip: '100.64.0.2', socket: proxySocket, get: name => (name === 'X-Real-IP' ? ip : undefined) });

  // 심사위원 10명이 각자 IP에서 로그인에 성공해도 막히지 않는다.
  for (let i = 1; i <= 10; i += 1) {
    const res = fakeRes();
    let passed = false;
    loginLimiter(request(`203.0.113.${i}`), res, () => { passed = true; });
    assert.equal(passed, true, `심사위원 ${i}의 로그인이 차단되면 안 된다`);
    res.statusCode = 200;
    res.emit('finish');
  }

  // 한 IP의 반복 실패는 그 IP만 막힌다.
  const attackerIp = '198.51.100.7';
  let blockedRes = null;
  for (let i = 0; i < 20 && !blockedRes; i += 1) {
    const res = fakeRes();
    loginLimiter(request(attackerIp), res, () => {});
    if (res.statusCode === 429) blockedRes = res;
    else { res.statusCode = 401; res.emit('finish'); }
  }
  assert.ok(blockedRes, '같은 IP의 반복 실패는 제한된다');
  const other = fakeRes();
  let otherPassed = false;
  loginLimiter(request('203.0.113.200'), other, () => { otherPassed = true; });
  assert.equal(otherPassed, true, '다른 IP의 사용자는 영향을 받지 않는다');
});

// ─── AI 세션 ─────────────────────────────────────────────────────────────────

test('session store recreates a missing session with the same id but still rejects another user', () => {
  const store = createAiSessionStore();
  const original = store.create({ userId: 1, entryContext: { type: 'general' } });
  store.removeAllForUser(1); // 같은 계정의 다른 기기에서 로그아웃

  const recreated = store.getOrCreate({ sessionId: original.id, userId: 1, entryContext: { type: 'general' } });
  assert.equal(recreated.id, original.id, '배포된 앱은 sessionId가 바뀌면 거부하므로 ID를 유지해야 한다');

  assert.throws(
    () => store.getOrCreate({ sessionId: original.id, userId: 2, entryContext: { type: 'general' } }),
    error => error instanceof AiSessionError && error.status === 403,
  );
});

test('session store recreates a session that expired after inactivity', () => {
  let now = 0;
  const store = createAiSessionStore({ clock: () => now, ttlMs: 1000 });
  const original = store.create({ userId: 1 });
  now = 5000;
  const recreated = store.getOrCreate({ sessionId: original.id, userId: 1 });
  assert.equal(recreated.id, original.id);
});

test('chat keeps working for one judge after another judge on the shared account logs out', async () => {
  const sessionStore = createAiSessionStore();
  const service = createAiChatService({ sessionStore, logger: { warn() {}, info() {} } });
  const env = { USE_MOCK_AI: 'true' };
  const first = await service.chat({
    userId: 1,
    env,
    messages: [{ role: 'user', content: '바다 보고 싶은데 어디가 좋을까' }],
  });

  sessionStore.removeAllForUser(1);

  const next = await service.chat({
    userId: 1,
    env,
    sessionId: first.sessionId,
    entryContext: { type: 'general', courseId: null },
    messages: [
      { role: 'user', content: '바다 보고 싶은데 어디가 좋을까' },
      { role: 'assistant', content: first.content },
      { role: 'user', content: '부모님이랑 가' },
    ],
  });
  assert.equal(next.sessionId, first.sessionId);
  assert.equal(typeof next.content, 'string');
});

// ─── 심사용 계정 삭제 보호 ───────────────────────────────────────────────────

function connectionStub(handler) {
  const state = { committed: 0, rolledBack: 0, released: 0, queries: [] };
  return {
    state,
    connection: {
      async beginTransaction() {},
      async query(sql, params) { state.queries.push(sql); return handler(sql, params); },
      async commit() { state.committed += 1; },
      async rollback() { state.rolledBack += 1; },
      release() { state.released += 1; },
    },
  };
}

function protectedAccountHandler(sql) {
  if (sql.startsWith('SELECT id FROM users')) return [[{ id: 7 }]];
  if (sql.startsWith('SELECT email FROM users')) return [[{ email: 'OpenAPI@Example.com' }]];
  throw new Error(`삭제 쿼리가 실행되면 안 된다: ${sql}`);
}

test('protectedAccountEmails parses a case-insensitive comma separated list', () => {
  assert.deepEqual(
    [...protectedAccountEmails({ PROTECTED_ACCOUNT_EMAILS: ' openapi@example.com , Demo@Example.com ,' })],
    ['openapi@example.com', 'demo@example.com'],
  );
  assert.equal(protectedAccountEmails({}).size, 0);
});

test('deleteAccount refuses a protected account and rolls back without deleting anything', async () => {
  const { connection, state } = connectionStub(protectedAccountHandler);
  const removed = [];
  await assert.rejects(
    deleteAccount(7, {
      pool: { getConnection: async () => connection },
      sessionStore: { removeAllForUser: id => removed.push(id) },
      protectedEmails: new Set(['openapi@example.com']),
    }),
    AccountProtectedError,
  );
  assert.equal(state.committed, 0);
  assert.equal(state.rolledBack, 1);
  assert.equal(state.released, 1);
  assert.deepEqual(removed, [], 'AI 세션도 지우지 않는다');
  assert.equal(state.queries.some(sql => /^\s*(DELETE|UPDATE)\b/.test(sql)), false);
});

test('deleteAccount skips the protection lookup when no account is protected', async () => {
  const { connection, state } = connectionStub(sql => {
    if (sql.startsWith('SELECT id FROM users')) return [[{ id: 7 }]];
    if (sql.startsWith('UPDATE courses')) return [{ affectedRows: 0 }];
    if (sql.startsWith('DELETE FROM ai_content_reports')) return [{ affectedRows: 0 }];
    if (sql.startsWith('DELETE FROM users')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected query: ${sql}`);
  });
  const result = await deleteAccount(7, {
    pool: { getConnection: async () => connection },
    sessionStore: { removeAllForUser() {} },
    protectedEmails: new Set(),
  });
  assert.deepEqual(result, { deleted: true });
  assert.equal(state.queries.some(sql => sql.startsWith('SELECT email')), false);
});

test('DELETE /users/me answers 403 for the protected review account', async t => {
  const previous = process.env.PROTECTED_ACCOUNT_EMAILS;
  process.env.PROTECTED_ACCOUNT_EMAILS = 'openapi@example.com';
  t.after(() => {
    if (previous === undefined) delete process.env.PROTECTED_ACCOUNT_EMAILS;
    else process.env.PROTECTED_ACCOUNT_EMAILS = previous;
  });
  const { connection } = connectionStub(protectedAccountHandler);
  t.mock.method(pool, 'getConnection', async () => connection);
  const res = fakeRes();

  await deleteMyAccount({ user: { id: 7 }, body: { confirmation: 'DELETE' } }, res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.sent, false);
});

test('web form confirmation answers 403 instead of 503 for a protected account', async () => {
  const controller = createAccountDeletionController({
    config: { enabled: true },
    confirmDeletion: async () => { throw new AccountProtectedError(); },
    logger: { error() {} },
  });
  const res = fakeRes();
  await controller.confirm({ body: { token: 'x'.repeat(43) } }, res);
  assert.equal(res.statusCode, 403);
});
