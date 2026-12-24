const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createAdminSessionStore } = require('./admin-sessions');

function tempDatabasePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-admin-sessions-'));
  return path.join(dir, 'app.db');
}

test('admin sessions persist across store restarts and prune expired entries', () => {
  const dbPath = tempDatabasePath();
  let current = 1000;
  const store = createAdminSessionStore({ dbPath, now: () => current });
  store.create('hash-1', 2000);
  store.create('hash-2', 500);
  assert.equal(store.count(), 1);
  assert.equal(store.has('hash-1'), true);
  assert.equal(store.has('hash-2'), false);

  const reopened = createAdminSessionStore({ dbPath, now: () => current });
  assert.equal(reopened.has('hash-1'), true);

  current = 2500;
  assert.equal(reopened.has('hash-1'), false);

  reopened.create('hash-3', 3000);
  reopened.create('hash-4', 3000);
  assert.equal(reopened.count(), 2);
  reopened.remove('hash-3');
  assert.equal(reopened.count(), 1);
  reopened.clear();
  assert.equal(reopened.count(), 0);
  assert.equal(reopened.has('hash-4'), false);
});

test('admin session store rejects invalid token hashes and expiry values', () => {
  const store = createAdminSessionStore({ dbPath: tempDatabasePath() });
  assert.throws(() => store.create('', 2000), /会话哈希/);
  assert.throws(() => store.create('hash-1', Number.NaN), /有效期/);
  assert.equal(store.has(''), false);
  assert.equal(store.has('missing'), false);
  store.remove('');
});
