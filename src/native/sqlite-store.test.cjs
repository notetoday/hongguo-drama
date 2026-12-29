const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { openSqliteDatabase, SCHEMA_VERSION } = require('./sqlite-store');

function tempDatabasePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-sqlite-migrate-'));
  return path.join(dir, 'app.db');
}

function columnNames(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);
}

test('sqlite migrations initialize a new database and record schema version', () => {
  const dbPath = tempDatabasePath();
  const db = openSqliteDatabase(dbPath);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name);
  for (const table of ['local_accounts', 'local_account_sessions', 'site_settings', 'admin_audit', 'admin_metrics', 'hongguo_account_session', 'admin_sessions']) {
    assert.ok(tables.includes(table), `missing table ${table}`);
  }
  assert.ok(columnNames(db, 'local_accounts').includes('nickname'));
  assert.ok(columnNames(db, 'local_accounts').includes('avatar_url'));
  assert.ok(columnNames(db, 'site_settings').includes('avatar_token'));
  for (const column of ['transcode_maxrate_mbps', 'transcode_crf', 'transcode_preset']) {
    assert.ok(columnNames(db, 'site_settings').includes(column), `missing transcode column ${column}`);
  }
  db.prepare("INSERT INTO admin_audit (id, at, action) VALUES ('audit-1', 1000, 'test.action')").run();
  db.close();

  const reopened = openSqliteDatabase(dbPath);
  assert.equal(reopened.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM admin_audit').get().count, 1);
  reopened.close();
});

test('sqlite migrations upgrade legacy version 0 databases without losing rows', () => {
  const dbPath = tempDatabasePath();
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE local_accounts (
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
      history_json TEXT NOT NULL DEFAULT '[]',
      progress_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE site_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      cache_max_bytes INTEGER NOT NULL,
      max_jobs INTEGER NOT NULL,
      presence_ttl_ms INTEGER NOT NULL,
      registration_enabled INTEGER NOT NULL,
      maintenance_mode INTEGER NOT NULL,
      announcement TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
    INSERT INTO local_accounts (
      id, username, username_key, salt, hash, created_at, updated_at, history_json, progress_json
    ) VALUES ('acc-1', 'alice', 'alice', 'salt', 'hash', 1, 2, '[1]', '{}');
    INSERT INTO site_settings (
      id, cache_max_bytes, max_jobs, presence_ttl_ms, registration_enabled,
      maintenance_mode, announcement, updated_at
    ) VALUES (1, 100000000, 3, 30000, 0, 0, '旧公告', 123);
  `);
  legacy.close();

  const db = openSqliteDatabase(dbPath);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.ok(columnNames(db, 'local_accounts').includes('nickname'));
  assert.ok(columnNames(db, 'local_accounts').includes('avatar_url'));
  for (const column of ['avatar_repo', 'avatar_branch', 'avatar_path', 'avatar_cdn', 'avatar_token']) {
    assert.ok(columnNames(db, 'site_settings').includes(column), `missing migrated column ${column}`);
  }
  for (const column of ['transcode_maxrate_mbps', 'transcode_crf', 'transcode_preset']) {
    assert.ok(columnNames(db, 'site_settings').includes(column), `missing migrated column ${column}`);
  }
  const account = db.prepare('SELECT * FROM local_accounts WHERE id = ?').get('acc-1');
  assert.equal(account.username, 'alice');
  assert.equal(account.history_json, '[1]');
  assert.equal(account.nickname, '');
  const settings = db.prepare('SELECT * FROM site_settings WHERE id = 1').get();
  assert.equal(settings.announcement, '旧公告');
  assert.equal(settings.avatar_branch, 'main');
  assert.equal(settings.transcode_maxrate_mbps, 8);
  assert.equal(settings.transcode_crf, 20);
  assert.equal(settings.transcode_preset, 'ultrafast');
  db.close();
});

test('sqlite migrations upgrade version 1 databases with admin_sessions', () => {
  const dbPath = tempDatabasePath();
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    PRAGMA user_version = 1;
    CREATE TABLE admin_audit (
      id TEXT PRIMARY KEY,
      at INTEGER NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      result TEXT NOT NULL DEFAULT 'success',
      detail TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO admin_audit (id, at, action) VALUES ('audit-1', 1000, 'test.action');
  `);
  legacy.close();

  const db = openSqliteDatabase(dbPath);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.ok(columnNames(db, 'admin_sessions').includes('token_hash'));
  assert.ok(columnNames(db, 'admin_sessions').includes('expires_at'));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM admin_audit').get().count, 1);
  db.close();
});

test('sqlite migrations reject databases from newer schema versions', () => {
  const dbPath = tempDatabasePath();
  const future = new DatabaseSync(dbPath);
  future.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  future.close();
  assert.throws(() => openSqliteDatabase(dbPath), /数据库版本/);
});
