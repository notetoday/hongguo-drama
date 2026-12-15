const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  normalizeVersion,
  compareVersions,
  resolveUpdateConfig,
  checkForUpdate,
  createWebUpdater,
} = require('./web-update');

function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-web-update-'));
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
}

function packageJson(version) {
  return JSON.stringify({ name: 'hongguo-reels-web', version });
}

test('update version helpers and config sanitize values', () => {
  assert.equal(normalizeVersion('v9.5'), '9.5.0');
  assert.equal(normalizeVersion('bad'), '');
  assert.equal(compareVersions('9.10.0', '9.9.0'), 1);
  assert.equal(compareVersions('9.4.0', '9.4.0'), 0);
  assert.equal(compareVersions('9.4.0', '9.4.1'), -1);
  const config = resolveUpdateConfig({
    UPDATE_REPO: 'owner/repo',
    UPDATE_BRANCH: 'release/1.0',
    UPDATE_REMOTE: 'upstream',
    UPDATE_TOKEN: 'secret-token',
    WEB_UPDATE_AUTO_RESTART: '0',
  });
  assert.deepEqual(config, {
    repo: 'owner/repo',
    branch: 'release/1.0',
    remote: 'upstream',
    token: 'secret-token',
    autoRestart: false,
  });
  const fallback = resolveUpdateConfig({ UPDATE_REPO: 'bad repo', UPDATE_BRANCH: '../main', UPDATE_REMOTE: '-x' });
  assert.equal(fallback.repo, 'notetoday/hongguo-drama');
  assert.equal(fallback.branch, 'main');
  assert.equal(fallback.remote, 'origin');
});

test('checkForUpdate fetches remote package.json and compares versions', async () => {
  const calls = [];
  const get = async (url, config) => {
    calls.push({ url, config });
    return { data: packageJson('9.5.0') };
  };
  const result = await checkForUpdate({
    currentVersion: '9.4.0',
    repo: 'owner/repo',
    branch: 'main',
    token: 'secret-token',
    get,
    now: () => 1700000000000,
  });
  assert.deepEqual(result, {
    currentVersion: '9.4.0',
    latestVersion: '9.5.0',
    updateAvailable: true,
    checkedAt: 1700000000000,
    repo: 'owner/repo',
    branch: 'main',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/owner/repo/contents/package.json?ref=main');
  assert.equal(calls[0].config.headers.Authorization, 'Bearer secret-token');
  assert.equal(calls[0].config.headers.Accept, 'application/vnd.github.raw+json');

  const current = await checkForUpdate({
    currentVersion: '9.5.0',
    repo: 'owner/repo',
    branch: 'main',
    get: async () => ({ data: packageJson('9.5.0') }),
  });
  assert.equal(current.updateAvailable, false);
});

test('checkForUpdate rejects missing source and invalid remote version', async () => {
  await assert.rejects(checkForUpdate({
    currentVersion: '9.4.0',
    repo: 'owner/repo',
    branch: 'main',
    get: async () => { throw Object.assign(new Error('missing'), { response: { status: 404 } }); },
  }), { code: 'UPDATE_SOURCE_NOT_FOUND', status: 502 });
  await assert.rejects(checkForUpdate({
    currentVersion: '9.4.0',
    repo: 'owner/repo',
    branch: 'main',
    get: async () => ({ data: packageJson('next') }),
  }), { code: 'UPDATE_SOURCE_INVALID', status: 502 });
});

test('web updater pulls, installs, builds and schedules restart', async () => {
  const root = tempRepo();
  const calls = [];
  const completions = [];
  let restarted = 0;
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    const key = [command, ...args].join(' ');
    if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
    if (key === 'git status --porcelain') return '';
    if (key === 'git fetch --no-tags origin main') return '';
    if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0');
    if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
    if (key === 'git merge --ff-only FETCH_HEAD') return '';
    if (key === 'npm ci --no-audit --no-fund') return '';
    if (key === 'npm run build:web') return '';
    throw new Error(`unexpected command ${key}`);
  };
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    repo: 'owner/repo',
    branch: 'main',
    remote: 'origin',
    run,
    restart: () => { restarted += 1; },
    schedule: (callback) => callback(),
    onComplete: (result) => completions.push(result),
  });
  assert.equal(updater.gitSupported, true);
  assert.equal(updater.getState().currentVersion, '9.4.0');
  const started = updater.startUpgrade();
  assert.equal(started.job.status, 'running');
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'restarting');
  assert.equal(state.job.latestVersion, '9.5.0');
  assert.equal(state.check.latestVersion, '9.5.0');
  assert.equal(state.check.updateAvailable, true);
  assert.equal(restarted, 1);
  assert.equal(completions.length, 1);
  assert.equal(completions[0].ok, true);
  assert.equal(completions[0].restarting, true);
  const npmWeb = calls.find(call => call.command === 'npm' && call.args[0] === 'ci' && call.options.cwd === path.join(root, 'web'));
  assert.ok(npmWeb);
  const build = calls.find(call => call.args.join(' ') === 'run build:web');
  assert.ok(build);
  assert.equal(calls.filter(call => call.args[0] === 'ci').length, 2);
});

test('web updater can finish without automatic restart', async () => {
  const root = tempRepo();
  const run = async (command, args) => {
    const key = [command, ...args].join(' ');
    if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
    if (key === 'git status --porcelain') return '';
    if (key === 'git fetch --no-tags origin main') return '';
    if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0');
    if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
    return '';
  };
  let restarted = 0;
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    run,
    autoRestart: false,
    restart: () => { restarted += 1; },
  });
  updater.startUpgrade();
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'done');
  assert.equal(state.job.message, '升级完成，请手动重启服务');
  assert.equal(restarted, 0);
});

test('web updater guards repository state and unavailable versions', async () => {
  const missingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-web-update-nogit-'));
  const missing = createWebUpdater({ rootDir: missingRoot, currentVersion: '9.4.0', run: async () => '' });
  missing.startUpgrade();
  const missingState = await missing.waitForCompletion();
  assert.equal(missingState.job.status, 'error');
  assert.equal(missingState.job.code, 'UPDATE_NOT_GIT');

  const dirtyRoot = tempRepo();
  const dirty = createWebUpdater({
    rootDir: dirtyRoot,
    currentVersion: '9.4.0',
    run: async (command, args) => {
      if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') return 'main';
      if (args.join(' ') === 'status --porcelain') return ' M web/server.cjs';
      throw new Error('unexpected');
    },
  });
  dirty.startUpgrade();
  const dirtyState = await dirty.waitForCompletion();
  assert.equal(dirtyState.job.status, 'error');
  assert.equal(dirtyState.job.code, 'UPDATE_DIRTY_WORKTREE');

  const sameRoot = tempRepo();
  const same = createWebUpdater({
    rootDir: sameRoot,
    currentVersion: '9.5.0',
    run: async (command, args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --abbrev-ref HEAD') return 'main';
      if (key === 'status --porcelain') return '';
      if (key === 'show FETCH_HEAD:package.json') return packageJson('9.5.0');
      if (key === 'show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
      return '';
    },
  });
  same.startUpgrade();
  const sameState = await same.waitForCompletion();
  assert.equal(sameState.job.status, 'error');
  assert.equal(sameState.job.code, 'UPDATE_NOT_AVAILABLE');
});

test('web updater rejects concurrent upgrades and mismatched web version', async () => {
  const root = tempRepo();
  let release;
  const blocker = new Promise((resolve) => { release = resolve; });
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    run: async (command, args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --abbrev-ref HEAD') { await blocker; return 'main'; }
      throw new Error('unexpected');
    },
  });
  updater.startUpgrade();
  assert.throws(() => updater.startUpgrade(), { code: 'UPDATE_IN_PROGRESS', status: 409 });
  release();
  await updater.waitForCompletion();

  const mismatch = createWebUpdater({
    rootDir: tempRepo(),
    currentVersion: '9.4.0',
    run: async (command, args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --abbrev-ref HEAD') return 'main';
      if (key === 'status --porcelain') return '';
      if (key === 'show FETCH_HEAD:package.json') return packageJson('9.5.0');
      if (key === 'show FETCH_HEAD:web/package.json') return packageJson('9.4.0');
      return '';
    },
  });
  mismatch.startUpgrade();
  const state = await mismatch.waitForCompletion();
  assert.equal(state.job.code, 'UPDATE_VERSION_MISMATCH');
});
