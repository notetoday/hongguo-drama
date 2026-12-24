const { resolveDatabase } = require('./sqlite-store');

function createAdminSessionStore({ db, dbPath, now = Date.now } = {}) {
  if (!db && !dbPath) throw new Error('管理员会话数据库路径不能为空');
  const database = resolveDatabase({ db, dbPath });
  const insertStatement = database.prepare(`
    INSERT INTO admin_sessions (token_hash, created_at, expires_at)
    VALUES (?, ?, ?)
    ON CONFLICT(token_hash) DO UPDATE SET created_at = excluded.created_at, expires_at = excluded.expires_at
  `);
  const selectStatement = database.prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ?');
  const deleteStatement = database.prepare('DELETE FROM admin_sessions WHERE token_hash = ?');
  const pruneStatement = database.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?');
  const clearStatement = database.prepare('DELETE FROM admin_sessions');
  const countStatement = database.prepare('SELECT COUNT(*) AS count FROM admin_sessions WHERE expires_at > ?');

  function prune() {
    pruneStatement.run(now());
  }

  function create(tokenHash, expiresAt) {
    const hash = String(tokenHash || '');
    const expires = Number(expiresAt);
    if (!hash) throw new Error('管理员会话哈希不能为空');
    if (!Number.isFinite(expires)) throw new Error('管理员会话有效期无效');
    const current = now();
    pruneStatement.run(current);
    insertStatement.run(hash, current, expires);
  }

  function has(tokenHash) {
    const hash = String(tokenHash || '');
    if (!hash) return false;
    const row = selectStatement.get(hash);
    if (!row) return false;
    const expires = Number(row.expires_at);
    if (!Number.isFinite(expires) || expires <= now()) {
      deleteStatement.run(hash);
      return false;
    }
    return true;
  }

  function remove(tokenHash) {
    const hash = String(tokenHash || '');
    if (hash) deleteStatement.run(hash);
  }

  function clear() {
    clearStatement.run();
  }

  function count() {
    const current = now();
    pruneStatement.run(current);
    return Number(countStatement.get(current)?.count) || 0;
  }

  return { create, has, remove, clear, prune, count };
}

module.exports = { createAdminSessionStore };
