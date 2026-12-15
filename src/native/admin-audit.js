const fs = require('node:fs');
const crypto = require('node:crypto');
const { resolveDatabase, runTransaction } = require('./sqlite-store');

const MAX_AUDIT_ENTRIES = 500;
const MAX_DETAIL_LENGTH = 300;

function cleanText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function createAdminAuditStore({
  db,
  dbPath,
  legacyFilePath,
  maxEntries = MAX_AUDIT_ENTRIES,
  now = Date.now,
} = {}) {
  if (!db && !dbPath) throw new Error('管理员审计日志数据库路径不能为空');
  const database = resolveDatabase({ db, dbPath });
  const insertStatement = database.prepare(`
    INSERT INTO admin_audit (id, at, action, target, result, detail)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const pruneStatement = database.prepare(`
    DELETE FROM admin_audit
    WHERE rowid NOT IN (
      SELECT rowid FROM admin_audit ORDER BY at DESC, rowid DESC LIMIT ?
    )
  `);

  function normalizeEntry(entry) {
    return {
      id: String(entry.id || crypto.randomUUID()),
      at: Number(entry.at) || 0,
      action: cleanText(entry.action, 60) || 'unknown',
      target: cleanText(entry.target, 180),
      result: cleanText(entry.result || 'success', 20) || 'success',
      detail: cleanText(entry.detail, MAX_DETAIL_LENGTH),
    };
  }

  function importLegacyEntries() {
    if (!legacyFilePath) return;
    try {
      if (!fs.existsSync(legacyFilePath)) return;
      const existing = database.prepare('SELECT COUNT(*) AS count FROM admin_audit').get();
      if (Number(existing?.count) > 0) return;
      const parsed = JSON.parse(fs.readFileSync(legacyFilePath, 'utf8'));
      const rows = Array.isArray(parsed?.entries) ? parsed.entries : [];
      const entries = rows
        .filter(entry => entry && typeof entry === 'object' && entry.action)
        .map(normalizeEntry)
        .slice(-maxEntries);
      if (!entries.length) return;
      runTransaction(database, () => {
        for (const entry of entries) {
          insertStatement.run(entry.id, entry.at, entry.action, entry.target, entry.result, entry.detail);
        }
      });
    } catch (error) {
      console.warn(`[audit] 读取审计日志失败，已从空日志开始：${error.message}`);
    }
  }

  importLegacyEntries();

  function append({ action, target = '', result = 'success', detail = '' } = {}) {
    const entry = {
      id: crypto.randomUUID(),
      at: now(),
      action: cleanText(action, 60) || 'unknown',
      target: cleanText(target, 180),
      result: cleanText(result, 20) || 'success',
      detail: cleanText(detail, MAX_DETAIL_LENGTH),
    };
    runTransaction(database, () => {
      insertStatement.run(entry.id, entry.at, entry.action, entry.target, entry.result, entry.detail);
      pruneStatement.run(Math.max(1, Math.trunc(Number(maxEntries) || MAX_AUDIT_ENTRIES)));
    });
    return { ...entry };
  }

  function list({ page = 1, pageSize = 20, action = '', query = '' } = {}) {
    const size = Math.max(1, Math.min(100, Math.trunc(Number(pageSize) || 20)));
    const currentPage = Math.max(1, Math.trunc(Number(page) || 1));
    const actionFilter = cleanText(action, 60);
    const needle = cleanText(query, 80).toLowerCase();
    const clauses = [];
    const params = [];
    if (actionFilter) {
      clauses.push('action = ?');
      params.push(actionFilter);
    }
    if (needle) {
      clauses.push("LOWER(action || ' ' || target || ' ' || result || ' ' || detail) LIKE ? ESCAPE '\\'");
      params.push(`%${needle.replace(/[\\%_]/g, '\\$&')}%`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = Number(database.prepare(`SELECT COUNT(*) AS count FROM admin_audit ${where}`).get(...params).count);
    const start = (currentPage - 1) * size;
    const rows = database.prepare(`
      SELECT id, at, action, target, result, detail
      FROM admin_audit
      ${where}
      ORDER BY at DESC, rowid DESC
      LIMIT ? OFFSET ?
    `).all(...params, size, start).map(entry => ({
      id: entry.id,
      at: Number(entry.at) || 0,
      action: entry.action,
      target: entry.target,
      result: entry.result,
      detail: entry.detail,
    }));
    const actions = database.prepare('SELECT DISTINCT action FROM admin_audit ORDER BY action ASC')
      .all()
      .map(row => row.action);
    return {
      total,
      page: currentPage,
      pageSize: size,
      entries: rows,
      actions,
    };
  }

  return {
    append,
    list,
    count: () => Number(database.prepare('SELECT COUNT(*) AS count FROM admin_audit').get().count),
    flush: () => {},
  };
}

module.exports = { createAdminAuditStore, MAX_AUDIT_ENTRIES };
