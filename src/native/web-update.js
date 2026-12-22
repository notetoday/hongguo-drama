const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const axios = require('axios');

const DEFAULT_UPDATE_REPO = 'notetoday/hongguo-drama';
const DEFAULT_UPDATE_BRANCH = 'main';
const VERSION_PATTERN = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/;

function updateError(message, code, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

function versionParts(value) {
  const match = VERSION_PATTERN.exec(String(value ?? '').trim());
  if (!match) return null;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3] || 0)];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function normalizeVersion(value) {
  const parts = versionParts(value);
  return parts ? parts.join('.') : '';
}

function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

function normalizeRepo(value) {
  const repo = String(value ?? '').trim();
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? repo : '';
}

function normalizeBranch(value) {
  const branch = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(branch) || branch.includes('..')) return '';
  return branch;
}

function normalizeRemote(value) {
  const remote = String(value ?? '').trim();
  return /^[A-Za-z0-9_.-]{1,80}$/.test(remote) && !remote.startsWith('-') ? remote : '';
}

function resolveUpdateConfig(env = process.env) {
  return {
    repo: normalizeRepo(env.UPDATE_REPO) || DEFAULT_UPDATE_REPO,
    branch: normalizeBranch(env.UPDATE_BRANCH) || DEFAULT_UPDATE_BRANCH,
    remote: normalizeRemote(env.UPDATE_REMOTE) || 'origin',
    token: String(env.UPDATE_TOKEN || env.GITHUB_UPDATE_TOKEN || env.GITHUB_TOKEN || '').trim(),
    autoRestart: env.WEB_UPDATE_AUTO_RESTART !== '0',
  };
}

async function fetchRemotePackage({ repo, branch, token = '', file = 'package.json', get } = {}) {
  const url = `https://api.github.com/repos/${repo}/contents/${file}?ref=${encodeURIComponent(branch)}`;
  const request = get || ((target, config) => axios.get(target, config));
  let response;
  try {
    response = await request(url, {
      timeout: 10000,
      maxContentLength: 1024 * 1024,
      maxRedirects: 0,
      headers: {
        Accept: 'application/vnd.github.raw+json',
        'User-Agent': 'hongguo-reels-web',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch (error) {
    const status = Number(error?.response?.status) || 0;
    if (status === 404) throw updateError('未找到远端更新源或版本文件', 'UPDATE_SOURCE_NOT_FOUND', 502);
    throw updateError('检查更新失败，请检查网络或更新源配置', 'UPDATE_CHECK_FAILED', 502);
  }
  let data = response?.data;
  try {
    if (Buffer.isBuffer(data)) data = data.toString('utf8');
    if (typeof data === 'string') data = JSON.parse(data);
  } catch {
    throw updateError('远端版本文件格式无效', 'UPDATE_SOURCE_INVALID', 502);
  }
  return data;
}

function parseRemotePackageJson(raw, label) {
  try {
    return JSON.parse(String(raw || ''));
  } catch {
    throw updateError(`远端${label}格式无效`, 'UPDATE_SOURCE_INVALID', 502);
  }
}

function assertManifestConsistency(pkg, lock, packageLabel, lockLabel) {
  const pkgName = String(pkg?.name || '').trim();
  const pkgVersion = normalizeVersion(pkg?.version);
  if (!pkgName || !pkgVersion) {
    throw updateError(`远端 ${packageLabel} 名称或版本无效`, 'UPDATE_SOURCE_INVALID', 502);
  }
  const lockName = String(lock?.name || '').trim();
  const lockRoot = lock?.packages && typeof lock.packages === 'object' ? lock.packages[''] : null;
  const lockRootName = String(lockRoot?.name || '').trim();
  const lockVersion = normalizeVersion(lock?.version);
  const lockRootVersion = normalizeVersion(lockRoot?.version);
  if (!lockVersion || !lockRootVersion) {
    throw updateError(`远端 ${lockLabel} 版本信息不完整`, 'UPDATE_SOURCE_INCONSISTENT', 502);
  }
  if (lockVersion !== pkgVersion || lockRootVersion !== pkgVersion) {
    throw updateError(`远端 ${packageLabel} 与 ${lockLabel} 版本不一致`, 'UPDATE_SOURCE_INCONSISTENT', 502);
  }
  if ((lockName && lockName !== pkgName) || (lockRootName && lockRootName !== pkgName)) {
    throw updateError(`远端 ${packageLabel} 与 ${lockLabel} 名称不一致`, 'UPDATE_SOURCE_INCONSISTENT', 502);
  }
}

async function checkForUpdate({ currentVersion, repo, branch, token = '', get, now = Date.now } = {}) {
  const current = normalizeVersion(currentVersion);
  if (!current) throw updateError('当前版本号无效', 'UPDATE_VERSION_INVALID', 500);
  const pkg = await fetchRemotePackage({ repo, branch, token, file: 'web/package.json', get });
  const latest = normalizeVersion(pkg?.version);
  if (!latest) throw updateError('远端版本号无效', 'UPDATE_SOURCE_INVALID', 502);
  const lock = await fetchRemotePackage({ repo, branch, token, file: 'web/package-lock.json', get });
  assertManifestConsistency(pkg, lock, 'web/package.json', 'web/package-lock.json');
  return {
    currentVersion: current,
    latestVersion: latest,
    updateAvailable: compareVersions(latest, current) > 0,
    checkedAt: now(),
    repo,
    branch,
  };
}


const PROTECTED_UPDATE_PATHS = [
  '.git',
  'node_modules',
  'web/node_modules',
  'web/.data',
  'web/.cache',
  'web/dist',
  '.cache',
  'data',
  'downloads',
  'logs',
  'outputs',
  'config.json',
  'settings.json',
  'data.json',
];

function isProtectedUpdatePath(relativePath) {
  const normalized = String(relativePath || '').split(path.sep).join('/').replace(/^\/+/, '');
  if (!normalized) return true;
  const base = normalized.split('/').pop() || '';
  if (base === '.env' || base.startsWith('.env.')) return true;
  return PROTECTED_UPDATE_PATHS.some((entry) => normalized === entry || normalized.startsWith(`${entry}/`));
}

function copyUpdateTree(sourceRoot, targetRoot, relativePath = '') {
  const sourceDir = relativePath ? path.join(sourceRoot, relativePath) : sourceRoot;
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const relative = relativePath ? path.join(relativePath, entry.name) : entry.name;
    if (isProtectedUpdatePath(relative)) continue;
    const source = path.join(sourceRoot, relative);
    const target = path.join(targetRoot, relative);
    if (entry.isDirectory()) {
      fs.mkdirSync(target, { recursive: true });
      copyUpdateTree(sourceRoot, targetRoot, relative);
      continue;
    }
    if (!entry.isFile()) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.update-${process.pid}-${Date.now()}`;
    fs.copyFileSync(source, temp);
    try {
      const mode = fs.statSync(source).mode & 0o777;
      fs.chmodSync(temp, mode);
    } catch {}
    fs.renameSync(temp, target);
  }
}

async function downloadUpdateArchive({ repo, branch, token = '' }) {
  const url = `https://api.github.com/repos/${repo}/tarball/${encodeURIComponent(branch)}`;
  let response;
  try {
    response = await axios.get(url, {
      timeout: 60000,
      responseType: 'arraybuffer',
      maxContentLength: 256 * 1024 * 1024,
      maxRedirects: 5,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'hongguo-reels-web',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch (error) {
    const status = Number(error?.response?.status) || 0;
    if (status === 404) throw updateError('未找到远端更新包或分支', 'UPDATE_SOURCE_NOT_FOUND', 502);
    throw updateError('下载远端更新包失败，请检查网络或更新源配置', 'UPDATE_DOWNLOAD_FAILED', 502);
  }
  const data = response?.data;
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
  if (!buffer.length) throw updateError('远端更新包为空', 'UPDATE_SOURCE_INVALID', 502);
  return buffer;
}

function defaultRun(command, args, { cwd, timeout = 120000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      cwd,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        ...env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_ASKPASS: 'echo',
        NPM_CONFIG_UPDATE_NOTIFIER: 'false',
      },
    }, (error, stdout, stderr) => {
      if (error) {
        const failure = updateError(`命令执行失败：${command}`, error.killed ? 'UPDATE_COMMAND_TIMEOUT' : 'UPDATE_COMMAND_FAILED', 502);
        failure.exitCode = typeof error.code === 'number' ? error.code : 0;
        failure.stderr = String(stderr || '').slice(-2000);
        reject(failure);
        return;
      }
      resolve(String(stdout || '').trim());
    });
  });
}

function createWebUpdater({
  rootDir,
  currentVersion,
  upstreamVersion = '',
  repo = DEFAULT_UPDATE_REPO,
  branch = DEFAULT_UPDATE_BRANCH,
  remote = 'origin',
  token = '',
  autoRestart = true,
  run = defaultRun,
  get,
  download = downloadUpdateArchive,
  extract,
  now = Date.now,
  restart = () => {},
  schedule = (callback, delay) => setTimeout(callback, delay),
  onComplete = () => {},
} = {}) {
  const root = path.resolve(rootDir || path.join(__dirname, '..', '..'));
  const current = normalizeVersion(currentVersion);
  let lastCheck = null;
  let activePromise = null;
  let job = {
    status: 'idle',
    code: '',
    step: '',
    message: '',
    error: '',
    latestVersion: '',
    startedAt: 0,
    finishedAt: 0,
  };

  function gitSupported() {
    return fs.existsSync(path.join(root, '.git'));
  }

  function snapshot() {
    return {
      currentVersion: current,
      upstreamVersion: normalizeVersion(upstreamVersion) || String(upstreamVersion || ''),
      repo,
      branch,
      remote,
      autoRestart,
      gitSupported: gitSupported(),
      check: lastCheck ? { ...lastCheck } : null,
      job: { ...job },
    };
  }

  function notifyComplete(payload) {
    try {
      onComplete(payload);
    } catch (error) {
      console.warn(`[update] 记录升级结果失败：${String(error?.message || error).slice(0, 120)}`);
    }
  }

  async function check() {
    const result = await checkForUpdate({ currentVersion: current, repo, branch, token, get, now });
    lastCheck = result;
    return result;
  }

  async function runStep(command, args, { cwd = root, timeout = 120000, code, message, env }) {
    try {
      return await run(command, args, env ? { cwd, timeout, env } : { cwd, timeout });
    } catch {
      throw updateError(message || '升级命令执行失败', code || 'UPDATE_COMMAND_FAILED', 502);
    }
  }

  async function extractUpdateArchive(buffer, tempDir) {
    if (extract) return extract(buffer, tempDir);
    const archivePath = path.join(tempDir, 'update.tar.gz');
    await fs.promises.writeFile(archivePath, buffer);
    await runStep('tar', ['-xzf', archivePath, '-C', tempDir], {
      timeout: 60000,
      code: 'UPDATE_EXTRACT_FAILED',
      message: '解压远端更新包失败',
    });
    try { fs.rmSync(archivePath, { force: true }); } catch {}
    const directories = fs.readdirSync(tempDir, { withFileTypes: true }).filter(entry => entry.isDirectory());
    if (directories.length !== 1) throw updateError('远端更新包结构无效', 'UPDATE_SOURCE_INVALID', 502);
    return path.join(tempDir, directories[0].name);
  }

  function readExtractedPackage(sourceRoot, relative, label) {
    let raw;
    try {
      raw = fs.readFileSync(path.join(sourceRoot, relative), 'utf8');
    } catch {
      throw updateError(`无法读取远端${label}`, 'UPDATE_SOURCE_INVALID', 502);
    }
    return parseRemotePackageJson(raw, label);
  }

  async function installDependenciesAndBuild() {
    job.step = '安装项目依赖';
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    await runStep(npm, ['ci', '--no-audit', '--no-fund'], {
      timeout: 300000,
      code: 'UPDATE_INSTALL_FAILED',
      message: '项目依赖安装失败',
    });

    job.step = '安装前端依赖';
    await runStep(npm, ['ci', '--no-audit', '--no-fund'], {
      cwd: path.join(root, 'web'),
      timeout: 300000,
      code: 'UPDATE_INSTALL_FAILED',
      message: '前端依赖安装失败',
    });

    job.step = '构建前端';
    const webRoot = path.join(root, 'web');
    const cacheRoot = path.join(webRoot, '.cache');
    const buildToken = `${process.pid}-${Date.now()}`;
    const stagingDir = path.join(cacheRoot, `dist-update-${buildToken}`);
    const backupDir = path.join(cacheRoot, `dist-backup-${buildToken}`);
    const distDir = path.join(webRoot, 'dist');
    fs.mkdirSync(stagingDir, { recursive: true });
    try {
      await runStep(npm, ['run', 'build:web'], {
        timeout: 300000,
        code: 'UPDATE_BUILD_FAILED',
        message: '前端构建失败',
        env: { WEB_BUILD_OUT_DIR: stagingDir },
      });
      if (!fs.existsSync(path.join(stagingDir, 'index.html'))) {
        throw updateError('前端构建产物不完整', 'UPDATE_BUILD_FAILED', 502);
      }
      let movedOld = false;
      try {
        if (fs.existsSync(distDir)) {
          fs.renameSync(distDir, backupDir);
          movedOld = true;
        }
        fs.renameSync(stagingDir, distDir);
      } catch {
        if (movedOld && !fs.existsSync(distDir)) {
          try { fs.renameSync(backupDir, distDir); } catch {}
        }
        throw updateError('替换前端构建产物失败', 'UPDATE_BUILD_FAILED', 502);
      }
      if (movedOld) {
        try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
      }
    } finally {
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    }
  }

  function finishUpgrade(latest) {
    if (autoRestart) {
      job.status = 'restarting';
      job.step = '重启服务';
      job.message = '升级完成，服务正在重启';
      job.finishedAt = now();
      notifyComplete({ ok: true, job: { ...job }, latestVersion: latest, restarting: true });
      schedule(() => {
        try {
          restart();
        } catch (error) {
          console.warn(`[update] 重启服务失败：${String(error?.message || error).slice(0, 120)}`);
        }
      }, 1200);
      return;
    }

    job.status = 'done';
    job.step = '升级完成';
    job.message = '升级完成，请手动重启服务';
    job.finishedAt = now();
    notifyComplete({ ok: true, job: { ...job }, latestVersion: latest, restarting: false });
  }

  async function performGitUpgrade() {
    job.step = '检查本地仓库';
    const branchName = await runStep('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      code: 'UPDATE_BRANCH_FAILED',
      message: '无法读取当前 Git 分支',
    });
    if (branchName !== branch) {
      throw updateError(`当前分支为 ${branchName || '未知'}，请切换到 ${branch} 分支后再升级`, 'UPDATE_BRANCH_MISMATCH', 409);
    }
    const dirty = await runStep('git', ['-c', 'core.filemode=true', 'status', '--porcelain'], {
      code: 'UPDATE_STATUS_FAILED',
      message: '无法检查工作区状态',
    });
    if (dirty) {
      throw updateError('工作区存在未提交改动，请先处理后再升级', 'UPDATE_DIRTY_WORKTREE', 409);
    }

    job.step = '拉取远端更新';
    await runStep('git', ['fetch', '--no-tags', remote, branch], {
      timeout: 120000,
      code: 'UPDATE_FETCH_FAILED',
      message: '拉取远端更新失败，请检查网络或 Git 凭据',
    });

    job.step = '校验远端版本';
    const webPackageRaw = await runStep('git', ['show', 'FETCH_HEAD:web/package.json'], {
      code: 'UPDATE_SOURCE_INVALID',
      message: '无法读取远端 Web 版本文件',
    });
    const webPackage = parseRemotePackageJson(webPackageRaw, ' Web 版本文件');
    const latest = normalizeVersion(webPackage?.version);
    if (!latest) throw updateError('远端版本号无效', 'UPDATE_SOURCE_INVALID', 502);
    if (compareVersions(latest, current) <= 0) {
      lastCheck = {
        currentVersion: current,
        latestVersion: latest,
        updateAvailable: false,
        checkedAt: now(),
        repo,
        branch,
      };
      throw updateError('当前已是最新版本', 'UPDATE_NOT_AVAILABLE', 409);
    }
    job.latestVersion = latest;
    lastCheck = {
      currentVersion: current,
      latestVersion: latest,
      updateAvailable: true,
      checkedAt: now(),
      repo,
      branch,
    };

    job.step = '校验更新文件一致性';
    const webLockRaw = await runStep('git', ['show', 'FETCH_HEAD:web/package-lock.json'], {
      code: 'UPDATE_SOURCE_INVALID',
      message: '无法读取远端 Web 依赖锁文件',
    });
    const rootPackageRaw = await runStep('git', ['show', 'FETCH_HEAD:package.json'], {
      code: 'UPDATE_SOURCE_INVALID',
      message: '无法读取远端项目版本文件',
    });
    const rootLockRaw = await runStep('git', ['show', 'FETCH_HEAD:package-lock.json'], {
      code: 'UPDATE_SOURCE_INVALID',
      message: '无法读取远端项目依赖锁文件',
    });
    const webLock = parseRemotePackageJson(webLockRaw, ' Web 依赖锁文件');
    const rootPackage = parseRemotePackageJson(rootPackageRaw, '项目版本文件');
    const rootLock = parseRemotePackageJson(rootLockRaw, '项目依赖锁文件');
    assertManifestConsistency(webPackage, webLock, 'web/package.json', 'web/package-lock.json');
    assertManifestConsistency(rootPackage, rootLock, 'package.json', 'package-lock.json');

    job.step = '合并远端代码';
    await runStep('git', ['merge', '--ff-only', 'FETCH_HEAD'], {
      timeout: 60000,
      code: 'UPDATE_MERGE_FAILED',
      message: '无法快进合并远端更新，请手动检查本地分支状态',
    });

    job.step = '校验合并后文件';
    const mergedDirty = await runStep('git', ['-c', 'core.filemode=true', 'status', '--porcelain'], {
      code: 'UPDATE_STATUS_FAILED',
      message: '无法检查合并后工作区文件',
    });
    if (mergedDirty) {
      throw updateError('合并后工作区文件与远端更新不一致，请手动检查', 'UPDATE_WORKTREE_INCONSISTENT', 409);
    }

    await installDependenciesAndBuild();

    job.step = '校验构建后文件';
    const builtDirty = await runStep('git', ['-c', 'core.filemode=true', 'status', '--porcelain'], {
      code: 'UPDATE_STATUS_FAILED',
      message: '无法检查构建后工作区文件',
    });
    if (builtDirty) {
      throw updateError('构建后工作区文件发生变更，请手动检查', 'UPDATE_WORKTREE_INCONSISTENT', 409);
    }

    finishUpgrade(latest);
  }

  async function performArchiveUpgrade() {
    job.step = '下载远端更新';
    let archive;
    try {
      archive = await download({ repo, branch, token });
    } catch (error) {
      if (error?.code) throw error;
      throw updateError('下载远端更新包失败，请检查网络或更新源配置', 'UPDATE_DOWNLOAD_FAILED', 502);
    }
    if (!Buffer.isBuffer(archive) || !archive.length) {
      throw updateError('远端更新包为空', 'UPDATE_SOURCE_INVALID', 502);
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-web-update-'));
    let latest = '';
    try {
      job.step = '解压并校验远端版本';
      let sourceRoot;
      try {
        sourceRoot = await extractUpdateArchive(archive, tempDir);
      } catch (error) {
        if (error?.code) throw error;
        throw updateError('解压远端更新包失败', 'UPDATE_EXTRACT_FAILED', 502);
      }
      const webPackage = readExtractedPackage(sourceRoot, 'web/package.json', ' Web 版本文件');
      latest = normalizeVersion(webPackage?.version);
      if (!latest) throw updateError('远端版本号无效', 'UPDATE_SOURCE_INVALID', 502);
      if (compareVersions(latest, current) <= 0) {
        lastCheck = {
          currentVersion: current,
          latestVersion: latest,
          updateAvailable: false,
          checkedAt: now(),
          repo,
          branch,
        };
        throw updateError('当前已是最新版本', 'UPDATE_NOT_AVAILABLE', 409);
      }
      job.latestVersion = latest;
      lastCheck = {
        currentVersion: current,
        latestVersion: latest,
        updateAvailable: true,
        checkedAt: now(),
        repo,
        branch,
      };

      job.step = '校验更新文件一致性';
      const webLock = readExtractedPackage(sourceRoot, 'web/package-lock.json', ' Web 依赖锁文件');
      const rootPackage = readExtractedPackage(sourceRoot, 'package.json', '项目版本文件');
      const rootLock = readExtractedPackage(sourceRoot, 'package-lock.json', '项目依赖锁文件');
      assertManifestConsistency(webPackage, webLock, 'web/package.json', 'web/package-lock.json');
      assertManifestConsistency(rootPackage, rootLock, 'package.json', 'package-lock.json');

      job.step = '同步远端代码';
      try {
        copyUpdateTree(sourceRoot, root);
      } catch {
        throw updateError('同步远端更新文件失败，请检查目录写入权限', 'UPDATE_SYNC_FAILED', 502);
      }
      const applied = readExtractedPackage(root, 'web/package.json', ' Web 版本文件');
      if (normalizeVersion(applied?.version) !== latest) {
        throw updateError('同步后 Web 版本校验失败', 'UPDATE_SYNC_FAILED', 502);
      }
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }

    await installDependenciesAndBuild();
    finishUpgrade(latest);
  }

  async function performUpgrade() {
    if (!gitSupported()) return performArchiveUpgrade();
    return performGitUpgrade();
  }

  function startUpgrade() {
    if (job.status === 'running' || job.status === 'restarting') {
      throw updateError('更新正在进行中，请稍候', 'UPDATE_IN_PROGRESS', 409);
    }
    job = {
      status: 'running',
      code: '',
      step: '准备升级',
      message: '',
      error: '',
      latestVersion: '',
      startedAt: now(),
      finishedAt: 0,
    };
    activePromise = performUpgrade().catch((error) => {
      const message = String(error?.message || '升级失败').replace(/https?:\/\/\S+/gi, '[地址]').slice(0, 240);
      job.status = 'error';
      job.code = error?.code || 'UPDATE_FAILED';
      job.step = '升级失败';
      job.error = message;
      job.finishedAt = now();
      notifyComplete({ ok: false, job: { ...job }, latestVersion: job.latestVersion, error: message });
    });
    return snapshot();
  }

  async function waitForCompletion() {
    if (activePromise) await activePromise;
    return snapshot();
  }

  function failRestart(message) {
    if (job.status !== 'restarting') return;
    const text = String(message || '新服务启动失败').replace(/https?:\/\/\S+/gi, '[地址]').slice(0, 240);
    job.status = 'error';
    job.code = 'UPDATE_RESTART_FAILED';
    job.step = '重启失败';
    job.error = text;
    job.finishedAt = now();
    notifyComplete({ ok: false, job: { ...job }, latestVersion: job.latestVersion, error: text });
  }

  return {
    check,
    startUpgrade,
    waitForCompletion,
    failRestart,
    getState: snapshot,
    get gitSupported() {
      return gitSupported();
    },
  };
}

module.exports = {
  DEFAULT_UPDATE_REPO,
  DEFAULT_UPDATE_BRANCH,
  versionParts,
  normalizeVersion,
  compareVersions,
  resolveUpdateConfig,
  fetchRemotePackage,
  checkForUpdate,
  createWebUpdater,
};
