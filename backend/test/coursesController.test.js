'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../src/config/db');
const {
  completeCourse,
  getCourse,
  getMyLikedCourses,
  getRanking,
  toggleLike,
  updateCourse,
} = require('../src/controllers/coursesController');

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

async function withQueryStub(stub, callback) {
  const original = pool.query;
  pool.query = stub;
  try {
    await callback();
  } finally {
    pool.query = original;
  }
}

function courseRow(overrides = {}) {
  return {
    id: 7,
    user_id: 12,
    nickname: 'creator',
    title: '공개 코스',
    description: '',
    is_public: 1,
    like_count: 0,
    fork_count: 0,
    revision: 1,
    ...overrides,
  };
}

test('allows guests to read a public course and filters private courses in SQL', async () => {
  const queries = [];
  await withQueryStub(async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('FROM courses c')) return [[courseRow()]];
    if (sql.includes('FROM course_tracks')) return [[]];
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const res = responseRecorder();
    await getCourse({ params: { id: '7' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.id, 7);
    assert.equal(res.body.isOwner, false);
    assert.equal(res.body.revision, 1);
  });

  assert.match(queries[0].sql, /c\.is_public = TRUE/);
  assert.deepEqual(queries[0].params, [7]);
});

test('keeps fork provenance after the original course FK is set to null', async () => {
  await withQueryStub(async (sql) => {
    if (sql.includes('FROM courses c')) {
      return [[courseRow({
        forked_from_course_id: null,
        forked_from_title: 'Deleted original',
        forked_from_author_id: null,
        forked_from_author_deleted: 1,
      })]];
    }
    if (sql.includes('FROM course_tracks')) return [[]];
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const res = responseRecorder();
    await getCourse({ params: { id: '7' } }, res);
    assert.deepEqual(res.body.forkedFrom, {
      courseId: 0,
      title: 'Deleted original',
      authorId: 'deleted-user',
      authorDeleted: true,
    });
    assert.equal(typeof res.body.forkedFrom.courseId, 'number');
    assert.equal(typeof res.body.forkedFrom.authorId, 'string');
  });
});

test('rejects a stale course revision before replacing any tracks', async () => {
  const originalGetConnection = pool.getConnection;
  let rolledBack = false;
  let committed = false;
  const queries = [];
  pool.getConnection = async () => ({
    async beginTransaction() {},
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('SELECT user_id, revision')) {
        return [[{ user_id: 12, revision: 4 }]];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    async rollback() { rolledBack = true; },
    async commit() { committed = true; },
    release() {},
  });
  try {
    const res = responseRecorder();
    await updateCourse({
      params: { id: '7' },
      user: { id: 12 },
      body: {
        expectedRevision: 3,
        tracks: [{ trackNumber: 1, places: [] }],
      },
    }, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.currentRevision, 4);
    assert.equal(rolledBack, true);
    assert.equal(committed, false);
    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /FOR UPDATE/);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('maps stored place coordinates into the course response', async () => {
  await withQueryStub(async (sql) => {
    if (sql.includes('FROM courses c')) return [[courseRow()]];
    if (sql.includes('FROM course_tracks')) {
      return [[{
        course_id: 7,
        track_number: 1,
        content_id: '100',
        place_title: '좌표 있는 장소',
        place_address: '주소',
        place_category: '문학',
        place_region: '강릉',
        place_latitude: '37.7519000',
        place_longitude: '128.8761000',
      }]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const res = responseRecorder();
    await getCourse({ params: { id: '7' } }, res);
    const place = res.body.tracks[0].places[0];
    assert.equal(place.latitude, 37.7519);
    assert.equal(place.longitude, 128.8761);
  });
});

test('leaves coordinates null when a stored place has none', async () => {
  await withQueryStub(async (sql) => {
    if (sql.includes('FROM courses c')) return [[courseRow()]];
    if (sql.includes('FROM course_tracks')) {
      return [[{
        course_id: 7,
        track_number: 1,
        content_id: '100',
        place_title: '좌표 없는 장소',
        place_address: '주소',
        place_category: '문학',
        place_region: '강릉',
        place_latitude: null,
        place_longitude: null,
      }]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const res = responseRecorder();
    await getCourse({ params: { id: '7' } }, res);
    const place = res.body.tracks[0].places[0];
    assert.equal(place.latitude, null);
    assert.equal(place.longitude, null);
  });
});

test('allows an authenticated owner to read a private course', async () => {
  await withQueryStub(async (sql, params) => {
    if (sql.includes('FROM courses c')) {
      assert.match(sql, /c\.user_id = \?/);
      assert.deepEqual(params, [7, 12]);
      return [[courseRow({ is_public: 0 })]];
    }
    if (sql.includes('FROM course_tracks')) return [[]];
    if (sql.includes('FROM course_likes')) return [[]];
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const res = responseRecorder();
    await getCourse({ params: { id: '7' }, user: { id: 12 } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.isOwner, true);
  });
});

test('rejects invalid course ids before querying the database', async () => {
  await withQueryStub(async () => {
    throw new Error('database must not be queried');
  }, async () => {
    const res = responseRecorder();
    await getCourse({ params: { id: 'not-a-number' } }, res);
    assert.equal(res.statusCode, 404);
  });
});

test('does not allow liking another user private course', async () => {
  await withQueryStub(async (sql, params) => {
    assert.match(sql, /is_public = TRUE OR user_id = \?/);
    assert.deepEqual(params, [7, 99]);
    return [[]];
  }, async () => {
    const res = responseRecorder();
    await toggleLike({ params: { id: '7' }, user: { id: 99 } }, res);
    assert.equal(res.statusCode, 404);
  });
});

test('does not allow completing another user private course', async () => {
  await withQueryStub(async (sql, params) => {
    assert.match(sql, /is_public = TRUE OR user_id = \?/);
    assert.deepEqual(params, [7, 99]);
    return [[]];
  }, async () => {
    const res = responseRecorder();
    await completeCourse({
      params: { id: '7' },
      user: { id: 99 },
      body: {},
    }, res);
    assert.equal(res.statusCode, 404);
  });
});

test('liked-course query filters private courses that are not owned by the caller', async () => {
  await withQueryStub(async (sql, params) => {
    assert.match(sql, /c\.is_public = TRUE OR c\.user_id = \?/);
    assert.deepEqual(params, [99, 99]);
    return [[]];
  }, async () => {
    const res = responseRecorder();
    await getMyLikedCourses({ user: { id: 99 } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, []);
  });
});

test('ranking marks courses the signed-in user already liked', async () => {
  await withQueryStub(async (sql, params) => {
    if (sql.includes('FROM courses c')) return [[courseRow({ id: 7 }), courseRow({ id: 8 })]];
    if (sql.includes('FROM course_tracks')) return [[]];
    if (sql.includes('FROM course_likes WHERE user_id')) {
      assert.equal(params[0], 12);
      return [[{ course_id: 8 }]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const res = responseRecorder();
    await getRanking({ user: { id: 12 } }, res);
    assert.deepEqual(res.body.map(course => [course.id, course.isLikedByMe]), [[7, false], [8, true]]);
  });
});

test('ranking works for guests without looking up likes', async () => {
  await withQueryStub(async sql => {
    if (sql.includes('FROM courses c')) return [[courseRow()]];
    if (sql.includes('FROM course_tracks')) return [[]];
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const res = responseRecorder();
    await getRanking({}, res);
    assert.equal(res.body[0].isLikedByMe, false);
  });
});
