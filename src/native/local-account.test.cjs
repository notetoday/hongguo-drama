const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  SESSION_TTL_MS,
  createLocalAccountStore,
  sanitizeHistoryEntry,
  mergeHistory,
} = require('./local-account');

function tempStore(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-local-account-'));
  const filePath = path.join(dir, 'accounts.json');
  const store = createLocalAccountStore({ filePath, ...options });
  return { dir, filePath, store };
}

test('local account registers, logs in, restores session and logs out', () => {
  let clock = 1700000000000;
  const { filePath, store } = tempStore({ now: () => clock });
  const registered = store.register({ username: '测试用户', password: 'secret123' });
  assert.equal(registered.account.username, '测试用户');
  assert.ok(registered.token.length > 20);
  assert.deepEqual(store.authenticate(registered.token), registered.account);
  const text = fs.readFileSync(filePath, 'utf8');
  assert.equal(text.includes(registered.token), false);

  const loggedIn = store.login({ username: '测试用户', password: 'secret123' });
  assert.deepEqual(store.authenticate(loggedIn.token), registered.account);
  assert.equal(store.logout(loggedIn.token), true);
  assert.equal(store.authenticate(loggedIn.token), null);

  const reloaded = createLocalAccountStore({ filePath, now: () => clock });
  assert.deepEqual(reloaded.authenticate(registered.token), registered.account);

  clock += SESSION_TTL_MS + 1;
  assert.equal(reloaded.authenticate(registered.token), null);
});

test('local account validates input and rejects duplicate or wrong credentials', () => {
  const { store } = tempStore();
  assert.throws(() => store.register({ username: 'ab', password: 'secret123' }), { code: 'USERNAME_INVALID' });
  assert.throws(() => store.register({ username: 'valid_name', password: '123' }), { code: 'PASSWORD_INVALID' });
  store.register({ username: 'Alice_01', password: 'secret123' });
  assert.throws(() => store.register({ username: 'alice_01', password: 'secret456' }), { code: 'USERNAME_TAKEN' });
  assert.throws(() => store.login({ username: 'alice_01', password: 'wrong-pass' }), { code: 'INVALID_CREDENTIALS' });
  assert.throws(() => store.login({ username: 'missing', password: 'secret123' }), { code: 'INVALID_CREDENTIALS' });
});

test('local account syncs history and progress by latest timestamp', () => {
  const { store } = tempStore();
  const { account, token } = store.register({ username: 'sync_user', password: 'secret123' });
  const result = store.syncHistory(account.id, {
    history: [
      { sid: '1001', epIndex: 2, title: '旧标题', cover: 'https://p3.byteimg.com/a.jpg', total: 20, time: 10, duration: 100, updatedAt: 1000 },
      { sid: 'bad id', epIndex: 1, title: '无效', updatedAt: 2000 },
    ],
    progress: {
      '1001:2': { time: 10, duration: 100, updatedAt: 1000 },
      '1001:1': { time: 5, duration: 100, updatedAt: 500 },
    },
  });
  assert.equal(result.history.length, 1);
  assert.equal(result.history[0].title, '旧标题');

  const merged = store.syncHistory(account.id, {
    history: [
      { sid: '1001', epIndex: 3, title: '新标题', cover: 'https://p3.byteimg.com/b.jpg', total: 20, time: 20, duration: 100, updatedAt: 3000 },
      { sid: '1002', epIndex: 1, title: '另一部', cover: 'javascript:alert(1)', updatedAt: 2000 },
    ],
    progress: {
      '1001:2': { time: 15, duration: 100, updatedAt: 1500 },
      '1002:1': { time: 1, duration: 100, updatedAt: 2000 },
    },
  });
  assert.equal(merged.history[0].sid, '1001');
  assert.equal(merged.history[0].title, '新标题');
  assert.equal(merged.history[1].cover, '');
  assert.equal(merged.progress['1001:2'].time, 15);
  assert.equal(merged.progress['1002:1'].time, 1);

  const progress = store.recordProgress(account.id, {
    entry: { sid: '1002', epIndex: 2, title: '另一部', cover: 'https://p3.byteimg.com/c.jpg', total: 30, time: 42, duration: 120, updatedAt: 4000 },
  });
  assert.equal(progress.history[0].sid, '1002');
  assert.equal(progress.history[0].epIndex, 2);
  assert.equal(progress.progress['1002:2'].time, 42);
  assert.equal(progress.progress['1002:1'].time, 1);

  const cleared = store.clearHistory(account.id);
  assert.deepEqual(cleared, { history: [], progress: {} });
  assert.ok(store.authenticate(token));
});

test('local account admin lists accounts, revokes sessions and deletes accounts', () => {
  const { store } = tempStore();
  const first = store.register({ username: 'admin_alice', password: 'secret123' });
  const second = store.register({ username: 'viewer_bob', password: 'secret456' });

  const all = store.listAccounts({ pageSize: 20 });
  assert.equal(all.total, 2);
  assert.equal(store.countAccounts(), 2);
  assert.equal(all.accounts[0].username, 'viewer_bob');
  assert.equal(all.accounts[0].sessions, 1);

  const filtered = store.listAccounts({ query: 'alice' });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.accounts[0].username, 'admin_alice');

  const revoked = store.revokeSessions(first.account.id);
  assert.equal(revoked.removed, 1);
  assert.equal(store.authenticate(first.token), null);
  assert.ok(store.authenticate(second.token));

  const deleted = store.deleteAccount(second.account.id);
  assert.equal(deleted.account.username, 'viewer_bob');
  assert.equal(deleted.removedSessions, 1);
  assert.equal(store.countAccounts(), 1);
  assert.equal(store.authenticate(second.token), null);
  assert.throws(() => store.deleteAccount(second.account.id), { code: 'ACCOUNT_NOT_FOUND' });
  assert.equal(store.countAccounts(), 1);
});

test('history sanitizer bounds fields and merge keeps newest per series', () => {
  const entry = sanitizeHistoryEntry({
    sid: '7712756416481610777', epIndex: 3, title: ' 标题 ', cover: 'http://127.0.0.1/a.jpg',
    total: -1, time: -5, duration: 12, updatedAt: 1234,
  }, 9999);
  assert.equal(entry.title, '标题');
  assert.equal(entry.cover, '');
  assert.equal(entry.total, 0);
  assert.equal(entry.time, 0);
  assert.equal(entry.duration, 12);
  assert.equal(entry.updatedAt, 1234);
  assert.equal(sanitizeHistoryEntry({ sid: '1001', epIndex: 1, cover: 'https://127.0.0.1/a.jpg' }).cover, '');
  assert.equal(sanitizeHistoryEntry({ sid: '1001', epIndex: 1, cover: 'https://user:pass@example.com/a.jpg' }).cover, '');
  assert.equal(sanitizeHistoryEntry({ sid: '1001', epIndex: 1, cover: 'https://p3.byteimg.com/a.jpg' }).cover, 'https://p3.byteimg.com/a.jpg');
  assert.equal(sanitizeHistoryEntry({ sid: '1001', epIndex: 0 }), null);
  const merged = mergeHistory(
    [{ sid: '1', epIndex: 1, updatedAt: 10, title: '旧' }],
    [{ sid: '1', epIndex: 2, updatedAt: 20, title: '新' }, { sid: '2', epIndex: 1, updatedAt: 5 }],
    100,
  );
  assert.deepEqual(merged.map(item => item.sid), ['1', '2']);
  assert.equal(merged[0].epIndex, 2);
});
