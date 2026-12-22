const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const pool = require('../config/db');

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
// 게스트가 로컬에 저장한 코스를 로그인 후 서버로 이관
async function migrateGuest(req, res) {
  const userId = req.user.id;
  const { guestCourses } = req.body; // [{ title, tracks: [{contentId, sequence, stayMinutes, memo}] }]

  if (!Array.isArray(guestCourses) || guestCourses.length === 0) {
    return res.json({ migratedCount: 0 });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    let migratedCount = 0;
    for (const course of guestCourses) {
      const [result] = await conn.query(
        'INSERT INTO courses (user_id, title, area_code) VALUES (?, ?, ?)',
        [userId, course.title || '게스트 코스', course.areaCode || null]
      );
      const courseId = result.insertId;

      if (Array.isArray(course.tracks)) {
        for (const track of course.tracks) {
          const places = track.places || [];
          for (let i = 0; i < places.length; i++) {
            const p = places[i];
            await conn.query(
              `INSERT INTO course_tracks
                 (course_id, track_number, sequence, content_id, place_title, place_address, place_category, place_region)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [courseId, track.trackNumber || 1, i + 1,
               p.contentId || null, p.title || null, p.address || null,
               p.category || null, p.region || null]
            );
          }
        }
      }
      migratedCount++;
    }

    await conn.commit();
    return res.json({ migratedCount });
  } catch (err) {
    await conn.rollback();
    console.error(err);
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
