const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const pool = require('../config/db');
const { saveTracks } = require('./coursesController');

const GOOGLE_CLIENT_IDS = [
  '793585667481-iu2hei6lm8j0askoilc37bl7qos01oms.apps.googleusercontent.com', // Android
  '793585667481-59trfjaarlkffp2g3u2nacmac3127uh9.apps.googleusercontent.com', // Web
];
const googleClient = new OAuth2Client();

function generateToken(userId) {
  return jwt.sign({ id: userId }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN,
  });
}

// POST /auth/register
async function register(req, res) {
  const { email, password, nickname } = req.body;

  try {
    const [rows] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
    if (rows.length > 0) {
      return res.status(409).json({ message: '이미 사용 중인 이메일입니다.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      'INSERT INTO users (email, password_hash, nickname) VALUES (?, ?, ?)',
      [email, passwordHash, nickname]
    );

    const token = generateToken(result.insertId);
    return res.status(201).json({ token, userId: result.insertId, nickname });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: '서버 오류' });
  }
}

// POST /auth/login
async function login(req, res) {
  const { email, password } = req.body;

  try {
    const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
    if (rows.length === 0) {
      return res.status(401).json({ message: '이메일 또는 비밀번호가 올바르지 않습니다.' });
    }

    const user = rows[0];
    // 구글 로그인으로만 가입한 계정은 password_hash가 NULL이다. bcrypt.compare에
    // NULL을 넘기면 예외가 나서 500이 되므로, 일반 로그인 실패와 같은 401로 응답한다.
    // 가입 방식을 따로 알려주지 않아 이메일별 계정 유형이 노출되지 않게 한다.
    if (!user.password_hash) {
      return res.status(401).json({ message: '이메일 또는 비밀번호가 올바르지 않습니다.' });
    }
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ message: '이메일 또는 비밀번호가 올바르지 않습니다.' });
    }

    const token = generateToken(user.id);
    return res.json({ token, userId: user.id, nickname: user.nickname });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: '서버 오류' });
  }
}

// POST /auth/migrate-guest
// 게스트가 기기에 저장한 코스를 로그인한 계정으로 옮긴다. 앱은 로그인·가입 직후 한 번
// 호출하고 성공하면 기기의 게스트 코스를 지운다. 일반 코스 저장과 같은 saveTracks를
// 써서 좌표·사진 주소까지 보존하고, 한 번에 옮길 수 있는 양을 제한한다.
const MAX_GUEST_COURSES = 20;
const MAX_GUEST_TRACKS = 3;
const MAX_GUEST_PLACES_PER_TRACK = 20;

function normalizeGuestCourse(course) {
  if (!course || typeof course !== 'object' || Array.isArray(course)) return null;
  const title = String(course.title || '').trim().slice(0, 255) || '게스트 코스';
  const description = String(course.description || '').slice(0, 2000);
  const tracks = Array.isArray(course.tracks) ? course.tracks : [];
  if (tracks.length > MAX_GUEST_TRACKS) return null;
  const normalizedTracks = [];
  for (const track of tracks) {
    const trackNumber = Number(track?.trackNumber || 1);
    const places = Array.isArray(track?.places) ? track.places : [];
    if (!Number.isInteger(trackNumber) || trackNumber < 1 || trackNumber > MAX_GUEST_TRACKS ||
        places.length > MAX_GUEST_PLACES_PER_TRACK) {
      return null;
    }
    normalizedTracks.push({
      trackNumber,
      places: places
        .filter(place => place && typeof place.contentId === 'string' && place.contentId.trim())
        .map(place => ({
          contentId: place.contentId.trim().slice(0, 100),
          title: String(place.title || '').slice(0, 255),
          address: String(place.address || '').slice(0, 500),
          category: String(place.category || '').slice(0, 100),
          region: place.region == null ? null : String(place.region).slice(0, 100),
          latitude: Number.isFinite(place.latitude) ? place.latitude : null,
          longitude: Number.isFinite(place.longitude) ? place.longitude : null,
          imageUrl: typeof place.imageUrl === 'string' ? place.imageUrl.slice(0, 500) : null,
          thumbnailUrl: typeof place.thumbnailUrl === 'string' ? place.thumbnailUrl.slice(0, 500) : null,
        })),
    });
  }
  return { title, description, tracks: normalizedTracks };
}

async function migrateGuest(req, res) {
  const userId = req.user.id;
  const { guestCourses } = req.body || {};

  if (!Array.isArray(guestCourses) || guestCourses.length === 0) {
    return res.json({ migratedCount: 0, courseIds: [] });
  }
  if (guestCourses.length > MAX_GUEST_COURSES) {
    return res.status(400).json({ message: `게스트 코스는 한 번에 ${MAX_GUEST_COURSES}개까지 옮길 수 있습니다.` });
  }
  const courses = guestCourses.map(normalizeGuestCourse);
  if (courses.some(course => course == null)) {
    return res.status(400).json({ message: '게스트 코스 형식이 올바르지 않습니다.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const courseIds = [];
    for (const course of courses) {
      const [result] = await conn.query(
        'INSERT INTO courses (user_id, title, description, is_public) VALUES (?, ?, ?, FALSE)',
        [userId, course.title, course.description],
      );
      await saveTracks(conn, result.insertId, course.tracks);
      courseIds.push(result.insertId);
    }
    await conn.commit();
    return res.json({ migratedCount: courseIds.length, courseIds });
  } catch (err) {
    await conn.rollback();
    console.error('게스트 코스 이관 실패:', { errorName: err?.name || 'Error', code: err?.code || null });
    return res.status(500).json({ message: '마이그레이션 실패' });
  } finally {
    conn.release();
  }
}

// POST /auth/google
async function googleAuth(req, res) {
  const { idToken } = req.body;
  if (!idToken) return res.status(400).json({ message: 'idToken이 필요합니다.' });

  try {
    const ticket = await googleClient.verifyIdToken({
      idToken,
      audience: GOOGLE_CLIENT_IDS,
    });
    const payload = ticket.getPayload() || {};
    const googleId = payload.sub;
    const email = payload.email;
    if (!googleId) {
      return res.status(401).json({ message: '구글 인증에 실패했습니다.' });
    }

    // 이미 연결된 구글 계정은 이메일이 아니라 불변 식별자(sub)로 찾는다.
    let [[user]] = await pool.query('SELECT * FROM users WHERE google_id = ?', [googleId]);

    if (!user) {
      // 이메일로 기존 계정에 연결하거나 새 계정을 만들 때는 구글이 그 이메일의
      // 소유를 확인했어야 한다. 확인되지 않은 이메일을 믿으면 남의 이메일
      // 계정에 로그인하거나 그 이메일을 선점할 수 있다.
      if (!email || payload.email_verified !== true) {
        return res.status(401).json({ message: '이메일 인증이 완료된 구글 계정만 사용할 수 있습니다.' });
      }

      [[user]] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
      if (!user) {
        const nickname = payload.given_name || payload.name || email.split('@')[0];
        const [result] = await pool.query(
          'INSERT INTO users (email, nickname, google_id) VALUES (?, ?, ?)',
          [email, nickname, googleId]
        );
        user = { id: result.insertId, email, nickname };
      } else if (user.google_id) {
        // 같은 이메일이 이미 다른 구글 계정과 연결돼 있으면 덮어쓰거나 로그인시키지 않는다.
        return res.status(409).json({ message: '이미 다른 구글 계정과 연결된 이메일입니다.' });
      } else {
        await pool.query('UPDATE users SET google_id = ? WHERE id = ?', [googleId, user.id]);
      }
    }

    const token = generateToken(user.id);
    return res.json({ token, userId: user.id, nickname: user.nickname });
  } catch (err) {
    console.error('Google 인증 오류:', err.message);
    return res.status(401).json({ message: '구글 인증에 실패했습니다.' });
  }
}

module.exports = { register, login, migrateGuest, googleAuth };
