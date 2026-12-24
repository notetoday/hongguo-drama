const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createSiteSettingsStore, sanitizeSettings } = require('./site-settings');
const { createAdminAuditStore } = require('./admin-audit');
const { createAdminMetricsStore } = require('./admin-metrics');

function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-admin-module-'));
  return path.join(dir, name);
}

test('site settings sanitize bounds, persist and expose public config', () => {
  const dbPath = tempFile('app.db');
  const store = createSiteSettingsStore({
    dbPath,
    defaults: { cacheMaxBytes: 100 * 1024 * 1024, maxJobs: 2, presenceTtlMs: 30000 },
  });
  assert.equal(store.get().maxJobs, 2);
  assert.equal(store.get().registrationEnabled, true);

  const updated = store.update({
    cacheMaxBytes: 1,
    maxJobs: 99,
    presenceTtlMs: 1,
    registrationEnabled: false,
    maintenanceMode: true,
    announcement: `  公告${'长'.repeat(600)}  `,
    transcodeMaxrateMbps: 5,
    transcodeCrf: 99,
    transcodePreset: 'medium',
  });
  assert.equal(updated.cacheMaxBytes, 64 * 1024 * 1024);
  assert.equal(updated.maxJobs, 16);
  assert.equal(updated.presenceTtlMs, 15000);
  assert.equal(updated.registrationEnabled, false);
  assert.equal(updated.maintenanceMode, true);
  assert.equal(updated.announcement.length, 500);
  assert.equal(updated.transcodeMaxrateMbps, 8);
  assert.equal(updated.transcodeCrf, 28);
  assert.equal(updated.transcodePreset, 'ultrafast');
  assert.deepEqual(store.publicConfig(), {
    announcement: updated.announcement,
    maintenanceMode: true,
    registrationEnabled: false,
  });

  const reloaded = createSiteSettingsStore({ dbPath });
  assert.equal(reloaded.get().maintenanceMode, true);
  assert.equal(reloaded.get().maxJobs, 16);
  assert.equal(sanitizeSettings({ maxJobs: 'bad' }).maxJobs, 2);

  const tuned = reloaded.update({ transcodeMaxrateMbps: 3, transcodeCrf: 24, transcodePreset: 'veryfast' });
  assert.equal(tuned.transcodeMaxrateMbps, 3);
  assert.equal(tuned.transcodeCrf, 24);
  assert.equal(tuned.transcodePreset, 'veryfast');
  const tunedReloaded = createSiteSettingsStore({ dbPath });
  assert.equal(tunedReloaded.get().transcodeMaxrateMbps, 3);
  assert.equal(tunedReloaded.get().transcodeCrf, 24);
  assert.equal(tunedReloaded.get().transcodePreset, 'veryfast');
  assert.deepEqual(tunedReloaded.limits.transcodeMaxrateOptions, [2, 3, 4, 6, 8]);
  assert.deepEqual(tunedReloaded.limits.transcodeCrf, [18, 28]);
  assert.deepEqual(tunedReloaded.limits.transcodePresets, ['ultrafast', 'veryfast', 'fast']);
  assert.equal(sanitizeSettings({ transcodeMaxrateMbps: 'bad', transcodeCrf: 'bad', transcodePreset: 'slow' }).transcodeMaxrateMbps, 8);
  assert.equal(sanitizeSettings({ transcodeCrf: 'bad' }).transcodeCrf, 20);
  assert.equal(sanitizeSettings({ transcodePreset: 'slow' }).transcodePreset, 'ultrafast');
});

test('site settings persist avatar storage and migrate older databases', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-avatar-settings-'));
  const dbPath = path.join(dir, 'old.db');
  const { DatabaseSync } = require('node:sqlite');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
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
    INSERT INTO site_settings (
      id, cache_max_bytes, max_jobs, presence_ttl_ms, registration_enabled,
      maintenance_mode, announcement, updated_at
    ) VALUES (1, 100000000, 3, 30000, 0, 0, '旧公告', 123);
  `);
  legacy.close();

  const store = createSiteSettingsStore({ dbPath });
  assert.equal(store.get().announcement, '旧公告');
  assert.deepEqual(store.get().avatarStorage, {
    repo: '', branch: 'main', path: 'avatars', cdn: '', token: '',
  });

  const updated = store.update({
    avatarStorage: {
      repo: ' owner/avatars ',
      branch: 'assets',
      path: '/imgs/avatars/',
      cdn: 'https://cdn.example.com/',
      token: 'encrypted-value',
    },
  });
  assert.deepEqual(updated.avatarStorage, {
    repo: 'owner/avatars',
    branch: 'assets',
    path: 'imgs/avatars',
    cdn: 'https://cdn.example.com',
    token: 'encrypted-value',
  });

  const reloaded = createSiteSettingsStore({ dbPath });
  assert.deepEqual(reloaded.get().avatarStorage, updated.avatarStorage);
  const partial = reloaded.update({ avatarStorage: { repo: 'other/repo' } });
  assert.equal(partial.avatarStorage.repo, 'other/repo');
  assert.equal(partial.avatarStorage.branch, 'assets');
  assert.equal(partial.avatarStorage.path, 'imgs/avatars');
  assert.equal(partial.avatarStorage.token, 'encrypted-value');
});

test('admin audit store appends, persists, filters and paginates newest first', () => {
  let clock = 1700000000000;
  const dbPath = tempFile('app.db');
  const store = createAdminAuditStore({ dbPath, maxEntries: 3, now: () => clock });
  store.append({ action: 'admin.login', result: 'success', detail: 'ok' });
  clock += 1000;
  store.append({ action: 'account.ban', target: 'user-1', detail: '原因\n换行' });
  clock += 1000;
  store.append({ action: 'cache.clear', target: 'all', result: 'success' });
  clock += 1000;
  store.append({ action: 'account.unban', target: 'user-1' });

  const reloaded = createAdminAuditStore({ dbPath, maxEntries: 3 });
  const all = reloaded.list({ page: 1, pageSize: 10 });
  assert.equal(all.total, 3);
  assert.equal(all.entries[0].action, 'account.unban');
  assert.equal(all.entries.some(entry => entry.action === 'admin.login'), false);
  assert.ok(all.actions.includes('account.ban'));

  const filtered = reloaded.list({ action: 'account.ban' });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.entries[0].detail, '原因 换行');
  const paged = reloaded.list({ page: 2, pageSize: 1 });
  assert.equal(paged.entries.length, 1);
  assert.equal(paged.entries[0].action, 'cache.clear');
});

test('admin metrics store tracks counters, errors, cache access, samples and persistence', () => {
  let clock = 1700000000000;
  const dbPath = tempFile('app.db');
  const store = createAdminMetricsStore({ dbPath, maxSamples: 3, maxErrors: 2, now: () => clock });
  store.increment('playRequests', 2);
  store.increment('playRequests');
  store.recordError({ path: '/api/play/1/2', status: 502, code: 'PLAY_FAILED', message: 'failed' });
  clock += 1000;
  store.recordError({ path: '/api/search', status: 500, code: 'ERROR', message: 'search' });
  clock += 1000;
  store.recordError({ path: '/api/feed', status: 500, code: 'ERROR', message: 'feed' });
  store.touchCacheAccess('1_2_transcode', { hit: true });
  store.touchCacheAccess('1_2_transcode', { hit: true });
  store.setCacheBytes(2048);
  for (let index = 0; index < 5; index += 1) {
    clock += 10000;
    store.sample({ online: index, signedIn: 1, guests: index, memoryRss: 1024 });
  }
  store.flush();

  const snapshot = store.snapshot();
  assert.equal(snapshot.counters.playRequests, 3);
  assert.equal(snapshot.counters.apiErrors, 3);
  assert.equal(snapshot.recentErrors.length, 2);
  assert.equal(snapshot.recentErrors[0].path, '/api/feed');
  assert.equal(snapshot.samples.length, 3);
  assert.equal(snapshot.samples[2].cacheBytes, 2048);
  assert.deepEqual(store.cacheAccess('1_2_transcode'), { at: 1700000002000, hits: 2 });

  const reloaded = createAdminMetricsStore({ dbPath, maxSamples: 3, maxErrors: 2, now: () => clock });
  const restored = reloaded.snapshot();
  assert.equal(restored.counters.playRequests, 3);
  assert.equal(restored.samples.length, 3);
  assert.deepEqual(reloaded.cacheAccess('1_2_transcode'), { at: 1700000002000, hits: 2 });
});

test('sqlite stores import existing JSON data once on first open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-admin-migrate-'));
  const dbPath = path.join(dir, 'app.db');
  const settingsFile = path.join(dir, 'settings.json');
  const auditFile = path.join(dir, 'admin-audit.json');
  const metricsFile = path.join(dir, 'admin-metrics.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, maxJobs: 5, announcement: '迁移公告' }));
  fs.writeFileSync(auditFile, JSON.stringify({ version: 1, entries: [
    { id: 'a1', at: 1000, action: 'admin.login', target: '', result: 'success', detail: '' },
  ] }));
  fs.writeFileSync(metricsFile, JSON.stringify({ version: 1, startedAt: 1234, counters: { apiRequests: 7 } }));

  const settings = createSiteSettingsStore({ dbPath, legacyFilePath: settingsFile });
  assert.equal(settings.get().maxJobs, 5);
  assert.equal(settings.get().announcement, '迁移公告');
  const audit = createAdminAuditStore({ dbPath, legacyFilePath: auditFile });
  assert.equal(audit.count(), 1);
  assert.equal(audit.list().entries[0].action, 'admin.login');
  const metrics = createAdminMetricsStore({ dbPath, legacyFilePath: metricsFile });
  assert.equal(metrics.snapshot().counters.apiRequests, 7);
  metrics.flush();

  fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, maxJobs: 2, announcement: '不应覆盖' }));
  const settingsAgain = createSiteSettingsStore({ dbPath, legacyFilePath: settingsFile });
  assert.equal(settingsAgain.get().maxJobs, 5);
});
