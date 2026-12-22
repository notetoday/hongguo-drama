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

const WEB_NAME = 'hongguo-reels-web';
const ROOT_NAME = 'hongguo-drama-web';
const STATUS_CMD = 'git -c core.filemode=true status --porcelain';

function packageJson(version, name = WEB_NAME) {
  return JSON.stringify({ name, version });
}

function lockJson(version, name = WEB_NAME) {
  return JSON.stringify({ name, version, lockfileVersion: 3, packages: { '': { name, version } } });
}

function remoteGet(packageVersion, lockVersion = packageVersion, packageName = WEB_NAME, lockName = packageName) {
  return async (url) => {
    if (url.includes('package-lock.json')) return { data: lockJson(lockVersion, lockName) };
    return { data: packageJson(packageVersion, packageName) };
  };
}


function writeRemoteTree(targetDir, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(targetDir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

function remoteArchiveFiles(version) {
  return {
    'package.json': packageJson(version, ROOT_NAME),
    'package-lock.json': lockJson(version, ROOT_NAME),
    'web/package.json': packageJson(version),
    'web/package-lock.json': lockJson(version),
    'web/server.cjs': `// remote ${version}\n`,
  };
}

function archiveExtractor(files) {
  return async (buffer, targetDir) => {
    assert.equal(buffer.toString(), 'archive');
    const sourceRoot = path.join(targetDir, 'owner-repo-main');
    writeRemoteTree(sourceRoot, files);
    return sourceRoot;
  };
}


function writeBuildOutput(options) {
  const dir = options?.env?.WEB_BUILD_OUT_DIR;
  assert.ok(dir, 'build output dir should be provided');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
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

test('checkForUpdate fetches remote web/package.json and compares versions', async () => {
  const calls = [];
  const get = async (url, config) => {
    calls.push({ url, config });
    if (url.includes('package-lock.json')) return { data: lockJson('9.5.0') };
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
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.github.com/repos/owner/repo/contents/web/package.json?ref=main');
  assert.equal(calls[0].config.headers.Authorization, 'Bearer secret-token');
  assert.equal(calls[0].config.headers.Accept, 'application/vnd.github.raw+json');
  assert.equal(calls[1].url, 'https://api.github.com/repos/owner/repo/contents/web/package-lock.json?ref=main');
  assert.equal(calls[1].config.headers.Authorization, 'Bearer secret-token');

  const current = await checkForUpdate({
    currentVersion: '9.5.0',
    repo: 'owner/repo',
    branch: 'main',
    get: remoteGet('9.5.0'),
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
  await assert.rejects(checkForUpdate({
    currentVersion: '9.4.0',
    repo: 'owner/repo',
    branch: 'main',
    get: remoteGet('9.5.0', '9.5.1'),
  }), { code: 'UPDATE_SOURCE_INCONSISTENT', status: 502 });
  await assert.rejects(checkForUpdate({
    currentVersion: '9.4.0',
    repo: 'owner/repo',
    branch: 'main',
    get: remoteGet('9.5.0', '9.5.0', WEB_NAME, 'other-name'),
  }), { code: 'UPDATE_SOURCE_INCONSISTENT', status: 502 });
});

test('web updater pulls, installs, builds and schedules restart', async () => {
  const root = tempRepo();
  fs.mkdirSync(path.join(root, 'web', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'web', 'dist', 'index.html'), 'old-build');
  const calls = [];
  const completions = [];
  let restarted = 0;
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    const key = [command, ...args].join(' ');
    if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
    if (key === STATUS_CMD) return '';
    if (key === 'git fetch --no-tags origin main') return '';
    if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
    if (key === 'git show FETCH_HEAD:web/package-lock.json') return lockJson('9.5.0');
    if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0', ROOT_NAME);
    if (key === 'git show FETCH_HEAD:package-lock.json') return lockJson('9.5.0', ROOT_NAME);
    if (key === 'git merge --ff-only FETCH_HEAD') return '';
    if (key === 'npm ci --no-audit --no-fund') return '';
    if (key === 'npm run build:web') { writeBuildOutput(options); return ''; }
    throw new Error(`unexpected command ${key}`);
  };
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    upstreamVersion: '9.5.0',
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
  assert.equal(state.upstreamVersion, '9.5.0');
  assert.equal(state.currentVersion, '9.4.0');
  assert.equal(restarted, 1);
  assert.equal(completions.length, 1);
  assert.equal(completions[0].ok, true);
  assert.equal(completions[0].restarting, true);
  updater.failRestart('新服务启动失败');
  const failed = updater.getState();
  assert.equal(failed.job.status, 'error');
  assert.equal(failed.job.code, 'UPDATE_RESTART_FAILED');
  assert.equal(failed.job.step, '重启失败');
  assert.equal(failed.job.error, '新服务启动失败');
  assert.equal(completions.length, 2);
  assert.equal(completions[1].ok, false);
  const npmWeb = calls.find(call => call.command === 'npm' && call.args[0] === 'ci' && call.options.cwd === path.join(root, 'web'));
  assert.ok(npmWeb);
  const build = calls.find(call => call.args.join(' ') === 'run build:web');
  assert.ok(build);
  assert.equal(calls.filter(call => call.args[0] === 'ci').length, 2);
  assert.equal(calls.filter(call => [call.command, ...call.args].join(' ') === STATUS_CMD).length, 3);
  assert.ok(calls.some(call => [call.command, ...call.args].join(' ') === 'git show FETCH_HEAD:web/package-lock.json'));
  assert.ok(calls.some(call => [call.command, ...call.args].join(' ') === 'git show FETCH_HEAD:package-lock.json'));
  assert.equal(fs.readFileSync(path.join(root, 'web', 'dist', 'index.html'), 'utf8'), '<html></html>');
  assert.ok(!fs.readdirSync(path.join(root, 'web', '.cache')).some(name => name.startsWith('dist-')));
});

test('web updater can finish without automatic restart', async () => {
  const root = tempRepo();
  const run = async (command, args, options) => {
    const key = [command, ...args].join(' ');
    if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
    if (key === STATUS_CMD) return '';
    if (key === 'git fetch --no-tags origin main') return '';
    if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
    if (key === 'git show FETCH_HEAD:web/package-lock.json') return lockJson('9.5.0');
    if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0', ROOT_NAME);
    if (key === 'git show FETCH_HEAD:package-lock.json') return lockJson('9.5.0', ROOT_NAME);
    if (key === 'npm run build:web') writeBuildOutput(options);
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
  const dirtyRoot = tempRepo();
  const dirty = createWebUpdater({
    rootDir: dirtyRoot,
    currentVersion: '9.4.0',
    run: async (command, args) => {
      if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') return 'main';
      if ([command, ...args].join(' ') === STATUS_CMD) return ' M web/server.cjs';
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
      if (key === '-c core.filemode=true status --porcelain') return '';
      if (key === 'show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
      return '';
    },
  });
  same.startUpgrade();
  const sameState = await same.waitForCompletion();
  assert.equal(sameState.job.status, 'error');
  assert.equal(sameState.job.code, 'UPDATE_NOT_AVAILABLE');
});

test('web updater rejects concurrent upgrades and only compares web version', async () => {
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

  const sameWeb = createWebUpdater({
    rootDir: tempRepo(),
    currentVersion: '9.5.0',
    upstreamVersion: '9.4.0',
    run: async (command, args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --abbrev-ref HEAD') return 'main';
      if (key === '-c core.filemode=true status --porcelain') return '';
      if (key === 'show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
      return '';
    },
  });
  sameWeb.startUpgrade();
  const state = await sameWeb.waitForCompletion();
  assert.equal(state.job.status, 'error');
  assert.equal(state.job.code, 'UPDATE_NOT_AVAILABLE');
});

test('web updater rejects inconsistent remote manifest and lock files', async () => {
  const calls = [];
  const updater = createWebUpdater({
    rootDir: tempRepo(),
    currentVersion: '9.4.0',
    run: async (command, args) => {
      const key = [command, ...args].join(' ');
      calls.push(key);
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
      if (key === STATUS_CMD) return '';
      if (key === 'git fetch --no-tags origin main') return '';
      if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
      if (key === 'git show FETCH_HEAD:web/package-lock.json') return lockJson('9.5.0');
      if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0', ROOT_NAME);
      if (key === 'git show FETCH_HEAD:package-lock.json') return lockJson('9.4.9', ROOT_NAME);
      throw new Error(`unexpected command ${key}`);
    },
  });
  updater.startUpgrade();
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'error');
  assert.equal(state.job.code, 'UPDATE_SOURCE_INCONSISTENT');
  assert.ok(!calls.includes('git merge --ff-only FETCH_HEAD'));
  assert.ok(!calls.some(call => call.startsWith('npm ')));
});

test('web updater rejects dirty worktree after merge and build', async () => {
  const mergedCalls = [];
  const merged = createWebUpdater({
    rootDir: tempRepo(),
    currentVersion: '9.4.0',
    run: async (command, args) => {
      const key = [command, ...args].join(' ');
      mergedCalls.push(key);
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
      if (key === STATUS_CMD) return mergedCalls.includes('git merge --ff-only FETCH_HEAD') ? ' M web/server.cjs' : '';
      if (key === 'git fetch --no-tags origin main') return '';
      if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
      if (key === 'git show FETCH_HEAD:web/package-lock.json') return lockJson('9.5.0');
      if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0', ROOT_NAME);
      if (key === 'git show FETCH_HEAD:package-lock.json') return lockJson('9.5.0', ROOT_NAME);
      if (key === 'git merge --ff-only FETCH_HEAD') return '';
      throw new Error(`unexpected command ${key}`);
    },
  });
  merged.startUpgrade();
  const mergedState = await merged.waitForCompletion();
  assert.equal(mergedState.job.status, 'error');
  assert.equal(mergedState.job.code, 'UPDATE_WORKTREE_INCONSISTENT');
  assert.ok(!mergedCalls.some(call => call.startsWith('npm ')));

  const builtCalls = [];
  let statusCount = 0;
  let restarted = 0;
  const built = createWebUpdater({
    rootDir: tempRepo(),
    currentVersion: '9.4.0',
    run: async (command, args, options) => {
      const key = [command, ...args].join(' ');
      builtCalls.push(key);
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
      if (key === STATUS_CMD) {
        statusCount += 1;
        return statusCount === 3 ? '?? dist/' : '';
      }
      if (key === 'git fetch --no-tags origin main') return '';
      if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
      if (key === 'git show FETCH_HEAD:web/package-lock.json') return lockJson('9.5.0');
      if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0', ROOT_NAME);
      if (key === 'git show FETCH_HEAD:package-lock.json') return lockJson('9.5.0', ROOT_NAME);
      if (key === 'git merge --ff-only FETCH_HEAD') return '';
      if (key === 'npm run build:web') writeBuildOutput(options);
      return '';
    },
    restart: () => { restarted += 1; },
  });
  built.startUpgrade();
  const builtState = await built.waitForCompletion();
  assert.equal(builtState.job.status, 'error');
  assert.equal(builtState.job.code, 'UPDATE_WORKTREE_INCONSISTENT');
  assert.ok(builtCalls.includes('npm run build:web'));
  assert.equal(restarted, 0);
});

test('web updater upgrades non-git deployment from archive and preserves local data', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-web-update-archive-'));
  fs.mkdirSync(path.join(root, 'web', '.data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'web', '.data', 'keep.txt'), 'local-data');
  fs.writeFileSync(path.join(root, 'web', '.env'), 'LOCAL=1');
  const calls = [];
  const completions = [];
  let restarted = 0;
  const files = remoteArchiveFiles('9.5.0');
  files['web/.data/keep.txt'] = 'remote-data';
  files['web/.env'] = 'REMOTE=1';
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    repo: 'owner/repo',
    branch: 'main',
    token: 'secret-token',
    download: async ({ repo, branch, token }) => {
      assert.equal(repo, 'owner/repo');
      assert.equal(branch, 'main');
      assert.equal(token, 'secret-token');
      return Buffer.from('archive');
    },
    extract: archiveExtractor(files),
    run: async (command, args, options) => {
      calls.push({ command, args, options });
      const key = [command, ...args].join(' ');
      if (key === 'npm ci --no-audit --no-fund') return '';
      if (key === 'npm run build:web') { writeBuildOutput(options); return ''; }
      throw new Error(`unexpected command ${key}`);
    },
    restart: () => { restarted += 1; },
    schedule: (callback) => callback(),
    onComplete: (result) => completions.push(result),
  });
  assert.equal(updater.gitSupported, false);
  updater.startUpgrade();
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'restarting');
  assert.equal(state.job.latestVersion, '9.5.0');
  assert.equal(state.check.updateAvailable, true);
  assert.equal(restarted, 1);
  assert.equal(completions.length, 1);
  assert.equal(completions[0].ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'web', 'server.cjs'), 'utf8'), '// remote 9.5.0\n');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'web', 'package.json'), 'utf8')).version, '9.5.0');
  assert.equal(fs.readFileSync(path.join(root, 'web', '.data', 'keep.txt'), 'utf8'), 'local-data');
  assert.equal(fs.readFileSync(path.join(root, 'web', '.env'), 'utf8'), 'LOCAL=1');
  assert.ok(!calls.some(call => call.command === 'git'));
  assert.equal(calls.filter(call => call.command === 'npm' && call.args[0] === 'ci').length, 2);
  assert.ok(calls.some(call => call.command === 'npm' && call.args.join(' ') === 'run build:web'));
});

test('web updater rejects inconsistent archive manifests before syncing files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-web-update-archive-bad-'));
  const calls = [];
  const files = remoteArchiveFiles('9.5.0');
  files['package-lock.json'] = lockJson('9.4.9', ROOT_NAME);
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    download: async () => Buffer.from('archive'),
    extract: archiveExtractor(files),
    run: async (command, args) => {
      calls.push([command, ...args].join(' '));
      return '';
    },
  });
  updater.startUpgrade();
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'error');
  assert.equal(state.job.code, 'UPDATE_SOURCE_INCONSISTENT');
  assert.ok(!fs.existsSync(path.join(root, 'web', 'server.cjs')));
  assert.ok(!calls.some(call => call.startsWith('npm ')));
});

test('web updater skips archive upgrade when remote version is not newer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-web-update-archive-same-'));
  const calls = [];
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.5.0',
    download: async () => Buffer.from('archive'),
    extract: archiveExtractor(remoteArchiveFiles('9.5.0')),
    run: async (command, args) => {
      calls.push([command, ...args].join(' '));
      return '';
    },
  });
  updater.startUpgrade();
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'error');
  assert.equal(state.job.code, 'UPDATE_NOT_AVAILABLE');
  assert.ok(!fs.existsSync(path.join(root, 'web', 'server.cjs')));
  assert.ok(!calls.some(call => call.startsWith('npm ')));
});

test('web updater reports archive download failures', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-web-update-archive-net-'));
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    download: async () => { throw new Error('network down'); },
    run: async () => '',
  });
  updater.startUpgrade();
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'error');
  assert.equal(state.job.code, 'UPDATE_DOWNLOAD_FAILED');
});

test('web updater keeps existing frontend build when staged build fails', async () => {
  const root = tempRepo();
  fs.mkdirSync(path.join(root, 'web', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'web', 'dist', 'index.html'), 'old-build');
  const updater = createWebUpdater({
    rootDir: root,
    currentVersion: '9.4.0',
    run: async (command, args) => {
      const key = [command, ...args].join(' ');
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'main';
      if (key === STATUS_CMD) return '';
      if (key === 'git fetch --no-tags origin main') return '';
      if (key === 'git show FETCH_HEAD:web/package.json') return packageJson('9.5.0');
      if (key === 'git show FETCH_HEAD:web/package-lock.json') return lockJson('9.5.0');
      if (key === 'git show FETCH_HEAD:package.json') return packageJson('9.5.0', ROOT_NAME);
      if (key === 'git show FETCH_HEAD:package-lock.json') return lockJson('9.5.0', ROOT_NAME);
      if (key === 'git merge --ff-only FETCH_HEAD') return '';
      if (key === 'npm run build:web') throw new Error('build failed');
      return '';
    },
  });
  updater.startUpgrade();
  const state = await updater.waitForCompletion();
  assert.equal(state.job.status, 'error');
  assert.equal(state.job.code, 'UPDATE_BUILD_FAILED');
  assert.equal(fs.readFileSync(path.join(root, 'web', 'dist', 'index.html'), 'utf8'), 'old-build');
  assert.ok(!fs.readdirSync(path.join(root, 'web', '.cache')).some(name => name.startsWith('dist-')));
});
