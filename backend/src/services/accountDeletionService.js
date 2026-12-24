'use strict';

const pool = require('../config/db');
const { defaultStore: aiSessionStore } = require('./aiSessionStore');

class AccountProtectedError extends Error {
  constructor() {
    super('This account is protected from deletion.');
    this.name = 'AccountProtectedError';
    this.status = 403;
  }
}

// 공모전 심사·시연용으로 여러 사람이 함께 쓰는 계정은 누군가 탈퇴 기능을
// 시험해도 실제로 삭제되면 안 된다. 쉼표로 구분한 이메일 목록이며 대소문자를
// 구분하지 않는다. 비어 있으면 보호 대상이 없고 추가 조회도 하지 않는다.
function protectedAccountEmails(env = process.env) {
  return new Set(
    String(env.PROTECTED_ACCOUNT_EMAILS || '')
      .split(',')
      .map(value => value.trim().toLowerCase())
      .filter(Boolean),
  );
}

async function assertAccountDeletable(connection, userId, options = {}) {
  const protectedEmails = options.protectedEmails || protectedAccountEmails(options.env);
  if (protectedEmails.size === 0) return;
  const [rows] = await connection.query(
    'SELECT email FROM users WHERE id = ?',
    [userId],
  );
  const email = String(rows[0]?.email || '').trim().toLowerCase();
  if (email && protectedEmails.has(email)) throw new AccountProtectedError();
}

async function lockAccountForDeletion(connection, userId) {
  const [users] = await connection.query(
    'SELECT id FROM users WHERE id = ? FOR UPDATE',
    [userId],
  );
  return users.length > 0;
}

async function deleteLockedAccountData(connection, userId, options = {}) {
  // 앱 내 탈퇴와 외부 웹 폼 확정이 모두 이 함수를 거치므로 여기서 한 번에 막는다.
  await assertAccountDeletable(connection, userId, options);
  await connection.query(
    `UPDATE courses AS forked
     INNER JOIN courses AS original
       ON forked.forked_from_course_id = original.id
     SET forked.forked_from_author_id = NULL,
         forked.forked_from_author_deleted = TRUE
     WHERE original.user_id = ?`,
    [userId],
  );

  await connection.query(
    'DELETE FROM ai_content_reports WHERE user_id = ?',
    [userId],
  );

  const [result] = await connection.query(
    'DELETE FROM users WHERE id = ?',
    [userId],
  );
  if (result.affectedRows !== 1) {
    throw new Error('ACCOUNT_DELETE_ROW_COUNT_MISMATCH');
  }
}

async function deleteAccountDataInTransaction(connection, userId, options = {}) {
  const exists = await lockAccountForDeletion(connection, userId);
  if (!exists) return { deleted: false };
  await deleteLockedAccountData(connection, userId, options);
  return { deleted: true };
}

async function deleteAccount(userId, options = {}) {
  const database = options.pool || pool;
  const sessionStore = options.sessionStore || aiSessionStore;
  const connection = await database.getConnection();

  try {
    await connection.beginTransaction();

    const result = await deleteAccountDataInTransaction(connection, userId, {
      protectedEmails: options.protectedEmails,
      env: options.env,
    });
    if (!result.deleted) {
      await connection.rollback();
      return { deleted: false };
    }

    await connection.commit();
    sessionStore.removeAllForUser(userId);
    return { deleted: true };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original deletion error when rollback itself fails.
    }
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  AccountProtectedError,
  protectedAccountEmails,
  lockAccountForDeletion,
  deleteLockedAccountData,
  deleteAccountDataInTransaction,
  deleteAccount,
};
