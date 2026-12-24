const fs = require('node:fs');
const path = require('node:path');

function loadDatabaseSync() {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function filteredEmitWarning(warning, ...args) {
    if (typeof warning === 'string' && warning.includes('SQLite is an experimental feature')) return;
    return originalEmitWarning.call(this, warning, ...args);
  };
  try {
    return require('node:sqlite').DatabaseSync;
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

const DatabaseSync = loadDatabaseSync();

const SCHEMA_MIGRATIONS = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS local_accounts (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL,
          username_key TEXT NOT NULL UNIQUE,
          salt TEXT NOT NULL,
          hash TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          banned INTEGER NOT NULL DEFAULT 0,
          banned_at INTEGER NOT NULL DEFAULT 0,
          ban_reason TEXT NOT NULL DEFAULT '',
          ban_expires_at INTEGER NOT NULL DEFAULT 0,
          nickname TEXT NOT NULL DEFAULT '',
          avatar_url TEXT NOT NULL DEFAULT '',
          history_json TEXT NOT NULL DEFAULT '[]',
          progress_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS local_account_sessions (
          token_hash TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS site_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          cache_max_bytes INTEGER NOT NULL,
          max_jobs INTEGER NOT NULL,
          presence_ttl_ms INTEGER NOT NULL,
          registration_enabled INTEGER NOT NULL,
          maintenance_mode INTEGER NOT NULL,
          announcement TEXT NOT NULL DEFAULT '',
          avatar_repo TEXT NOT NULL DEFAULT '',
          avatar_branch TEXT NOT NULL DEFAULT 'main',
          avatar_path TEXT NOT NULL DEFAULT 'avatars',
          avatar_cdn TEXT NOT NULL DEFAULT '',
          avatar_token TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS admin_audit (
          id TEXT PRIMARY KEY,
          at INTEGER NOT NULL,
          action TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT '',
          result TEXT NOT NULL DEFAULT 'success',
          detail TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS admin_metrics (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS hongguo_account_session (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          data BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      const accountColumns = new Set(db.prepare('PRAGMA table_info(local_accounts)').all().map(row => row.name));
      if (!accountColumns.has('nickname')) {
        db.exec("ALTER TABLE local_accounts ADD COLUMN nickname TEXT NOT NULL DEFAULT ''");
      }
      if (!accountColumns.has('avatar_url')) {
        db.exec("ALTER TABLE local_accounts ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''");
      }
      const settingsColumns = new Set(db.prepare('PRAGMA table_info(site_settings)').all().map(row => row.name));
      for (const [column, definition] of [
        ['avatar_repo', "TEXT NOT NULL DEFAULT ''"],
        ['avatar_branch', "TEXT NOT NULL DEFAULT 'main'"],
        ['avatar_path', "TEXT NOT NULL DEFAULT 'avatars'"],
        ['avatar_cdn', "TEXT NOT NULL DEFAULT ''"],
        ['avatar_token', "TEXT NOT NULL DEFAULT ''"],
      ]) {
        if (!settingsColumns.has(column)) {
          db.exec(`ALTER TABLE site_settings ADD COLUMN ${column} ${definition}`);
        }
      }
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS admin_sessions (
          token_hash TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    up(db) {
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'site_settings'").get();
      if (!table) return;
      const settingsColumns = new Set(db.prepare('PRAGMA table_info(site_settings)').all().map(row => row.name));
      for (const [column, definition] of [
        ['transcode_maxrate_mbps', 'INTEGER NOT NULL DEFAULT 8'],
        ['transcode_crf', 'INTEGER NOT NULL DEFAULT 20'],
        ['transcode_preset', "TEXT NOT NULL DEFAULT 'ultrafast'"],
      ]) {
        if (!settingsColumns.has(column)) {
          db.exec(`ALTER TABLE site_settings ADD COLUMN ${column} ${definition}`);
        }
      }
    },
  },
];

const SCHEMA_VERSION = SCHEMA_MIGRATIONS[SCHEMA_MIGRATIONS.length - 1].version;

function currentSchemaVersion(db) {
  const row = db.prepare('PRAGMA user_version').get();
  return Number(row?.user_version) || 0;
}

function ensureSchema(db) {
  const current = currentSchemaVersion(db);
  if (current > SCHEMA_VERSION) {
    throw new Error(`数据库版本 ${current} 高于当前支持的版本 ${SCHEMA_VERSION}`);
  }
  for (const migration of SCHEMA_MIGRATIONS) {
    if (migration.version <= current) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${Number(migration.version)}`);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }
}

function restrictDatabasePermissions(dbPath) {
  if (dbPath === ':memory:') return;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.chmodSync(`${dbPath}${suffix}`, 0o600);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function openSqliteDatabase(dbPath) {
  if (!dbPath || typeof dbPath !== 'string') throw new Error('SQLite 数据库路径不能为空');
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    if (!fs.existsSync(dbPath)) {
      const fd = fs.openSync(dbPath, 'wx', 0o600);
      fs.closeSync(fd);
    }
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  ensureSchema(db);
  restrictDatabasePermissions(dbPath);
  return db;
}

function resolveDatabase({ db, dbPath } = {}) {
  if (db) return db;
  return openSqliteDatabase(dbPath);
}

function runTransaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

module.exports = {
  SCHEMA_VERSION,
  openSqliteDatabase,
  resolveDatabase,
  runTransaction,
};
