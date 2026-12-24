'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');
const pool = require('../src/config/db');
const { login, googleAuth, migrateGuest } = require('../src/controllers/authController');

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function mockGooglePayload(t, payload) {
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
    getPayload: () => payload,
  }));
}

function mockQueries(t, handler) {
  const queries = [];
  t.mock.method(pool, 'query', async (sql, params) => {
    queries.push({ sql, params });
    return handler(sql, params);
  });
  return queries;
}

test('login rejects a Google-only account (no password hash) with 401 instead of 500', async t => {
  t.mock.method(console, 'error', () => {});
  mockQueries(t, () => [[{ id: 7, email: 'g@example.com', password_hash: null, nickname: 'g' }]]);
  const res = responseRecorder();

  await login({ body: { email: 'g@example.com', password: 'anything' } }, res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, '이메일 또는 비밀번호가 올바르지 않습니다.');
});

test('login still succeeds for a password account with the correct password', async t => {
  const passwordHash = await bcrypt.hash('secret1', 4);
  mockQueries(t, () => [[{ id: 3, email: 'p@example.com', password_hash: passwordHash, nickname: 'p' }]]);
  const res = responseRecorder();

  await login({ body: { email: 'p@example.com', password: 'secret1' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.userId, 3);
  assert.equal(typeof res.body.token, 'string');
});

test('google login finds an already linked account by google_id regardless of email', async t => {
  mockGooglePayload(t, { sub: 'g-1', email: 'new@example.com', email_verified: false });
  const queries = mockQueries(t, sql => {
    if (sql === 'SELECT * FROM users WHERE google_id = ?') {
      return [[{ id: 5, email: 'old@example.com', google_id: 'g-1', nickname: 'kim' }]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  const res = responseRecorder();

  await googleAuth({ body: { idToken: 'token' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.userId, 5);
  assert.equal(queries.length, 1);
});

test('google login refuses to link or create by an unverified email', async t => {
  for (const emailVerified of [false, undefined, 'true']) {
    await t.test(`email_verified=${String(emailVerified)}`, async st => {
      mockGooglePayload(st, { sub: 'g-2', email: 'victim@example.com', email_verified: emailVerified });
      const queries = mockQueries(st, sql => {
        if (sql === 'SELECT * FROM users WHERE google_id = ?') return [[]];
        throw new Error(`Unexpected query: ${sql}`);
      });
      const res = responseRecorder();

      await googleAuth({ body: { idToken: 'token' } }, res);

      assert.equal(res.statusCode, 401);
      assert.equal(queries.some(q => /UPDATE|INSERT|email = \?/.test(q.sql)), false);
    });
  }
});

test('google login links a verified email to an existing password account', async t => {
  mockGooglePayload(t, { sub: 'g-3', email: 'p@example.com', email_verified: true });
  const queries = mockQueries(t, sql => {
    if (sql === 'SELECT * FROM users WHERE google_id = ?') return [[]];
    if (sql === 'SELECT * FROM users WHERE email = ?') {
      return [[{ id: 9, email: 'p@example.com', google_id: null, nickname: 'park' }]];
    }
    if (sql.startsWith('UPDATE users SET google_id')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected query: ${sql}`);
  });
  const res = responseRecorder();

  await googleAuth({ body: { idToken: 'token' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.userId, 9);
  assert.deepEqual(queries.at(-1).params, ['g-3', 9]);
});

test('google login rejects an email already linked to a different Google account', async t => {
  mockGooglePayload(t, { sub: 'g-4', email: 'taken@example.com', email_verified: true });
  const queries = mockQueries(t, sql => {
    if (sql === 'SELECT * FROM users WHERE google_id = ?') return [[]];
    if (sql === 'SELECT * FROM users WHERE email = ?') {
      return [[{ id: 11, email: 'taken@example.com', google_id: 'g-other', nickname: 'lee' }]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  const res = responseRecorder();

  await googleAuth({ body: { idToken: 'token' } }, res);

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.token, undefined);
  assert.equal(queries.some(q => q.sql.startsWith('UPDATE')), false);
});

test('google login creates a new account for a verified, unused email', async t => {
  mockGooglePayload(t, {
    sub: 'g-5', email: 'fresh@example.com', email_verified: true, given_name: '민수',
  });
  const queries = mockQueries(t, sql => {
    if (sql.startsWith('SELECT')) return [[]];
    if (sql.startsWith('INSERT INTO users')) return [{ insertId: 21 }];
    throw new Error(`Unexpected query: ${sql}`);
  });
  const res = responseRecorder();

  await googleAuth({ body: { idToken: 'token' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.userId, 21);
  assert.equal(res.body.nickname, '민수');
  assert.deepEqual(queries.at(-1).params, ['fresh@example.com', '민수', 'g-5']);
});

test('google login rejects a token payload without a subject', async t => {
  mockGooglePayload(t, { email: 'x@example.com', email_verified: true });
  const queries = mockQueries(t, () => { throw new Error('should not query'); });
  const res = responseRecorder();

  await googleAuth({ body: { idToken: 'token' } }, res);

  assert.equal(res.statusCode, 401);
  assert.equal(queries.length, 0);
});

function migrationConnection(t) {
  const queries = [];
  let nextId = 100;
  const state = { committed: 0, rolledBack: 0, released: 0 };
  const connection = {
    async beginTransaction() {},
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.startsWith('INSERT INTO courses')) return [{ insertId: nextId++ }];
      return [{ affectedRows: 1 }];
    },
    async commit() { state.committed += 1; },
    async rollback() { state.rolledBack += 1; },
    release() { state.released += 1; },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  return { queries, state };
}

test('migrateGuest keeps place coordinates and image urls like a normal course save', async t => {
  const { queries, state } = migrationConnection(t);
  const res = responseRecorder();

  await migrateGuest({
    user: { id: 12 },
    body: {
      guestCourses: [{
        title: '게스트 통영 코스',
        description: '기기에 저장한 코스',
        tracks: [{
          trackNumber: 1,
          places: [{
            contentId: '2369504', title: '박경리 기념관', address: '통영시', category: '문학',
            region: '통영', latitude: 34.8, longitude: 128.4,
            imageUrl: 'https://tong.visitkorea.or.kr/a.jpg', thumbnailUrl: 'https://tong.visitkorea.or.kr/b.jpg',
          }],
        }],
      }],
    },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { migratedCount: 1, courseIds: [100] });
  assert.equal(state.committed, 1);
  const course = queries.find(q => q.sql.startsWith('INSERT INTO courses'));
  assert.deepEqual(course.params, [12, '게스트 통영 코스', '기기에 저장한 코스']);
  const track = queries.find(q => q.sql.includes('INSERT INTO course_tracks'));
  assert.ok(track.params.includes(34.8) && track.params.includes(128.4), '좌표를 저장한다');
  assert.ok(track.params.includes('https://tong.visitkorea.or.kr/a.jpg'), '사진 주소를 저장한다');
});

test('migrateGuest rejects oversized or malformed payloads without touching the database', async t => {
  const { queries } = migrationConnection(t);
  const tooMany = responseRecorder();
  await migrateGuest({
    user: { id: 12 },
    body: { guestCourses: Array.from({ length: 21 }, () => ({ title: 'x', tracks: [] })) },
  }, tooMany);
  assert.equal(tooMany.statusCode, 400);

  const badTrack = responseRecorder();
  await migrateGuest({
    user: { id: 12 },
    body: { guestCourses: [{ title: 'x', tracks: [{ trackNumber: 9, places: [] }] }] },
  }, badTrack);
  assert.equal(badTrack.statusCode, 400);
  assert.equal(queries.length, 0);

  const empty = responseRecorder();
  await migrateGuest({ user: { id: 12 }, body: { guestCourses: [] } }, empty);
  assert.deepEqual(empty.body, { migratedCount: 0, courseIds: [] });
});
