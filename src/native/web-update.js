const fs = require('node:fs');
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

async function checkForUpdate({ currentVersion, repo, branch, token = '', get, now = Date.now } = {}) {
  const current = normalizeVersion(currentVersion);
  if (!current) throw updateError('当前版本号无效', 'UPDATE_VERSION_INVALID', 500);
  const pkg = await fetchRemotePackage({ repo, branch, token, file: 'package.json', get });
  const latest = normalizeVersion(pkg?.version);
  if (!latest) throw updateError('远端版本号无效', 'UPDATE_SOURCE_INVALID', 502);
  return {
    currentVersion: current,
    latestVersion: latest,
    updateAvailable: compareVersions(latest, current) > 0,
    checkedAt: now(),
    repo,
    branch,
  };
}

function defaultRun(command, args, { cwd, timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      cwd,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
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
  repo = DEFAULT_UPDATE_REPO,
  branch = DEFAULT_UPDATE_BRANCH,
  remote = 'origin',
  token = '',
  autoRestart = true,
  run = defaultRun,
  get,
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

  async function runStep(command, args, { cwd = root, timeout = 120000, code, message }) {
    try {
      return await run(command, args, { cwd, timeout });
    } catch {
      throw updateError(message || '升级命令执行失败', code || 'UPDATE_COMMAND_FAILED', 502);
    }
  }

  async function performUpgrade() {
    if (!gitSupported()) {
      throw updateError('当前部署不是 Git 仓库，无法在线升级，请手动更新', 'UPDATE_NOT_GIT', 409);
    }
    job.step = '检查本地仓库';
    const branchName = await runStep('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      code: 'UPDATE_BRANCH_FAILED',
      message: '无法读取当前 Git 分支',
    });
    if (branchName !== branch) {
      throw updateError(`当前分支为 ${branchName || '未知'}，请切换到 ${branch} 分支后再升级`, 'UPDATE_BRANCH_MISMATCH', 409);
    }
    const dirty = await runStep('git', ['status', '--porcelain'], {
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
    const rootPackageRaw = await runStep('git', ['show', 'FETCH_HEAD:package.json'], {
      code: 'UPDATE_SOURCE_INVALID',
      message: '无法读取远端版本文件',
    });
    const webPackageRaw = await runStep('git', ['show', 'FETCH_HEAD:web/package.json'], {
      code: 'UPDATE_SOURCE_INVALID',
      message: '无法读取远端 Web 版本文件',
    });
    let rootPackage;
    let webPackage;
    try {
      rootPackage = JSON.parse(rootPackageRaw);
      webPackage = JSON.parse(webPackageRaw);
    } catch {
      throw updateError('远端版本文件格式无效', 'UPDATE_SOURCE_INVALID', 502);
    }
    const latest = normalizeVersion(rootPackage?.version);
    if (!latest) throw updateError('远端版本号无效', 'UPDATE_SOURCE_INVALID', 502);
    if (normalizeVersion(webPackage?.version) !== latest) {
      throw updateError('远端前后端版本号不一致，已取消升级', 'UPDATE_VERSION_MISMATCH', 502);
    }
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

    job.step = '合并远端代码';
    await runStep('git', ['merge', '--ff-only', 'FETCH_HEAD'], {
      timeout: 60000,
      code: 'UPDATE_MERGE_FAILED',
      message: '无法快进合并远端更新，请手动检查本地分支状态',
    });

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
    await runStep(npm, ['run', 'build:web'], {
      timeout: 300000,
      code: 'UPDATE_BUILD_FAILED',
      message: '前端构建失败',
    });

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

  return {
    check,
    startUpgrade,
    waitForCompletion,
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
