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
  const dbPath = path.join(dir, 'app.db');
  const store = createLocalAccountStore({ dbPath, ...options });
  return { dir, dbPath, store };
}

test('local account registers, logs in, restores session and logs out', () => {
  let clock = 1700000000000;
  const { dbPath, store } = tempStore({ now: () => clock });
  const registered = store.register({ username: 'tester_01', password: 'secret123' });
  assert.equal(registered.account.username, 'tester_01');
  assert.ok(registered.token.length > 20);
  assert.deepEqual(store.authenticate(registered.token), registered.account);
  const text = fs.readFileSync(dbPath, 'utf8');
  assert.equal(text.includes(registered.token), false);

  const loggedIn = store.login({ username: 'tester_01', password: 'secret123' });
  assert.deepEqual(store.authenticate(loggedIn.token), registered.account);
  assert.equal(store.logout(loggedIn.token), true);
  assert.equal(store.authenticate(loggedIn.token), null);

  const reloaded = createLocalAccountStore({ dbPath, now: () => clock });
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

test('local account rejects admin-related usernames and variants', () => {
  const { store } = tempStore();
  for (const username of ['admin', 'Admin_01', 'a_d_m_i_n', 'superadmin', 'root_user', 'official01']) {
    assert.throws(
      () => store.register({ username, password: 'secret123' }),
      { code: 'USERNAME_RESERVED' },
      username,
    );
  }
  assert.ok(store.register({ username: 'drama_fan', password: 'secret123' }).token);
});

test('local account rejects Chinese registration usernames but supports Chinese nicknames and avatars', () => {
  const { store, dbPath } = tempStore();
  assert.throws(
    () => store.register({ username: '追剧小明', password: 'secret123' }),
    { code: 'USERNAME_INVALID' },
  );
  const { account, token } = store.register({ username: 'drama_fan', password: 'secret123' });
  assert.equal(account.nickname, '');
  assert.equal(account.avatarUrl, '');
  const nicknamed = store.setNickname(account.id, '追剧小明');
  assert.equal(nicknamed.nickname, '追剧小明');
  assert.throws(() => store.setNickname(account.id, 'bad nickname!'), { code: 'NICKNAME_INVALID' });
  const avatarUrl = 'https://raw.githubusercontent.com/owner/images/main/avatars/acct/hash.png';
  const withAvatar = store.setAvatar(account.id, avatarUrl);
  assert.equal(withAvatar.avatarUrl, avatarUrl);
  assert.throws(() => store.setAvatar(account.id, 'javascript:alert(1)'), { code: 'AVATAR_INVALID' });
  const reloaded = createLocalAccountStore({ dbPath });
  const restored = reloaded.authenticate(token);
  assert.equal(restored.nickname, '追剧小明');
  assert.equal(restored.avatarUrl, avatarUrl);
  assert.equal(store.setAvatar(account.id, '').avatarUrl, '');
  assert.equal(store.setNickname(account.id, '').nickname, '');
});

test('local account reserves custom admin username and separators', () => {
  const { store } = tempStore({ getAdminUsername: () => 'Boss_01' });
  for (const username of ['boss01', 'Boss__01', 'the_boss01_fan']) {
    assert.throws(
      () => store.register({ username, password: 'secret123' }),
      { code: 'USERNAME_RESERVED' },
      username,
    );
  }
  assert.ok(store.register({ username: 'boss02', password: 'secret123' }).token);
});

test('local account supports shared admin profile and keeps it synchronized on rename', () => {
  const { store, dbPath } = tempStore({ getAdminUsername: () => 'Boss_01' });
  const opened = store.loginAdminProfile({ username: 'Boss_01' });
  assert.equal(opened.account.username, 'Boss_01');
  assert.ok(store.authenticate(opened.token));
  assert.throws(
    () => store.login({ username: 'boss_01', password: 'not-the-admin-password' }),
    { code: 'INVALID_CREDENTIALS' },
  );
  const second = store.loginAdminProfile({ username: 'boss_01' });
  assert.equal(second.account.id, opened.account.id);
  assert.ok(store.authenticate(second.token));

  assert.equal(store.hasAccountUsername('BOSS_01'), true);
  assert.equal(store.hasAccountUsername('BOSS_01', 'Boss_01'), false);

  const regular = store.register({ username: 'other_user', password: 'secret123' });
  assert.throws(() => store.renameAdminProfile('Boss_01', 'other_user'), { code: 'USERNAME_TAKEN', status: 409 });
  assert.equal(store.authenticate(opened.token).username, 'Boss_01');

  const renamed = store.renameAdminProfile('Boss_01', 'Boss_02');
  assert.equal(renamed.account.username, 'Boss_02');
  assert.equal(renamed.removedSessions, 2);
  assert.equal(store.authenticate(opened.token), null);
  assert.equal(store.authenticate(second.token), null);
  assert.equal(store.authenticate(regular.token).username, 'other_user');
  assert.equal(store.hasAccountUsername('Boss_02'), true);
  assert.equal(store.hasAccountUsername('Boss_01'), false);

  const renamedLogin = store.loginAdminProfile({ username: 'Boss_02' });
  assert.equal(renamedLogin.account.id, opened.account.id);
  const revoked = store.revokeAdminProfileSessions('boss_02');
  assert.equal(revoked.removed, 1);
  assert.equal(store.authenticate(renamedLogin.token), null);

  const chinese = store.loginAdminProfile({ username: '管理员甲' });
  assert.equal(chinese.account.username, '管理员甲');
  const reloaded = createLocalAccountStore({ dbPath });
  assert.ok(reloaded.listAccounts().accounts.some(item => item.username === '管理员甲'));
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

test('local account keeps newer progress when an older device reports after cross-device sync', () => {
  const { store } = tempStore();
  const { account } = store.register({ username: 'sync_regression', password: 'secret123' });
  store.syncHistory(account.id, {
    history: [{ sid: '2001', epIndex: 5, title: '最新进度', total: 30, time: 420, duration: 600, updatedAt: 5000 }],
    progress: { '2001:5': { time: 420, duration: 600, updatedAt: 5000 } },
  });
  const stale = store.recordProgress(account.id, {
    entry: { sid: '2001', epIndex: 5, title: '旧设备进度', total: 30, time: 120, duration: 600, updatedAt: 3000 },
    progress: { time: 120, duration: 600, updatedAt: 3000 },
  });
  assert.equal(stale.history[0].epIndex, 5);
  assert.equal(stale.history[0].title, '最新进度');
  assert.equal(stale.history[0].time, 420);
  assert.equal(stale.progress['2001:5'].time, 420);
  assert.equal(stale.progress['2001:5'].updatedAt, 5000);

  const newer = store.recordProgress(account.id, {
    entry: { sid: '2001', epIndex: 6, title: '新设备进度', total: 30, time: 50, duration: 600, updatedAt: 6000 },
    progress: { time: 50, duration: 600, updatedAt: 6000 },
  });
  assert.equal(newer.history[0].epIndex, 6);
  assert.equal(newer.history[0].title, '新设备进度');
  assert.equal(newer.progress['2001:5'].time, 420);
  assert.equal(newer.progress['2001:6'].time, 50);
});

test('local account admin lists accounts, revokes sessions and deletes accounts', () => {
  const { store } = tempStore();
  const first = store.register({ username: 'alice_user', password: 'secret123' });
  const second = store.register({ username: 'viewer_bob', password: 'secret456' });

  const all = store.listAccounts({ pageSize: 20 });
  assert.equal(all.total, 2);
  assert.equal(store.countAccounts(), 2);
  assert.equal(all.accounts[0].username, 'viewer_bob');
  assert.equal(all.accounts[0].sessions, 1);

  const filtered = store.listAccounts({ query: 'alice' });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.accounts[0].username, 'alice_user');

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

test('local account ban blocks login and revokes sessions until unbanned', () => {
  const { store } = tempStore();
  const created = store.register({ username: 'ban_user', password: 'secret123' });
  const second = store.login({ username: 'ban_user', password: 'secret123' });

  const banned = store.setBanned(created.account.id, true);
  assert.equal(banned.banned, true);
  assert.equal(banned.removedSessions, 2);
  assert.equal(store.authenticate(created.token), null);
  assert.equal(store.authenticate(second.token), null);
  assert.equal(store.countBannedAccounts(), 1);
  assert.throws(
    () => store.login({ username: 'ban_user', password: 'secret123' }),
    { code: 'ACCOUNT_BANNED', status: 403 },
  );

  const listed = store.listAccounts({ query: 'ban_user' });
  assert.equal(listed.accounts[0].banned, true);
  assert.ok(listed.accounts[0].bannedAt > 0);
  assert.equal(listed.accounts[0].sessions, 0);

  const unbanned = store.setBanned(created.account.id, false);
  assert.equal(unbanned.banned, false);
  assert.equal(unbanned.removedSessions, 0);
  assert.equal(store.countBannedAccounts(), 0);
  const relogin = store.login({ username: 'ban_user', password: 'secret123' });
  assert.ok(store.authenticate(relogin.token));
});

test('local account temporary ban records reason and expires automatically', () => {
  let clock = 1700000000000;
  const { store } = tempStore({ now: () => clock });
  const created = store.register({ username: 'temp_ban_user', password: 'secret123' });
  const banned = store.setBanned(created.account.id, true, {
    reason: '  刷屏\n广告  ',
    expiresAt: clock + 60 * 1000,
  });
  assert.equal(banned.banned, true);
  assert.equal(banned.banReason, '刷屏 广告');
  assert.equal(banned.banExpiresAt, clock + 60 * 1000);
  assert.equal(store.countBannedAccounts(), 1);
  const listed = store.listAccounts({ status: 'banned' });
  assert.equal(listed.total, 1);
  assert.equal(listed.accounts[0].banReason, '刷屏 广告');
  assert.equal(listed.accounts[0].banExpiresAt, clock + 60 * 1000);
  assert.equal(store.listAccounts({ status: 'active' }).total, 0);
  assert.throws(
    () => store.login({ username: 'temp_ban_user', password: 'secret123' }),
    { code: 'ACCOUNT_BANNED', status: 403 },
  );

  clock += 60 * 1001;
  assert.equal(store.countBannedAccounts(), 0);
  assert.equal(store.listAccounts({ status: 'banned' }).total, 0);
  const relogin = store.login({ username: 'temp_ban_user', password: 'secret123' });
  assert.ok(store.authenticate(relogin.token));
  const after = store.listAccounts({ query: 'temp_ban_user' });
  assert.equal(after.accounts[0].banned, false);
  assert.equal(after.accounts[0].banReason, '');
  assert.equal(after.accounts[0].banExpiresAt, 0);
});

test('local account admin detail, password reset, filtering, sorting and export', () => {
  let clock = 1700000000000;
  const { store } = tempStore({ now: () => clock });
  const alpha = store.register({ username: 'alpha_user', password: 'secret123' });
  clock += 1000;
  const beta = store.register({ username: 'beta_user', password: 'secret456' });
  clock += 1000;
  store.syncHistory(alpha.account.id, {
    history: [{ sid: '1001', epIndex: 2, title: '测试剧', updatedAt: clock }],
    progress: { '1001:2': { time: 30, duration: 100, updatedAt: clock } },
  });
  store.setBanned(beta.account.id, true, { reason: '违规' });

  const detail = store.accountDetail(alpha.account.id);
  assert.equal(detail.account.username, 'alpha_user');
  assert.equal(detail.history.length, 1);
  assert.equal(detail.progress['1001:2'].time, 30);
  assert.equal(detail.sessions.length, 1);
  assert.ok(detail.sessions[0].expiresAt > detail.sessions[0].createdAt);

  const sorted = store.listAccounts({ sort: 'username', order: 'asc' });
  assert.deepEqual(sorted.accounts.map(account => account.username), ['alpha_user', 'beta_user']);
  assert.equal(sorted.allTotal, 2);
  assert.equal(sorted.bannedTotal, 1);
  assert.equal(store.listAccounts({ status: 'active' }).total, 1);
  const exported = store.exportAccounts({ status: 'banned' });
  assert.equal(exported.length, 1);
  assert.equal(exported[0].username, 'beta_user');
  assert.equal(exported[0].banReason, '违规');

  const reset = store.resetPassword(alpha.account.id, 'newpass123');
  assert.equal(reset.removedSessions, 1);
  assert.equal(store.authenticate(alpha.token), null);
  assert.throws(
    () => store.login({ username: 'alpha_user', password: 'secret123' }),
    { code: 'INVALID_CREDENTIALS' },
  );
  assert.ok(store.login({ username: 'alpha_user', password: 'newpass123' }).token);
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

test('local account store imports legacy accounts JSON into SQLite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-local-account-migrate-'));
  const legacyFilePath = path.join(dir, 'accounts.json');
  const dbPath = path.join(dir, 'app.db');
  const legacy = {
    version: 1,
    accounts: [
      {
        id: 'legacy-id',
        username: 'legacy_user',
        usernameKey: 'legacy_user',
        salt: '00',
        hash: '00',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        history: [],
        progress: {},
      },
    ],
    sessions: {},
  };
  fs.writeFileSync(legacyFilePath, JSON.stringify(legacy));
  const migrated = createLocalAccountStore({ dbPath, legacyFilePath, now: () => 1700000000000 });
  assert.equal(migrated.countAccounts(), 1);
  assert.equal(migrated.listAccounts().accounts[0].username, 'legacy_user');
});
