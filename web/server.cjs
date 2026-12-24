const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const axios = require('axios');

const hongguo = require('../src/native/hongguo');
const catalog = require('../src/native/hongguo-app-catalog');
const { searchApp } = require('../src/native/hongguo-app-search');
const { searchHongguo } = require('../src/native/hongguo-search');
const { rankSearchResults } = require('../src/native/search-relevance');
const { fetchEpisodeComments } = require('../src/native/episode-comments');
const { fetchPublicDetails } = require('../src/native/public-details');
const { fetchSearchSuggest, resolveShareLink } = require('../src/native/discovery-extras');
const { seasonTitle } = require('../src/native/watch-history');
const { isPublicMediaUrl, webMediaRequestOptions } = require('../src/native/web-media-guard');
const { SESSION_COOKIE, SESSION_TTL_MS, createLocalAccountStore } = require('../src/native/local-account');
const { createSiteSettingsStore } = require('../src/native/site-settings');
const { createAdminAuditStore } = require('../src/native/admin-audit');
const { createAdminMetricsStore } = require('../src/native/admin-metrics');
const { createAdminSessionStore } = require('../src/native/admin-sessions');
const { openSqliteDatabase } = require('../src/native/sqlite-store');
const { parseAvatarDataUrl, createGitHubAvatarStorage } = require('../src/native/github-avatar');
const { createSecretBox } = require('../src/native/secret-box');
const { resolveUpdateConfig, createWebUpdater } = require('../src/native/web-update');
const { waitForHandoffChild, cleanupHandoffFiles } = require('../src/native/update-handoff');
const { ensureMediaTools } = require('../src/native/media-tools');
const { transcodeVideoArgs } = require('../src/native/transcode-options');
const { pickReachable, playSourceCandidates, selectPlayCandidate, playHostTarget } = require('../src/native/play-fallback');
const { fetchPlaySourceStaged, DEFAULT_SOURCE_BUDGET_MS } = require('../src/native/play-source-flow');
const { isLockedEpisodeFailure, isRetryableSourceFetchFailure } = require('../src/native/source-failure-policy');
const hongguoAccount = require('./account.cjs');
const UPSTREAM_VERSION = require('../package.json').version;
const WEB_VERSION = require('./package.json').version;
const ROOT_DIR = path.resolve(__dirname, '..');
const UPDATE_CONFIG = resolveUpdateConfig(process.env);
const STARTED_AT = Date.now();

const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '0.0.0.0';
const DIST = path.join(__dirname, 'dist');
const CACHE = process.env.WEB_CACHE_DIR || path.join(__dirname, '.cache');
const DATA_DIR = process.env.WEB_DATA_DIR || path.join(__dirname, '.data');
const DATABASE_FILE = process.env.WEB_DB_PATH || path.join(DATA_DIR, 'hongguo.db');
const db = openSqliteDatabase(DATABASE_FILE);
hongguoAccount.setDatabase(db);
const ADMIN_COOKIE = 'mc_admin';
const ADMIN_SESSION_TTL_MS = Math.max(60 * 1000, Number(process.env.ADMIN_SESSION_TTL_MS) || 12 * 60 * 60 * 1000);
const ADMIN_PASSWORD_FILE = process.env.ADMIN_PASSWORD_FILE || path.join(DATA_DIR, 'admin-password');
const ADMIN_USERNAME_FILE = process.env.ADMIN_USERNAME_FILE || path.join(DATA_DIR, 'admin-username');
const AVATAR_SECRET_KEY_FILE = path.join(DATA_DIR, 'avatar-storage.key');
const ADMIN_USERNAME_PATTERN = /^[A-Za-z0-9_\u4e00-\u9fff]{3,24}$/;

function normalizeAdminUsername(value) {
  return String(value ?? '').trim().normalize('NFKC');
}

function validateAdminUsername(username) {
  if (!ADMIN_USERNAME_PATTERN.test(username)) {
    throw fail('管理员账号名需为 3 至 24 位中文、字母、数字或下划线', 400, 'ADMIN_USERNAME_INVALID');
  }
}

function loadAdminPassword() {
  try {
    const saved = fs.readFileSync(ADMIN_PASSWORD_FILE, 'utf8').trim();
    if (saved.length >= 8) return saved;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[admin] 管理员密码读取失败：${safeMessage(error)}`);
  }
  const configured = String(process.env.ADMIN_PASSWORD || '');
  if (configured.length >= 8) return configured;
  if (configured) console.warn('[admin] ADMIN_PASSWORD 少于 8 位，请通过 /admin 完成首次初始化或修正环境变量');
  else console.log('[admin] 尚未设置管理员密码，请访问 /admin 完成首次初始化');
  return '';
}

function loadAdminUsername() {
  try {
    const saved = normalizeAdminUsername(fs.readFileSync(ADMIN_USERNAME_FILE, 'utf8'));
    if (ADMIN_USERNAME_PATTERN.test(saved)) return saved;
    if (saved) console.warn('[admin] 管理员账号名文件格式无效，已使用默认账号 admin');
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[admin] 管理员账号名读取失败：${safeMessage(error)}`);
  }
  const configured = normalizeAdminUsername(process.env.ADMIN_USERNAME || '');
  if (ADMIN_USERNAME_PATTERN.test(configured)) return configured;
  if (configured) console.warn('[admin] ADMIN_USERNAME 格式无效，已使用默认账号 admin');
  return 'admin';
}

function saveAdminPassword(next) {
  fs.mkdirSync(path.dirname(ADMIN_PASSWORD_FILE), { recursive: true });
  fs.writeFileSync(ADMIN_PASSWORD_FILE, `${next}\n`, { mode: 0o600 });
  try { fs.chmodSync(ADMIN_PASSWORD_FILE, 0o600); } catch {}
}

function saveAdminUsername(next) {
  fs.mkdirSync(path.dirname(ADMIN_USERNAME_FILE), { recursive: true });
  fs.writeFileSync(ADMIN_USERNAME_FILE, `${next}\n`, { mode: 0o600 });
  try { fs.chmodSync(ADMIN_USERNAME_FILE, 0o600); } catch {}
}

let adminPassword = loadAdminPassword();
let adminUsername = loadAdminUsername();
const accountStore = createLocalAccountStore({
  db,
  legacyFilePath: path.join(DATA_DIR, 'accounts.json'),
  getAdminUsername: () => adminUsername,
});
const adminSessionStore = createAdminSessionStore({ db });
const settingsStore = createSiteSettingsStore({
  db,
  legacyFilePath: path.join(DATA_DIR, 'settings.json'),
  defaults: {
    cacheMaxBytes: Number(process.env.WEB_CACHE_MAX_BYTES || 20 * 1024 * 1024 * 1024),
    maxJobs: Number(process.env.WEB_MAX_JOBS || 2),
    presenceTtlMs: Number(process.env.WEB_PRESENCE_TTL_MS || 90 * 1000),
    registrationEnabled: true,
    maintenanceMode: false,
    announcement: '',
  },
});
let avatarSecretBox = null;
let avatarStorageCache = null;

function getAvatarSecretBox() {
  if (avatarSecretBox) return avatarSecretBox;
  let key = null;
  try {
    const existing = fs.readFileSync(AVATAR_SECRET_KEY_FILE);
    if (existing.length === 32) key = existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!key) {
    key = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(AVATAR_SECRET_KEY_FILE), { recursive: true });
    fs.writeFileSync(AVATAR_SECRET_KEY_FILE, key, { mode: 0o600 });
    try { fs.chmodSync(AVATAR_SECRET_KEY_FILE, 0o600); } catch {}
  }
  avatarSecretBox = createSecretBox(key);
  return avatarSecretBox;
}

function decryptAvatarToken(value) {
  if (!value) return '';
  try {
    return getAvatarSecretBox().decrypt(value);
  } catch (error) {
    console.warn(`[avatar] 图床 Token 解密失败：${safeMessage(error)}`);
    return '';
  }
}

function encryptAvatarToken(token) {
  try {
    return getAvatarSecretBox().encrypt(token);
  } catch (error) {
    console.warn(`[avatar] 图床 Token 加密失败：${safeMessage(error)}`);
    throw fail('无法保存 GitHub 图床 Token，请检查数据目录权限', 500, 'AVATAR_CONFIG_SAVE_FAILED');
  }
}

function resolveAvatarStorageState() {
  const stored = settingsStore.get().avatarStorage || {};
  const envToken = String(process.env.GITHUB_AVATAR_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  const storedToken = stored.token ? decryptAvatarToken(stored.token) : '';
  const token = storedToken || envToken;
  const repo = String(stored.repo || process.env.GITHUB_AVATAR_REPO || '').trim();
  const branch = String(stored.branch || process.env.GITHUB_AVATAR_BRANCH || 'main').trim() || 'main';
  const rootPath = String(stored.path || process.env.GITHUB_AVATAR_PATH || 'avatars').trim() || 'avatars';
  const cdn = String(stored.cdn || process.env.GITHUB_AVATAR_CDN || '').trim();
  const storage = createGitHubAvatarStorage({ token, repo, branch, rootPath, cdn });
  return {
    storage,
    state: {
      repo: storage.repo,
      branch: storage.branch,
      path: storage.path,
      cdn,
      configured: storage.configured,
      tokenConfigured: Boolean(token),
      tokenSource: storedToken ? 'settings' : (envToken ? 'env' : 'none'),
      storedToken: Boolean(stored.token),
    },
  };
}

function avatarStorageRuntime() {
  if (!avatarStorageCache) avatarStorageCache = resolveAvatarStorageState();
  return avatarStorageCache;
}

function validateAvatarStoragePatch(input) {
  if (input === undefined) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fail('头像图床配置格式无效', 400, 'AVATAR_CONFIG_INVALID');
  }
  const has = key => Object.prototype.hasOwnProperty.call(input, key);
  const patch = {};
  if (has('repo')) {
    const repo = String(input.repo ?? '').trim();
    if (repo && (repo.length > 200 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))) {
      throw fail('GitHub 图床仓库格式应为 owner/repo', 400, 'AVATAR_CONFIG_INVALID');
    }
    patch.repo = repo;
  }
  if (has('branch')) {
    const branch = String(input.branch ?? '').trim();
    if (branch.length > 100 || /[\u0000-\u001f\u007f\s]/.test(branch) || branch.includes('..') || branch.startsWith('/') || branch.endsWith('/')) {
      throw fail('GitHub 图床分支格式无效', 400, 'AVATAR_CONFIG_INVALID');
    }
    patch.branch = branch || 'main';
  }
  if (has('path')) {
    const rootPath = String(input.path ?? '').trim().replace(/^\/+|\/+$/g, '');
    if (rootPath.length > 255 || rootPath.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
      throw fail('GitHub 图床路径格式无效', 400, 'AVATAR_CONFIG_INVALID');
    }
    patch.path = rootPath || 'avatars';
  }
  if (has('cdn')) {
    const cdn = String(input.cdn ?? '').trim().replace(/\/+$/g, '');
    if (cdn && (cdn.length > 500 || !/^https?:\/\//i.test(cdn) || !isPublicMediaUrl(cdn))) {
      throw fail('CDN 地址需为有效的公开 HTTP(S) 地址', 400, 'AVATAR_CONFIG_INVALID');
    }
    patch.cdn = cdn;
  }
  if (has('clearToken') && input.clearToken === true) {
    patch.token = '';
  } else if (has('token')) {
    const token = String(input.token ?? '').trim();
    if (token) {
      if (token.length > 512 || /[\u0000-\u001f\u007f\s]/.test(token)) {
        throw fail('GitHub Token 格式无效', 400, 'AVATAR_CONFIG_INVALID');
      }
      patch.token = encryptAvatarToken(token);
    }
  }
  return patch;
}

function publicSettingsView(value) {
  const { avatarStorage, ...rest } = value || {};
  return {
    ...rest,
    avatarStorage: {
      repo: avatarStorage?.repo || '',
      branch: avatarStorage?.branch || 'main',
      path: avatarStorage?.path || 'avatars',
      cdn: avatarStorage?.cdn || '',
      tokenConfigured: Boolean(avatarStorage?.token),
    },
  };
}

const auditStore = createAdminAuditStore({
  db,
  legacyFilePath: path.join(DATA_DIR, 'admin-audit.json'),
});
const metricsStore = createAdminMetricsStore({
  db,
  legacyFilePath: path.join(DATA_DIR, 'admin-metrics.json'),
});
const webUpdater = createWebUpdater({
  rootDir: ROOT_DIR,
  currentVersion: WEB_VERSION,
  upstreamVersion: UPSTREAM_VERSION,
  ...UPDATE_CONFIG,
  restart: () => restartForUpdate(),
  onComplete: ({ ok, job, latestVersion, error }) => {
    recordAudit(null, 'system.upgrade', {
      target: latestVersion ? `v${latestVersion}` : '系统更新',
      result: ok ? 'success' : 'failure',
      detail: ok ? (job.message || '在线升级完成') : (error || '在线升级失败'),
    });
  },
});
let hongguoLastSync = null;
const cacheTitleLookups = new Map();
const settings = () => settingsStore.get();
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
function transcoderFailure(binary, envName, error) {
  if (error?.code === 'ENOENT') {
    return fail(`转码工具不可用：未找到 ${binary}，请先安装系统 ffmpeg/ffprobe（如 sudo apt-get install -y ffmpeg），或通过 ${envName} 指定可执行文件路径`, 500, 'TRANSCODER_MISSING');
  }
  return fail(`转码工具不可用：${safeMessage(error)}`, 500, 'TRANSCODER_MISSING');
}
let transcoderSetup = null;
function ensureTranscoderTools() {
  if (!transcoderSetup) {
    transcoderSetup = ensureMediaTools({
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      env: process.env,
      logger: console,
    }).catch((error) => {
      console.warn(`[web] 检查或自动安装 ffmpeg 失败：${safeMessage(error)}`);
      return { ready: false, installed: false, reason: 'error' };
    });
  }
  return transcoderSetup;
}
const MAX_SOURCE_BYTES = 1024 * 1024 * 1024;
const SOURCE_PROBE_TIMEOUT_MS = 2500;
const SOURCE_BUDGET_MS = Number(process.env.WEB_SOURCE_BUDGET_MS || DEFAULT_SOURCE_BUDGET_MS);
const DOWNLOAD_TIMEOUT_MS = 120000;
const DOWNLOAD_RETRIES = 3;
const DOWNLOAD_RETRY_DELAY_MS = 1000;
const SOURCE_RETRY_ROUNDS = Math.max(1, Math.min(8, Math.floor(Number(process.env.WEB_SOURCE_RETRY_ROUNDS || 4))));
const SOURCE_RETRY_DELAY_MS = Math.max(0, Math.min(10000, Math.floor(Number(process.env.WEB_SOURCE_RETRY_DELAY_MS || 1500))));
const SOURCE_RETRY_MAX_DELAY_MS = 8000;
const SITE_NAME = '漫潮短剧';
const DEFAULT_TRANSCODE_VERSION = 'hq1080u24m3veryfast';
const DIRECT_VERSION = 'direct';
const CACHE_SWEEP_MS = Number(process.env.WEB_CACHE_SWEEP_MS || 10 * 60 * 1000);
const JOB_TTL_MS = Number(process.env.WEB_JOB_TTL_MS || 60 * 60 * 1000);
const MAX_PRESENCE_CLIENTS = 5000;
const IMAGE_HOSTS = [
  'byteimg.com',
  'douyinpic.com',
  'pstatp.com',
  'bytecdn.cn',
  'snssdk.com',
  'bytedance.com',
  'ibytedtos.com',
  'fqnovelpic.com',
];

fs.mkdirSync(CACHE, { recursive: true });

const CACHEABLE = new Map();
const jobs = new Map();
const queue = [];
const activeStreams = new Map();
let adminSetupBusy = false;
const onlineClients = new Map();
let running = 0;
let sweeping = false;

function fail(message, status = 400, code) {
  return Object.assign(new Error(message), { status, code });
}

function safeMessage(error) {
  const raw = String(error?.message || '处理失败');
  if (/\bcould not be cloned\b/i.test(raw)) return '内部数据处理异常，请重试';
  return raw
    .replace(/https?:\/\/[^\s"']+/gi, '[来源地址]')
    .slice(0, 240);
}

function isRetryableDownloadError(error) {
  const status = Number(error?.response?.status);
  if (status) return status === 408 || status === 429 || (status >= 500 && status <= 599);
  return ['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND',
    'ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'ERR_NETWORK', 'ERR_BAD_RESPONSE',
    'ERR_STREAM_PREMATURE_CLOSE'].includes(error?.code);
}

function requestClientId(request) {
  const value = String(request.headers['x-client-id'] || '');
  return /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : '';
}

const MAX_JSON_BYTES = 64 * 1024;
const MAX_AVATAR_JSON_BYTES = 3 * 1024 * 1024;
const authFailures = new Map();

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try { cookies[name] = decodeURIComponent(value); } catch { cookies[name] = value; }
  }
  return cookies;
}

function sessionToken(request) {
  const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
  return typeof token === 'string' && token.length <= 200 ? token : '';
}

function sessionCookie(request, token, maxAge) {
  const secure = requestOrigin(request).startsWith('https://');
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');
}

function requireAccount(request) {
  const account = accountStore.authenticate(sessionToken(request));
  if (!account) throw fail('请先登录账号', 401, 'UNAUTHORIZED');
  return account;
}

function adminConfigured() {
  return adminPassword.length >= 8;
}

function adminCookie(request, token, maxAge) {
  const secure = requestOrigin(request).startsWith('https://');
  return [
    `${ADMIN_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
    secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');
}

function adminSessionHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function adminToken(request) {
  const token = parseCookies(request.headers.cookie)[ADMIN_COOKIE];
  return typeof token === 'string' && token.length <= 200 ? token : '';
}

function pruneAdminSessions() {
  adminSessionStore.prune();
}

function adminUsernameKey(value) {
  return normalizeAdminUsername(value).toLowerCase();
}

function adminPasswordMatches(value) {
  if (!adminConfigured()) return false;
  const expected = crypto.createHash('sha256').update(adminPassword).digest();
  const actual = crypto.createHash('sha256').update(String(value || '')).digest();
  return crypto.timingSafeEqual(expected, actual);
}

function isAdminUsername(username) {
  return adminConfigured() && adminUsernameKey(username) === adminUsernameKey(adminUsername);
}

function adminCredentialsMatch(username, password) {
  const expectedUsername = crypto.createHash('sha256').update(adminUsernameKey(adminUsername)).digest();
  const actualUsername = crypto.createHash('sha256').update(adminUsernameKey(username)).digest();
  const usernameMatches = crypto.timingSafeEqual(expectedUsername, actualUsername);
  const passwordMatches = adminPasswordMatches(password);
  return usernameMatches && passwordMatches;
}

function isAdminRequest(request) {
  const token = adminToken(request);
  if (!token) return false;
  return adminSessionStore.has(adminSessionHash(token));
}

function requireAdmin(request) {
  if (!isAdminRequest(request)) throw fail('请先登录管理员后台', 401, 'ADMIN_UNAUTHORIZED');
}

function clientIp(request) {
  if (!request) return '';
  const forwarded = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (forwarded || request.socket?.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 80);
}

function recordAudit(request, action, { target = '', result = 'success', detail = '' } = {}) {
  const ip = clientIp(request);
  try {
    auditStore.append({
      action,
      target,
      result,
      detail: ip ? `${detail || ''}${detail ? ' · ' : ''}ip=${ip}` : detail,
    });
  } catch (error) {
    console.warn(`[audit] 写入审计日志失败：${safeMessage(error)}`);
  }
}

async function readOptionalJson(request) {
  const type = String(request.headers['content-type'] || '');
  if (!/^application\/json\b/i.test(type)) return {};
  return readJsonBody(request);
}

function prunePresence() {
  const current = Date.now();
  for (const [clientId, entry] of onlineClients) {
    if (!entry || !Number.isFinite(entry.lastSeen) || current - entry.lastSeen > settings().presenceTtlMs) {
      onlineClients.delete(clientId);
    }
  }
}

function touchPresence(clientId, accountId) {
  if (!clientId) return;
  prunePresence();
  onlineClients.delete(clientId);
  onlineClients.set(clientId, {
    lastSeen: Date.now(),
    accountId: accountId || null,
  });
  while (onlineClients.size > MAX_PRESENCE_CLIENTS) {
    const oldest = onlineClients.keys().next().value;
    if (!oldest) break;
    onlineClients.delete(oldest);
  }
}

function presenceStats() {
  prunePresence();
  const signedInAccounts = new Set();
  let guests = 0;
  for (const entry of onlineClients.values()) {
    if (entry?.accountId) signedInAccounts.add(String(entry.accountId));
    else guests += 1;
  }
  const signedIn = signedInAccounts.size;
  return {
    total: signedIn + guests,
    signedIn,
    guests,
  };
}

function clearPresenceAccount(accountId) {
  if (!accountId) return;
  for (const entry of onlineClients.values()) {
    if (entry?.accountId === accountId) entry.accountId = null;
  }
}

let lastCpuUsage = process.cpuUsage();
let lastCpuAt = Date.now();

function systemSample() {
  const current = Date.now();
  const usage = process.cpuUsage();
  const elapsedMs = Math.max(1, current - lastCpuAt);
  const usedMicros = (usage.user - lastCpuUsage.user) + (usage.system - lastCpuUsage.system);
  const cpuPercent = Math.min(100, Math.max(0, usedMicros / 1000 / elapsedMs * 100));
  lastCpuUsage = usage;
  lastCpuAt = current;
  let diskFree = 0;
  let diskTotal = 0;
  try {
    const stat = fs.statfsSync(CACHE);
    diskFree = Number(stat.bavail) * Number(stat.bsize);
    diskTotal = Number(stat.blocks) * Number(stat.bsize);
  } catch {}
  const online = presenceStats();
  return {
    ...online,
    memoryRss: process.memoryUsage().rss,
    cpuPercent: Math.round(cpuPercent * 10) / 10,
    diskFree,
    diskTotal,
  };
}

function recordSystemSample() {
  metricsStore.sample(systemSample());
}

function adminAlerts({ cacheBytes = 0, cacheMaxBytes = 0, jobError = 0, hongguo = null, recentErrors = [], memoryRss = 0 } = {}) {
  const alerts = [];
  if (jobError > 0) alerts.push({ level: 'warning', code: 'JOBS_FAILED', message: `有 ${jobError} 个任务失败，请到任务页查看详情` });
  if (!hongguo?.signedIn) {
    alerts.push({
      level: 'warning',
      code: 'HONGGUO_SIGNED_OUT',
      message: hongguo?.error ? `红果账号状态异常：${hongguo.error}` : '红果账号未登录，部分内容与进度同步不可用',
    });
  }
  if (cacheMaxBytes > 0 && cacheBytes / cacheMaxBytes >= 0.9) {
    alerts.push({ level: 'warning', code: 'CACHE_HIGH', message: `缓存占用已达到上限的 ${Math.round(cacheBytes / cacheMaxBytes * 100)}%` });
  }
  const now = Date.now();
  const recentErrorCount = recentErrors.filter(item => Number(item.status || 0) >= 500 && now - Number(item.at || 0) <= 5 * 60 * 1000).length;
  if (recentErrorCount >= 5) {
    alerts.push({ level: 'warning', code: 'API_ERRORS', message: `最近 5 分钟出现 ${recentErrorCount} 次接口错误` });
  }
  const totalMemory = os.totalmem();
  if (totalMemory > 0 && memoryRss / totalMemory >= 0.85) {
    alerts.push({ level: 'warning', code: 'MEMORY_HIGH', message: `内存占用已达到系统内存的 ${Math.round(memoryRss / totalMemory * 100)}%` });
  }
  return alerts;
}

function parseBanOptions(body = {}) {
  const reason = String(body.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  let expiresAt = 0;
  if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
    const value = Number(body.expiresAt);
    if (!Number.isFinite(value) || value <= Date.now()) {
      throw fail('解封时间必须晚于当前时间', 400, 'BAD_BAN_EXPIRY');
    }
    expiresAt = Math.trunc(value);
  }
  return { reason, expiresAt };
}

function banAuditDetail(options) {
  const parts = [];
  if (options.reason) parts.push(`原因：${options.reason}`);
  parts.push(options.expiresAt > 0 ? `到期：${new Date(options.expiresAt).toISOString()}` : '永久封禁');
  return parts.join(' · ');
}

function adminCacheView(entries, url) {
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);
  const mode = ['direct', 'transcode'].includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'all';
  const sort = ['updatedAt', 'size', 'title', 'sid'].includes(url.searchParams.get('sort')) ? url.searchParams.get('sort') : 'updatedAt';
  const order = url.searchParams.get('order') === 'asc' ? 'asc' : 'desc';
  const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(url.searchParams.get('pageSize')) || 20)));
  const page = Math.max(1, Math.trunc(Number(url.searchParams.get('page')) || 1));
  const totalBytes = entries.reduce((total, entry) => total + entry.size, 0);
  const filtered = entries.filter((entry) => {
    if (mode !== 'all' && entry.mode !== mode) return false;
    if (!q) return true;
    return `${entry.title} ${entry.sid} ${entry.vid} ${entry.mode}`.toLowerCase().includes(q);
  });
  const direction = order === 'asc' ? 1 : -1;
  filtered.sort((left, right) => {
    const primary = sort === 'title'
      ? String(left.title || '').localeCompare(String(right.title || ''), 'zh')
      : sort === 'sid'
        ? String(left.sid || '').localeCompare(String(right.sid || ''), 'zh')
        : Number(left[sort] || 0) - Number(right[sort] || 0);
    return primary * direction || right.updatedAt - left.updatedAt;
  });
  const start = (page - 1) * pageSize;
  const rows = filtered.slice(start, start + pageSize).map((entry) => {
    const access = metricsStore.cacheAccess(`${entry.sid}_${entry.vid}_${entry.mode}`);
    const view = { ...entry };
    delete view.base;
    return {
      ...view,
      lastAccessAt: access?.at || 0,
      hits: access?.hits || 0,
    };
  });
  return {
    total: filtered.length,
    allTotal: entries.length,
    filteredBytes: filtered.reduce((total, entry) => total + entry.size, 0),
    bytes: totalBytes,
    maxBytes: settings().cacheMaxBytes,
    page,
    pageSize,
    entries: rows,
  };
}

function requireJson(request) {
  const type = String(request.headers['content-type'] || '');
  if (!/^application\/json\b/i.test(type)) throw fail('请求格式不支持', 415, 'UNSUPPORTED_MEDIA_TYPE');
}

function readJsonBody(request, maxBytes = MAX_JSON_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    request.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        finish(fail('请求内容过大', 413, 'BODY_TOO_LARGE'));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return finish(null, {});
      try {
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object');
        finish(null, value);
      } catch {
        finish(fail('请求数据格式无效', 400, 'BAD_JSON'));
      }
    });
    request.on('error', (error) => finish(error));
  });
}

function authRateKey(request, scope) {
  const ip = request.socket?.remoteAddress || request.headers['x-forwarded-for'] || '';
  return `${scope}:${String(ip).split(',')[0].trim()}`;
}

function checkAuthRate(request, scope) {
  const key = authRateKey(request, scope);
  const entry = authFailures.get(key);
  if (!entry) return key;
  if (entry.resetAt <= Date.now()) {
    authFailures.delete(key);
    return key;
  }
  if (entry.count >= 12) throw fail('尝试次数过多，请稍后再试', 429, 'RATE_LIMITED');
  return key;
}

function recordAuthFailure(key) {
  const now = Date.now();
  const entry = authFailures.get(key);
  if (!entry || entry.resetAt <= now) {
    authFailures.set(key, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
  if (authFailures.size > 2000) {
    for (const [stored, value] of authFailures) {
      if (value.resetAt <= now) authFailures.delete(stored);
    }
  }
}

function handleAuthFailure(request, scope, error) {
  if (Number(error?.status) === 401) recordAuthFailure(authRateKey(request, scope));
  throw error;
}

function cancelledError() {
  return Object.assign(new Error('已取消'), { code: 'ERR_CANCELED' });
}

function isCancelled(job) {
  return Boolean(job?.cancelled) || Boolean(job?.controller?.signal?.aborted);
}

function userErrorMessage(error) {
  const message = safeMessage(error);
  if (isLockedEpisodeFailure(error) || /HTTP 404|兜底接口未返回/.test(message)) {
    return '该集官方暂未开放，目前仅能播放官方公开的集数';
  }
  return message;
}

function numeric(value) {
  return typeof value === 'string' && /^\d{1,30}$/.test(value) ? value : null;
}

function vidParam(value) {
  return typeof value === 'string' && /^(?:\d{1,30}|v1_[A-Za-z0-9_-]{1,80})$/.test(value) ? value : null;
}

function transcodeCacheTag() {
  const current = settings();
  if (current.transcodeMaxrateMbps === 3 && current.transcodeCrf === 24 && current.transcodePreset === 'veryfast') {
    return DEFAULT_TRANSCODE_VERSION;
  }
  return `hq1080u${current.transcodeCrf}m${current.transcodeMaxrateMbps}${current.transcodePreset}`;
}

function cacheTag(mode) {
  return mode === 'direct' ? DIRECT_VERSION : transcodeCacheTag();
}

function cacheFiles(sid, vid, mode = 'transcode', tag = cacheTag(mode)) {
  const base = path.join(CACHE, `${sid}_${vid}_${tag}`);
  return {
    base,
    final: `${base}.mp4`,
    decrypted: `${base}.dec.mp4`,
    partial: `${base}.part.mp4`,
    meta: `${base}.json`,
  };
}

function jobCacheFiles(job) {
  return cacheFiles(job.sid, job.vid, job.mode || 'transcode', job.tag);
}

function cacheBaseOf(name) {
  return name.replace(/\.(dec\.mp4|part\.mp4|mp4|json)$/, '');
}

async function sweepCache() {
  const maxCacheBytes = settings().cacheMaxBytes;
  if (sweeping || !(maxCacheBytes > 0)) return;
  sweeping = true;
  try {
    const names = await fsp.readdir(CACHE);
    const groups = new Map();
    for (const name of names) {
      if (!/\.(mp4|json)$/.test(name)) continue;
      const base = cacheBaseOf(name);
      if (!base) continue;
      const file = path.join(CACHE, name);
      let stat;
      try {
        stat = await fsp.stat(file);
      } catch {
        continue;
      }
      const group = groups.get(base) || { base, size: 0, mtime: 0, files: [] };
      group.size += stat.size;
      group.mtime = Math.max(group.mtime, stat.mtimeMs);
      group.files.push(file);
      groups.set(base, group);
    }

    const protectedBases = new Set([...activeStreams.keys()].map((key) => path.basename(key)));
    for (const job of jobs.values()) {
      if (job.status !== 'error') {
        protectedBases.add(path.basename(jobCacheFiles(job).base));
      }
    }

    let total = 0;
    for (const group of groups.values()) total += group.size;
    if (total <= maxCacheBytes) return;

    const now = Date.now();
    const candidates = [...groups.values()]
      .filter((group) => !protectedBases.has(group.base) && now - group.mtime > 60000)
      .sort((a, b) => a.mtime - b.mtime);

    let removed = 0;
    for (const group of candidates) {
      if (total <= maxCacheBytes) break;
      for (const file of group.files) {
        await fsp.rm(file, { force: true }).catch(() => {});
      }
      total -= group.size;
      removed += group.size;
      const groupName = path.basename(group.base);
      for (const [jobKey, job] of jobs) {
        if (job.status === 'ready' && path.basename(jobCacheFiles(job).base) === groupName) {
          jobs.delete(jobKey);
        }
      }
    }
    if (removed > 0) {
      console.log(`缓存清理完成：释放 ${(removed / 1024 / 1024).toFixed(1)}MB，当前约 ${(total / 1024 / 1024).toFixed(1)}MB`);
    }
  } catch (error) {
    console.log(`缓存清理失败：${safeMessage(error)}`);
  } finally {
    sweeping = false;
  }
}

function getCachedMeta(sid, vid, mode) {
  try {
    return JSON.parse(fs.readFileSync(cacheFiles(sid, vid, mode).meta, 'utf8'));
  } catch {
    return null;
  }
}

function rememberMeta(sid, vid, mode, value, tag) {
  try {
    fs.writeFileSync(cacheFiles(sid, vid, mode, tag).meta, JSON.stringify(value));
  } catch {}
}

function sanitizeJobTiming(timing) {
  if (!timing || typeof timing !== 'object') return null;
  const pick = (value) => {
    const ms = Math.round(Number(value) || 0);
    return ms > 0 && ms <= 3600000 ? ms : 0;
  };
  const fetchMs = pick(timing.fetchMs);
  const prepareMs = pick(timing.prepareMs);
  const totalMs = pick(timing.totalMs) || (fetchMs + prepareMs);
  if (!totalMs) return null;
  return { fetchMs, prepareMs, totalMs };
}

function finishJobTiming(job) {
  if (!job?.timing) return;
  const fetchMs = Math.max(0, Number(job.timing.fetchMs) || 0);
  const prepareStartedAt = Number(job.timingPrepareStartedAt) || 0;
  const prepareMs = prepareStartedAt > 0 ? Math.max(0, Date.now() - prepareStartedAt) : (Number(job.timing.prepareMs) || 0);
  job.timing = { fetchMs, prepareMs, totalMs: fetchMs + prepareMs };
}

function rememberJobMeta(job, play, duration) {
  rememberMeta(job.sid, job.vid, job.mode, {
    sid: job.sid,
    vid: job.vid,
    mode: job.mode,
    title: job.title || play.title || '',
    codec: play.codec || '',
    duration,
    quality: job.mode === 'direct' ? `${play.codec || 'source'}-copy` : `${play.quality || '720p'}-hq`,
    timing: sanitizeJobTiming(job.timing),
    createdAt: Date.now(),
  }, job.tag);
}

async function scanCache() {
  const names = await fsp.readdir(CACHE);
  const groups = new Map();
  for (const name of names) {
    if (!/\.(mp4|json)$/.test(name)) continue;
    const base = cacheBaseOf(name);
    if (!base) continue;
    let stat;
    try {
      stat = await fsp.stat(path.join(CACHE, name));
    } catch {
      continue;
    }
    const group = groups.get(base) || {
      base, sid: '', vid: '', mode: 'transcode', tag: '', title: '', createdAt: 0,
      size: 0, files: 0, updatedAt: 0, ready: false,
    };
    group.size += stat.size;
    group.files += 1;
    group.updatedAt = Math.max(group.updatedAt, stat.mtimeMs);
    if (name.endsWith('.mp4') && !name.endsWith('.part.mp4') && !name.endsWith('.dec.mp4')) {
      group.ready = true;
    }
    groups.set(base, group);
  }

  for (const group of groups.values()) {
    const name = path.basename(group.base);
    const split = name.lastIndexOf('_');
    const left = split > 0 ? name.slice(0, split) : '';
    const separator = left.indexOf('_');
    const tag = split > 0 ? name.slice(split + 1) : '';
    if (left && separator > 0) {
      group.sid = left.slice(0, separator);
      group.vid = left.slice(separator + 1);
      group.mode = tag === DIRECT_VERSION ? 'direct' : 'transcode';
      group.tag = tag;
    }
    try {
      const meta = JSON.parse(await fsp.readFile(`${group.base}.json`, 'utf8'));
      group.sid = String(meta.sid || group.sid);
      group.vid = String(meta.vid || group.vid);
      group.mode = meta.mode === 'direct' ? 'direct' : 'transcode';
      group.title = String(meta.title || '');
      group.createdAt = Number(meta.createdAt || 0);
    } catch {}
  }

  return [...groups.values()].sort((left, right) => right.updatedAt - left.updatedAt);
}

function lookupSeriesRecord(sid) {
  const id = String(sid || '');
  if (!/^\d{1,30}$/.test(id)) return Promise.resolve(null);
  const now = Date.now();
  const last = cacheTitleLookups.get(id);
  if (last && last.promise && now - last.at < 5 * 60 * 1000) return last.promise;
  const promise = cached(`series:${id}`, 600000, () => getSeries(id)).catch(() => null);
  cacheTitleLookups.set(id, { at: now, promise });
  promise.then((series) => {
    if (series) return;
    const current = cacheTitleLookups.get(id);
    if (current?.promise === promise) cacheTitleLookups.delete(id);
  });
  return promise;
}

function seriesEpisodeLabel(series, vid) {
  const title = String(series?.title || '').trim();
  if (!title || title === '未命名短剧') return '';
  const episodes = Array.isArray(series?.episodes) ? series.episodes : [];
  const episode = episodes.find(item => String(item.vid) === String(vid));
  return episode?.index ? `${title} 第${episode.index}集` : title;
}

async function waitForTasks(tasks, waitMs) {
  if (!tasks.length) return;
  if (!waitMs) {
    await Promise.allSettled(tasks);
    return;
  }
  let timer;
  await Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
  ]);
  if (timer) clearTimeout(timer);
}

async function hydrateMissingTitles(entries, { waitMs, prefill, onResolved }) {
  const missingBySid = new Map();
  for (const entry of entries) {
    if (!entry.title && prefill) prefill(entry);
    if (entry.title) continue;
    const sid = String(entry.sid || '');
    if (!/^\d{1,30}$/.test(sid)) continue;
    if (!missingBySid.has(sid)) missingBySid.set(sid, []);
    missingBySid.get(sid).push(entry);
  }
  if (!missingBySid.size) return;
  const tasks = [];
  let count = 0;
  for (const [sid, group] of missingBySid) {
    if (count >= 20) break;
    count += 1;
    tasks.push(lookupSeriesRecord(sid).then((series) => {
      if (!series) return;
      for (const entry of group) {
        if (entry.title) continue;
        const label = seriesEpisodeLabel(series, entry.vid);
        if (!label) continue;
        entry.title = label;
        onResolved?.(entry, label);
      }
    }));
  }
  await waitForTasks(tasks, waitMs);
}

async function hydrateCacheTitles(entries, waitMs = 4000) {
  await hydrateMissingTitles(entries, {
    waitMs,
    onResolved(entry, label) {
      const meta = getCachedMeta(entry.sid, entry.vid, entry.mode) || {
        sid: entry.sid,
        vid: entry.vid,
        mode: entry.mode,
        createdAt: entry.createdAt || Date.now(),
      };
      if (meta.title !== label) {
        meta.title = label;
        rememberMeta(entry.sid, entry.vid, entry.mode, meta);
      }
    },
  });
}

async function hydrateJobTitles(jobRows, waitMs = 3000) {
  await hydrateMissingTitles(jobRows, {
    waitMs,
    prefill(job) {
      const meta = getCachedMeta(job.sid, job.vid, job.mode);
      const cachedTitle = String(meta?.title || '').trim();
      if (!cachedTitle) return;
      job.title = cachedTitle;
      const live = jobs.get(`${job.sid}_${job.vid}_${job.mode}`);
      if (live && !live.title) live.title = cachedTitle;
    },
    onResolved(job, label) {
      const live = jobs.get(`${job.sid}_${job.vid}_${job.mode}`);
      if (live && !live.title) live.title = label;
      const meta = getCachedMeta(job.sid, job.vid, job.mode);
      if (meta && !meta.title) {
        meta.title = label;
        rememberMeta(job.sid, job.vid, job.mode, meta);
      }
    },
  });
}

function adminJobList() {
  return [...jobs.values()]
    .map(job => ({
      sid: job.sid,
      vid: job.vid,
      title: job.title || '',
      mode: job.mode || 'transcode',
      status: job.status,
      progress: Math.round(job.progress || 0),
      phase: job.phase || '',
      error: job.error || null,
      code: job.code || null,
      priority: job.priority === true,
      streaming: job.streaming === true,
      clients: job.clients instanceof Set ? job.clients.size : 0,
      createdAt: job.createdAt || 0,
      updatedAt: job.updatedAt || 0,
    }))
    .sort((left, right) => {
      const order = { processing: 0, queued: 1, error: 2, ready: 3, cancelled: 4 };
      return (order[left.status] ?? 9) - (order[right.status] ?? 9)
        || right.updatedAt - left.updatedAt;
    });
}

async function releaseCachedFiles(sid, vid, mode = 'transcode', tag = '') {
  const resolvedTag = tag ? String(tag) : cacheTag(mode);
  if (!/^[A-Za-z0-9]{1,40}$/.test(resolvedTag)) return { released: false, reason: 'invalid' };
  const files = cacheFiles(sid, vid, mode, resolvedTag);
  if (activeStreams.get(files.base)) return { released: false, reason: 'streaming' };
  const jobKey = `${sid}_${vid}_${mode}`;
  const job = jobs.get(jobKey);
  const jobTag = job ? (job.tag || cacheTag(job.mode)) : '';
  if (job && jobTag === resolvedTag && (job.status === 'processing' || job.status === 'queued')) {
    return { released: false, reason: 'busy' };
  }
  await Promise.all([
    fsp.rm(files.final, { force: true }),
    fsp.rm(files.decrypted, { force: true }),
    fsp.rm(files.partial, { force: true }),
    fsp.rm(files.meta, { force: true }),
  ]);
  if (job && jobTag === resolvedTag) jobs.delete(jobKey);
  return { released: true };
}

function probeDuration(file) {
  return new Promise((resolve) => {
    execFile(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeout: 30000 }, (error, stdout) => {
      if (error) return resolve(0);
      const value = Number(String(stdout).trim());
      resolve(Number.isFinite(value) && value > 0 ? value : 0);
    });
  });
}

function probeCodec(file) {
  return new Promise((resolve) => {
    execFile(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'default=nw=1:nk=1', file], { timeout: 30000 }, (error, stdout) => {
      if (error) return resolve('');
      resolve(String(stdout).trim().toLowerCase());
    });
  });
}

function transcode(input, output, duration, onProgress, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelledError());
    const current = settings();
    const args = [
      '-y', '-v', 'error', '-nostdin',
      '-i', input,
      ...transcodeVideoArgs({
        maxrateMbps: current.transcodeMaxrateMbps,
        crf: current.transcodeCrf,
        preset: current.transcodePreset,
      }),
      '-movflags', '+faststart',
      '-progress', 'pipe:1',
      output,
    ];
    const child = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => { try { child.kill('SIGKILL'); } catch {} };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      os.setPriority(child.pid, 10);
    } catch {
      // 无权限或平台不支持时保持默认优先级
    }
    let stderr = '';
    let lastReport = 0;
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      const match = /out_time_ms=(\d+)/.exec(text);
      if (!match || !duration) return;
      const now = Date.now();
      if (now - lastReport < 700) return;
      lastReport = now;
      const seconds = Number(match[1]) / 1000000;
      onProgress(Math.max(0, Math.min(1, seconds / duration)));
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      signal?.removeEventListener('abort', stop);
      reject(signal?.aborted ? cancelledError() : transcoderFailure(FFMPEG, 'FFMPEG_PATH', error));
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) return reject(cancelledError());
      if (code === 0) return resolve();
      reject(fail(`视频转码失败（${code}）${stderr ? '' : ''}`, 500, 'TRANSCODE_FAILED'));
    });
  });
}

function remux(input, output, tag = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ['-y', '-v', 'error', '-nostdin', '-i', input, '-c', 'copy', ...(tag ? ['-tag:v', tag] : []), '-movflags', '+faststart', output], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.on('error', (error) => reject(transcoderFailure(FFMPEG, 'FFMPEG_PATH', error)));
    child.on('close', (code) => {
      if (code === 0) return resolve();
      reject(new Error(`封装失败（${code}）${stderr.slice(0, 300)}`));
    });
  });
}

function isFragmentedMp4(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const header = Buffer.alloc(16);
    let pos = 0;
    while (pos + 8 <= size) {
      const bytes = fs.readSync(fd, header, 0, 16, pos);
      if (bytes < 8) return false;
      let boxSize = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      if (type === 'moof') return true;
      if (boxSize === 1) {
        if (bytes < 16) return false;
        boxSize = header.readUInt32BE(8) * 2 ** 32 + header.readUInt32BE(12);
      }
      if (boxSize < 8) return false;
      pos += boxSize;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function remuxFaststart(input, output, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelledError());
    const temp = `${output}.remux.mp4`;
    const child = spawn(FFMPEG, ['-y', '-v', 'error', '-nostdin', '-i', input, '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', temp], { stdio: ['ignore', 'ignore', 'pipe'] });
    const stop = () => { try { child.kill('SIGKILL'); } catch {} };
    signal?.addEventListener('abort', stop, { once: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      signal?.removeEventListener('abort', stop);
      reject(transcoderFailure(FFMPEG, 'FFMPEG_PATH', error));
    });
    child.on('close', async (code) => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) {
        await fsp.rm(temp, { force: true }).catch(() => {});
        return reject(cancelledError());
      }
      if (code !== 0) {
        await fsp.rm(temp, { force: true }).catch(() => {});
        return reject(new Error(`整理片源失败（${code}）${stderr.slice(0, 300)}`));
      }
      try {
        await fsp.rename(temp, output);
        resolve();
      } catch (error) {
        await fsp.rm(temp, { force: true }).catch(() => {});
        reject(error);
      }
    });
  });
}

function streamFfmpegArgs(mode, key, { copyVideo = false } = {}) {
  const args = [
    '-y', '-v', 'error', '-nostdin',
    '-protocol_whitelist', 'file,pipe',
    '-decryption_key', key,
    '-i', 'pipe:0',
    '-map', '0:v:0', '-map', '0:a?',
  ];
  if (mode === 'direct' || copyVideo) {
    args.push('-c', 'copy');
  } else {
    const current = settings();
    args.push(...transcodeVideoArgs({
      maxrateMbps: current.transcodeMaxrateMbps,
      crf: current.transcodeCrf,
      preset: current.transcodePreset,
      keyframe: true,
    }));
  }
  args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  return args;
}

async function runStreamingJob(job, play, key, signal) {
  const { sid, vid, mode = 'transcode' } = job;
  const files = jobCacheFiles(job);
  job.phase = mode === 'direct' ? '流式解密' : '流式转码';
  job.progress = 8;

  const headers = {
    'User-Agent': play.userAgent || hongguo.UA,
    'Accept-Encoding': 'identity',
    ...(play.referer ? { Referer: play.referer } : {}),
  };
  let response;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await axios.get(play.url, {
        responseType: 'stream',
        timeout: DOWNLOAD_TIMEOUT_MS,
        maxContentLength: MAX_SOURCE_BYTES,
        maxBodyLength: MAX_SOURCE_BYTES,
        signal,
        headers,
      });
      break;
    } catch (error) {
      if (isCancelled(job, error)) throw cancelledError();
      if (attempt >= DOWNLOAD_RETRIES || !isRetryableDownloadError(error)) throw error;
      const wait = DOWNLOAD_RETRY_DELAY_MS * (attempt + 1);
      console.warn(`[web] 流式取源失败，${wait / 1000} 秒后重试（${attempt + 1}/${DOWNLOAD_RETRIES}）sid=${sid} vid=${vid}: ${safeMessage(error)}`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  const size = Number(response.headers['content-length']) || 0;
  const type = String(response.headers['content-type'] || '');
  if (response.status < 200 || response.status >= 300 || /text\/|json/i.test(type) || size > MAX_SOURCE_BYTES) {
    try { response.data.destroy(); } catch {}
    throw fail('片源响应不是完整视频或超过 1 GiB 上限', 502, 'BAD_SOURCE_RESPONSE');
  }

  const sourceCodec = String(play.codec || '').toLowerCase();
  const copyVideo = ['h264', 'avc', 'avc1'].includes(sourceCodec);
  const child = spawn(FFMPEG, streamFfmpegArgs(mode, key, { copyVideo }), { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    os.setPriority(child.pid, 10);
  } catch {
    // 无权限或平台不支持时保持默认优先级
  }
  job.streamChild = child;
  const out = fs.createWriteStream(files.partial, { flags: 'w', mode: 0o600 });
  job.streaming = true;
  job.streamPath = files.partial;
  let stderr = '';
  let inputError = null;
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 4000) stderr += chunk.toString();
  });
  let received = 0;
  response.data.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_SOURCE_BYTES) {
      inputError = fail('片源超过 1 GiB 上限', 502, 'SOURCE_TOO_LARGE');
      try { response.data.destroy(); } catch {}
      try { child.kill('SIGKILL'); } catch {}
      return;
    }
    if (size > 0) {
      const ratio = Math.min(1, received / size);
      job.progress = Math.max(job.progress, 8 + Math.floor(ratio * 80));
    }
  });
  response.data.on('error', (error) => { if (!inputError) inputError = error; });
  child.stdin.on('error', () => {});
  response.data.pipe(child.stdin);
  const outputDone = pipeline(child.stdout, out);

  const abort = () => {
    try { response.data.destroy(); } catch {}
    try { child.kill('SIGKILL'); } catch {}
  };
  signal.addEventListener('abort', abort, { once: true });

  try {
    const childDone = new Promise((resolve, reject) => {
      child.once('error', (error) => reject(transcoderFailure(FFMPEG, 'FFMPEG_PATH', error)));
      child.once('close', resolve);
    });
    const [code] = await Promise.all([childDone, outputDone]);
    if (signal.aborted) throw cancelledError();
    if (code !== 0) {
      if (inputError) throw inputError;
      throw fail(`视频流式转码失败（${code}）${stderr ? `：${stderr.slice(0, 200)}` : ''}`, 500, 'TRANSCODE_FAILED');
    }
    job.progress = 96;
    const output = await fsp.stat(files.partial);
    if (!output.size) throw fail('流式转码输出为空', 500, 'EMPTY_OUTPUT');
    if (signal.aborted) throw cancelledError();
    job.phase = '整理片源';
    try {
      await remuxFaststart(files.partial, files.final, signal);
      await fsp.rm(files.partial, { force: true }).catch(() => {});
    } catch (error) {
      if (signal.aborted) throw cancelledError();
      console.warn(`[web] 流式片源整理失败，保留分片文件 sid=${sid} vid=${vid}: ${safeMessage(error)}`);
      await fsp.rename(files.partial, files.final);
    }
    const duration = await probeDuration(files.final);
    const codec = mode === 'direct' ? '' : await probeCodec(files.final);
    if (signal.aborted) throw cancelledError();
    finishJobTiming(job);
    rememberJobMeta(job, play, duration);
    job.progress = 100;
    job.phase = '就绪';
    job.status = 'ready';
    job.streaming = false;
    job.streamPath = null;
    job.clients = new Set();
  } catch (error) {
    try { child.kill('SIGKILL'); } catch {}
    try { response.data.destroy(); } catch {}
    await fsp.rm(files.partial, { force: true }).catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    job.streamChild = null;
    try { response.data.destroy(); } catch {}
  }
}

function waitForDrain(response) {
  return new Promise((resolve) => {
    const done = () => {
      response.off('drain', done);
      response.off('close', done);
      resolve();
    };
    response.on('drain', done);
    response.on('close', done);
  });
}

async function followPartial(response, request, job, files) {
  const start = Date.now();
  let fd = null;
  try {
    while (!fd) {
      if (response.destroyed) return;
      if (job.status === 'error' || job.status === 'cancelled') throw fail(job.error || '片源准备失败', 502, job.code || 'PLAY_FAILED');
      if (job.status === 'ready' && fs.existsSync(files.final)) return sendFile(response, request, files.final);
      if (!job.streaming) throw fail('片源准备已回退，请稍候重试', 409, 'NOT_READY');
      try { fd = await fsp.open(files.partial, 'r'); } catch { fd = null; }
      if (!fd) {
        if (Date.now() - start > 20000) throw fail('片源准备超时', 504, 'STREAM_TIMEOUT');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    let pos = 0;
    while (pos === 0) {
      if (response.destroyed) return;
      const stat = await fd.stat();
      if (stat.size > 0) break;
      if (job.status === 'error' || job.status === 'cancelled') throw fail(job.error || '片源准备失败', 502, job.code || 'PLAY_FAILED');
      if (job.status === 'ready') {
        await fd.close();
        fd = null;
        return sendFile(response, request, files.final);
      }
      if (!job.streaming) throw fail('片源准备已回退，请稍候重试', 409, 'NOT_READY');
      if (Date.now() - start > 25000) throw fail('片源准备超时', 504, 'STREAM_TIMEOUT');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    response.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
      'Accept-Ranges': 'none',
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    let closed = response.destroyed;
    response.on('close', () => { closed = true; });
    response.on('error', () => { closed = true; });
    const buffer = Buffer.alloc(256 * 1024);
    while (!closed) {
      const stat = await fd.stat();
      if (stat.size > pos) {
        const toRead = Math.min(buffer.length, stat.size - pos);
        const { bytesRead } = await fd.read(buffer, 0, toRead, pos);
        if (bytesRead > 0) {
          pos += bytesRead;
          try {
            if (!response.write(Buffer.from(buffer.subarray(0, bytesRead)))) await waitForDrain(response);
          } catch {
            closed = true;
            break;
          }
        }
        continue;
      }
      if (job.status === 'ready') {
        if (pos >= stat.size) break;
        continue;
      }
      if (job.status === 'error' || job.status === 'cancelled' || !job.streaming) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!response.destroyed) response.end();
  } catch (error) {
    if (!response.headersSent) throw error;
    try { response.destroy(error); } catch {}
  } finally {
    if (fd) { try { await fd.close(); } catch {} }
  }
}


function isRetryablePlaySourceError(error) {
  if (!error) return false;
  if (isRetryableDownloadError(error)) return true;
  const status = Number(error?.response?.status);
  if (status >= 400 && status <= 599) return true;
  return ['BAD_SOURCE_RESPONSE', 'EMPTY_SOURCE', 'SOURCE_TOO_LARGE'].includes(String(error?.code || ''));
}

function sourceRetryDelay(round) {
  return Math.min(SOURCE_RETRY_MAX_DELAY_MS, SOURCE_RETRY_DELAY_MS * (2 ** Math.max(0, round - 1)));
}

function waitForRetry(delayMs, signal) {
  if (!(delayMs > 0)) return Promise.resolve();
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, delayMs);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

async function preparePlaySource(job, play, signal) {
  const { sid, vid, mode = 'transcode' } = job;
  const files = jobCacheFiles(job);
  let decryptKey = null;
  if (play.contentKey) {
    decryptKey = String(play.contentKey).toLowerCase();
  } else if (play.spadeA) {
    try {
      const derived = hongguo.deriveKey(play.spadeA);
      if (derived) decryptKey = Buffer.from(derived).toString('hex');
    } catch {
      decryptKey = null;
    }
  }
  if ((play.contentKey || play.spadeA) && (!decryptKey || !/^[a-f\d]{32}$/i.test(decryptKey))) {
    throw fail('解密信息无效', 502, 'BAD_KEY');
  }
  // 直链（direct）模式多为 HEVC 浏览器/Apple 设备，原生不支持分片 MP4 渐进播放，
  // 继续走下载解密后封装为 faststart MP4，避免卡在封面。
  if (decryptKey && mode !== 'direct' && /^https?:\/\//i.test(play.url)) {
    job.streamCapable = true;
    try {
      await runStreamingJob(job, play, decryptKey, signal);
      return;
    } catch (error) {
      if (isCancelled(job, error)) throw cancelledError();
      job.streaming = false;
      job.streamPath = null;
      job.streamCapable = false;
      if (error?.response?.status || error?.code === 'BAD_SOURCE_RESPONSE') throw error;
      console.warn(`[web] 流式播放失败，改用本地准备 sid=${sid} vid=${vid} mode=${mode}: ${safeMessage(error)}`);
    }
  }

  job.phase = '下载视频';
  job.progress = 8;
  let response;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await axios.get(play.url, {
        responseType: 'arraybuffer',
        timeout: DOWNLOAD_TIMEOUT_MS,
        maxContentLength: MAX_SOURCE_BYTES,
        maxBodyLength: MAX_SOURCE_BYTES,
        signal,
        headers: {
          'User-Agent': play.userAgent || hongguo.UA,
          'Accept-Encoding': 'identity',
          ...(play.referer ? { Referer: play.referer } : {}),
        },
      });
      break;
    } catch (error) {
      if (isCancelled(job, error)) throw cancelledError();
      if (attempt >= DOWNLOAD_RETRIES || !isRetryableDownloadError(error)) throw error;
      const delay = DOWNLOAD_RETRY_DELAY_MS * (attempt + 1);
      console.warn(`[web] 下载视频失败，${delay / 1000} 秒后重试（${attempt + 1}/${DOWNLOAD_RETRIES}）sid=${sid} vid=${vid}: ${safeMessage(error)}`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  if (signal.aborted) throw cancelledError();
  job.progress = 26;
  let data = Buffer.from(response.data);
  if (!data.length) throw fail('片源为空响应', 502, 'EMPTY_SOURCE');

  job.phase = '解密视频';
  job.progress = 30;
  if (decryptKey) {
    data = hongguo.decryptMp4Buffer(data, Buffer.from(decryptKey, 'hex'));
  }
  await fsp.writeFile(files.decrypted, data, { mode: 0o600 });

  if (signal.aborted) throw cancelledError();
  const duration = await probeDuration(files.decrypted);
  const codec = await probeCodec(files.decrypted);
  if (signal.aborted) throw cancelledError();
  if (mode === 'direct' || codec === 'h264') {
    job.phase = '整理片源';
    job.progress = 55;
    try {
      await remux(files.decrypted, files.partial, codec === 'hevc' ? 'hvc1' : '');
      await fsp.rm(files.decrypted, { force: true });
    } catch {
      await fsp.rename(files.decrypted, files.partial);
    }
  } else {
    job.phase = '转码适配';
    job.progress = 34;
    await transcode(files.decrypted, files.partial, duration, (ratio) => {
      job.progress = 34 + Math.floor(ratio * 64);
    }, signal);
    await fsp.rm(files.decrypted, { force: true });
  }
  if (signal.aborted) throw cancelledError();
  await fsp.rename(files.partial, files.final);
  finishJobTiming(job);
  rememberJobMeta(job, play, duration);
  job.progress = 100;
  job.phase = '就绪';
  job.status = 'ready';
  job.clients = new Set();
  metricsStore.increment('jobsCompleted');
}

async function runJob(job) {
  const { sid, vid, mode = 'transcode' } = job;
  const key = `${sid}_${vid}_${mode}`;
  const files = jobCacheFiles(job);
  const controller = new AbortController();
  job.controller = controller;
  const signal = controller.signal;
  const timingStartedAt = Date.now();
  job.timing = { fetchMs: 0, prepareMs: 0, totalMs: 0 };
  job.timingPrepareStartedAt = 0;
  const selectReachablePlay = async (result, provider, probeSignal) => {
    const reachable = await pickReachable(result, { signal: probeSignal, timeoutMs: SOURCE_PROBE_TIMEOUT_MS });
    if (!reachable) {
      console.warn(`[web] 片源节点均不可达或已拉黑 sid=${sid} vid=${vid} source=${provider || result?.source || '未知'}`);
      return null;
    }
    const next = selectPlayCandidate(result, reachable);
    if (next.url !== result.url) {
      console.warn(`[web] 片源切换到可达节点 sid=${sid} vid=${vid} source=${provider || result?.source || '未知'} host=${playHostTarget(next.url)?.host || '未知'}`);
    }
    return next;
  };
  const fetchPlaySource = async (forceFresh) => {
    const result = await fetchPlaySourceStaged({
      vid,
      sid,
      signal,
      forceFresh: forceFresh || job.retrySource === true,
      budgetMs: SOURCE_BUDGET_MS,
      fetchPlayUrlSingle: hongguo.fetchPlayUrlSingle,
      selectPlay: selectReachablePlay,
      onFallback: () => {
        job.phase = '并行重新获取片源';
        job.progress = 3;
        console.warn(`[web] 首次取源不可用，并行多抽 sid=${sid} vid=${vid} mode=${mode}`);
      },
      onError: error => {
        if (isCancelled(job, error)) return;
        console.warn(`[web] 获取片源失败 sid=${sid} vid=${vid} mode=${mode}: ${safeMessage(error)}`);
      },
    });
    if (signal.aborted) throw cancelledError();
    if (result.timedOut) console.warn(`[web] 取源超过预算 sid=${sid} vid=${vid} mode=${mode} budget=${SOURCE_BUDGET_MS}ms`);
    return { play: result.play, lastResult: result.lastResult, timedOut: result.timedOut };
  };
  try {
    if (signal.aborted) throw cancelledError();
    job.phase = '获取片源';
    job.progress = 3;
    for (let round = 0; round < SOURCE_RETRY_ROUNDS; round += 1) {
      if (signal.aborted) throw cancelledError();
      if (round > 0) {
        const delay = sourceRetryDelay(round);
        job.phase = `重新获取片源（${round + 1}/${SOURCE_RETRY_ROUNDS}）`;
        job.progress = 3;
        console.warn(`[web] 取源未成功，${delay / 1000} 秒后重试（${round + 1}/${SOURCE_RETRY_ROUNDS}）sid=${sid} vid=${vid} mode=${mode}`);
        await waitForRetry(delay, signal);
        if (signal.aborted) throw cancelledError();
      }
      const { play, lastResult, timedOut } = await fetchPlaySource(round > 0);
      if (signal.aborted) throw cancelledError();
      if (!play?.url) {
        const failure = lastResult || {};
        if (round + 1 < SOURCE_RETRY_ROUNDS && isRetryableSourceFetchFailure(failure, timedOut)) continue;
        const error = fail(failure.error || '未取得可播放片源', 502, failure.code || 'NO_SOURCE');
        if (Array.isArray(failure.sources)) error.sources = failure.sources;
        throw error;
      }
      job.directUrl = !play.contentKey && /^https?:\/\//i.test(play.url) ? play.url : null;
      job.timing.fetchMs = Date.now() - timingStartedAt;

      if (play.publicFallback) {
        job.timingPrepareStartedAt = 0;
        finishJobTiming(job);
        job.status = 'ready';
        job.progress = 100;
        job.phase = '就绪（官方公开片源）';
        job.remoteUrl = play.url;
        job.remoteAt = Date.now();
        job.updatedAt = Date.now();
        job.clients = new Set();
        return;
      }

      const candidates = playSourceCandidates(play);
      if (!candidates.length) throw fail('未取得可播放片源', 502, 'NO_SOURCE');
      job.timingPrepareStartedAt = Date.now();
      let retryableError = null;
      for (let index = 0; index < candidates.length; index += 1) {
        if (signal.aborted) throw cancelledError();
        const candidate = candidates[index];
        job.directUrl = !candidate.contentKey && /^https?:\/\//i.test(candidate.url) ? candidate.url : null;
        try {
          await preparePlaySource(job, candidate, signal);
          return;
        } catch (error) {
          if (isCancelled(job, error)) throw cancelledError();
          if (!isRetryablePlaySourceError(error)) throw error;
          retryableError = error;
          job.streaming = false;
          job.streamPath = null;
          job.streamCapable = false;
          await fsp.rm(files.partial, { force: true }).catch(() => {});
          await fsp.rm(files.decrypted, { force: true }).catch(() => {});
          if (index === candidates.length - 1) break;
          job.phase = '切换片源节点';
          job.progress = 3;
          console.warn(`[web] 片源请求失败，自动切换候选地址（${index + 1}/${candidates.length}）sid=${sid} vid=${vid} host=${playHostTarget(candidate.url)?.host || '未知'}: ${safeMessage(error)}`);
        }
      }
      if (round + 1 < SOURCE_RETRY_ROUNDS && retryableError) continue;
      if (retryableError) throw retryableError;
    }
    throw fail('未取得可播放片源', 502, 'NO_SOURCE');
  } catch (error) {
    if (isCancelled(job, error)) {
      job.status = 'cancelled';
      job.error = '已取消';
      job.code = 'CANCELLED';
      metricsStore.increment('jobsCancelled');
      console.log(`[web] 任务已取消 sid=${sid} vid=${vid} mode=${mode} phase=${job.phase}`);
    } else {
      job.status = 'error';
      job.error = userErrorMessage(error);
      job.code = error.code || 'PLAY_FAILED';
      metricsStore.increment('jobsFailed');
      console.error(`[web] 任务失败 sid=${sid} vid=${vid} mode=${mode} phase=${job.phase} code=${job.code}: ${safeMessage(error)}`);
    }
    job.directUrl = null;
    job.streaming = false;
    job.streamPath = null;
    job.streamCapable = false;
    if (jobs.get(key) === job) {
      await fsp.rm(files.partial, { force: true }).catch(() => {});
      await fsp.rm(files.decrypted, { force: true }).catch(() => {});
    }
  } finally {
    running -= 1;
    job.updatedAt = Date.now();
    job.controller = null;
    if (job.status === 'cancelled' && jobs.get(key) === job) jobs.delete(key);
    pump();
    if (job.status === 'ready') sweepCache();
  }
}

function pruneState() {
  const now = Date.now();
  for (const [key, job] of jobs) {
    if ((job.status === 'ready' || job.status === 'error') && now - job.updatedAt > JOB_TTL_MS) {
      jobs.delete(key);
    }
  }
  for (const [key, entry] of CACHEABLE) {
    if (!(entry.expires > now)) CACHEABLE.delete(key);
  }
}

function placeJobInQueue(job) {
  if (job.priority) {
    queue.unshift(job);
    return;
  }
  if (job.prefetch) {
    queue.push(job);
    return;
  }
  const index = queue.findIndex(item => item.status === 'queued' && item.prefetch === true);
  if (index >= 0) queue.splice(index, 0, job);
  else queue.push(job);
}

function hasProcessingForeground() {
  for (const job of jobs.values()) {
    if (job.status === 'processing' && job.prefetch !== true) return true;
  }
  return false;
}

function pump() {
  while (running < settings().maxJobs && queue.length) {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (queue[index].status !== 'queued') queue.splice(index, 1);
    }
    if (!queue.length) break;
    const foregroundRunning = hasProcessingForeground();
    const index = queue.findIndex(job => job.status === 'queued' && (job.prefetch !== true || !foregroundRunning));
    if (index < 0) break;
    const [job] = queue.splice(index, 1);
    running += 1;
    job.status = 'processing';
    job.updatedAt = Date.now();
    runJob(job);
  }
}

function ensureJob(sid, vid, mode = 'transcode', priority = false, owner = '', prefetch = false, refresh = false) {
  const key = `${sid}_${vid}_${mode}`;
  const existing = jobs.get(key);
  if (refresh && existing) {
    if (existing.status === 'queued') {
      const index = queue.indexOf(existing);
      if (index >= 0) queue.splice(index, 1);
    }
    if (existing.status === 'processing') {
      existing.cancelled = true;
      existing.updatedAt = Date.now();
      existing.controller?.abort();
    }
    jobs.delete(key);
  }
  const current = jobs.get(key);
  if (!refresh && current && current.remoteUrl && Date.now() - (current.remoteAt || 0) > 15 * 60 * 1000) {
    jobs.delete(key);
  } else if (current && current.status !== 'error' && current.status !== 'cancelled' && !current.cancelled) {
    if (owner) {
      if (!(current.clients instanceof Set)) current.clients = new Set();
      current.clients.add(owner);
    }
    let reposition = false;
    if (prefetch !== true && current.prefetch === true) {
      current.prefetch = false;
      reposition = true;
    }
    if (priority && current.status === 'queued' && !current.priority) {
      current.priority = true;
      current.prefetch = false;
      reposition = true;
    }
    if (reposition && current.status === 'queued') {
      const index = queue.indexOf(current);
      if (index >= 0) queue.splice(index, 1);
      placeJobInQueue(current);
      pump();
    }
    return current;
  }
  let retrySource = refresh;
  const failedExisting = jobs.get(key);
  if (failedExisting && (failedExisting.status === 'error' || failedExisting.status === 'cancelled' || failedExisting.cancelled)) {
    jobs.delete(key);
    retrySource = failedExisting.status === 'error';
  }
  const cached = getCachedMeta(sid, vid, mode);
  if (!refresh && cached && fs.existsSync(cacheFiles(sid, vid, mode).final)) {
    const ready = {
      sid,
      vid,
      mode,
      tag: cacheTag(mode),
      title: String(cached.title || ''),
      status: 'ready',
      progress: 100,
      phase: '就绪',
      error: null,
      timing: sanitizeJobTiming(cached.timing),
      updatedAt: Date.now(),
      cached: true,
      clients: new Set(),
    };
    jobs.set(key, ready);
    return ready;
  }
  const background = prefetch === true && !priority;
  const job = { sid, vid, mode, tag: cacheTag(mode), priority, prefetch: background, status: 'queued', progress: 0, phase: background ? '后台预取排队中' : '排队中', error: null, retrySource, createdAt: Date.now(), updatedAt: Date.now(), clients: new Set(owner ? [owner] : []) };
  jobs.set(key, job);
  metricsStore.increment('jobsCreated');
  placeJobInQueue(job);
  pump();
  return job;
}

function cancelJobForClient(sid, vid, mode, owner) {
  const key = `${sid}_${vid}_${mode}`;
  const job = jobs.get(key);
  if (!job) return { released: false, reason: 'missing' };
  if (!owner) return { released: false, reason: 'no-client' };
  if (!(job.clients instanceof Set)) job.clients = new Set();
  if (!job.clients.has(owner)) return { released: false, reason: 'not-owner' };
  job.clients.delete(owner);
  if (job.clients.size > 0) return { released: false, reason: 'shared' };
  if (job.status === 'queued') {
    const index = queue.indexOf(job);
    if (index >= 0) queue.splice(index, 1);
    job.status = 'cancelled';
    job.updatedAt = Date.now();
    jobs.delete(key);
    console.log(`[web] 已取消排队任务 sid=${sid} vid=${vid} mode=${mode}`);
    return { released: true, reason: 'queued' };
  }
  if (job.status === 'processing') {
    job.cancelled = true;
    job.updatedAt = Date.now();
    job.controller?.abort();
    console.log(`[web] 已取消进行中任务 sid=${sid} vid=${vid} mode=${mode}`);
    return { released: true, reason: 'processing' };
  }
  return { released: false, reason: job.status };
}

function resetTranscodeJobs() {
  for (const [key, job] of [...jobs]) {
    if (job.mode !== 'transcode') continue;
    if (job.status === 'queued') {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      job.status = 'cancelled';
      job.updatedAt = Date.now();
    } else if (job.status === 'processing') {
      job.cancelled = true;
      job.updatedAt = Date.now();
      job.controller?.abort();
    }
    jobs.delete(key);
  }
}

function retryJobForAdmin(sid, vid, mode = 'transcode') {
  const key = `${sid}_${vid}_${mode}`;
  const existing = jobs.get(key);
  if (existing && (existing.status === 'processing' || existing.status === 'queued')) {
    return { retried: false, reason: 'busy' };
  }
  if (existing) jobs.delete(key);
  const job = ensureJob(sid, vid, mode, false);
  return { retried: true, status: job.status };
}

function cancelJobForAdmin(sid, vid, mode = 'transcode') {
  const key = `${sid}_${vid}_${mode}`;
  const job = jobs.get(key);
  if (!job) return { cancelled: false, reason: 'missing' };
  if (job.status === 'queued') {
    const index = queue.indexOf(job);
    if (index >= 0) queue.splice(index, 1);
    job.status = 'cancelled';
    job.updatedAt = Date.now();
    jobs.delete(key);
    return { cancelled: true, reason: 'queued' };
  }
  if (job.status === 'processing') {
    job.cancelled = true;
    job.updatedAt = Date.now();
    job.controller?.abort();
    return { cancelled: true, reason: 'processing' };
  }
  return { cancelled: false, reason: job.status };
}

function publicJob(job) {
  const ready = job.status === 'ready';
  const suffix = job.mode === 'direct' ? '?mode=direct' : '';
  const streamBase = `/api/stream/${job.sid}/${job.vid}${suffix}`;
  let streamUrl = null;
  if (job.streamCapable) {
    if (ready) streamUrl = streamBase;
    else if (job.streaming) streamUrl = `${streamBase}${suffix ? '&' : '?'}live=1`;
  }
  return {
    sid: job.sid,
    vid: job.vid,
    mode: job.mode || 'transcode',
    status: job.status,
    progress: Math.round(job.progress || 0),
    phase: job.phase,
    error: job.error || null,
    code: job.code || null,
    directUrl: job.directUrl || null,
    streamUrl,
    url: ready ? (job.remoteUrl || streamBase) : null,
    timing: sanitizeJobTiming(job.timing),
  };
}

function cached(key, ms, loader) {
  const entry = CACHEABLE.get(key);
  if (entry && entry.expires > Date.now()) return Promise.resolve(entry.value);
  const promise = Promise.resolve().then(loader).then((value) => {
    CACHEABLE.set(key, { value, expires: Date.now() + ms });
    return value;
  }).catch((error) => {
    CACHEABLE.delete(key);
    throw error;
  });
  CACHEABLE.set(key, { value: promise, expires: Date.now() + ms });
  return promise;
}

function normalizedTitle(title) {
  return String(title || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

// 除「第N季／（N）」外，红果常见「剧名3」这种尾部数字表示续季，这里一并归族。
function webSeason(title) {
  const text = normalizedTitle(title);
  const parsed = seasonTitle(text);
  if (parsed.explicit && !parsed.invalid) return parsed;
  const match = text.match(/^(.*[^\d])([2-9])$/);
  if (match && match[1].length >= 2) return { base: match[1], season: Number(match[2]), explicit: true };
  return parsed;
}

function withSeason(item) {
  const parsed = webSeason(item.title || '');
  if (!parsed.base || parsed.invalid) return { ...item, family: '', season: 0, seasonExplicit: false };
  return { ...item, family: parsed.base, season: parsed.season, seasonExplicit: parsed.explicit === true };
}

async function getFeed(page, category, genre) {
  const raw = await catalog.browseList({ category, page, genre: genre || '' });
  const result = raw?.response || raw;
  if (!result.success) throw fail(result.error || '目录加载失败', 502, result.code);
  return {
    results: (result.results || []).map((item) => withSeason({
      sid: item.series_id,
      title: item.series_title,
      cover: item.cover,
      description: item.description,
      tags: item.tags || [],
      episodes: item.episode_count,
    })),
    genres: result.genres || [],
    hasMore: result.hasMore === true,
    page,
  };
}

async function getSeries(sid) {
  const result = await hongguo.fetchEpisodeList(sid, { deadline: Date.now() + 25000 });
  if (String(result.series_id) !== sid || !Array.isArray(result.episodes) || !result.episodes.length) {
    throw fail('剧集目录无效', 502, 'BAD_SERIES');
  }
  let description = String(result.series_intro || '');
  if (!description) {
    try {
      const details = await fetchPublicDetails(sid);
      if (details?.success && details.description) description = String(details.description);
    } catch {
      // 简介缺失不影响播放
    }
  }
  const playableCount = result.episodes.filter((episode) => String(episode.vid || '')).length;
  const declaredTotal = Math.max(Number(result.declared_total) || 0, result.episodes.length);
  const optionalCount = (value) => {
    if (value == null || value === '') return null;
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : null;
  };
  const likeCount = optionalCount(result.like_count);
  return {
    sid,
    title: String(result.series_title || '未命名短剧'),
    cover: String(result.cover || ''),
    description,
    total: result.episodes.length,
    declaredTotal,
    playableCount,
    restricted: result.episodes.length < declaredTotal,
    ...(likeCount !== null ? { likeCount } : {}),
    episodes: result.episodes.map((episode, index) => {
      const episodeLikeCount = optionalCount(episode.like_count);
      return {
        vid: String(episode.vid),
        index: index + 1,
        title: episode.title || `第${index + 1}集`,
        webAvailable: Boolean(String(episode.vid || '')),
        commentCount: optionalCount(episode.comment_count),
        ...(episodeLikeCount !== null ? { likeCount: episodeLikeCount } : {}),
      };
    }),
  };
}

const APP_SEARCH_SESSIONS = new Map();
const APP_SEARCH_SESSION_TTL = 5 * 60 * 1000;
const APP_SEARCH_SESSION_LIMIT = 32;

function emptySearchPage(page) {
  return { results: [], page, hasMore: false };
}

// App 搜索第 2 页起必须带上第 1 页返回的 cursor，否则会报游标失效。
// 这里按关键词缓存每页的下一跳游标，既能支撑 Web「加载更多」，也能让合集跨页收集全部季。
async function searchAppPaged(keyword, page, deadline = 0) {
  const target = Number(page) || 1;
  const key = normalizedTitle(keyword);
  let session = APP_SEARCH_SESSIONS.get(key);
  if (!session || session.expires <= Date.now() || target === 1) {
    session = { cursors: [null], lastFetched: 0, exhaustedAt: 0, expires: 0 };
    APP_SEARCH_SESSIONS.set(key, session);
    if (APP_SEARCH_SESSIONS.size > APP_SEARCH_SESSION_LIMIT) {
      const oldest = APP_SEARCH_SESSIONS.keys().next().value;
      if (oldest !== key) APP_SEARCH_SESSIONS.delete(oldest);
    }
  }
  session.expires = Date.now() + APP_SEARCH_SESSION_TTL;
  if (session.exhaustedAt && target > session.exhaustedAt) return emptySearchPage(target);
  for (let current = session.lastFetched + 1; current < target; current += 1) {
    if (session.exhaustedAt && current > session.exhaustedAt) return emptySearchPage(target);
    const cursor = current === 1 ? null : session.cursors[current - 1];
    if (current > 1 && !cursor) {
      session.exhaustedAt = session.exhaustedAt || current - 1;
      return emptySearchPage(target);
    }
    const result = await searchApp(keyword, { page: current, cursor, deadline });
    session.lastFetched = current;
    if (result.hasMore && result.cursor) {
      session.cursors[current] = result.cursor;
    } else {
      session.cursors[current] = null;
      session.exhaustedAt = current;
      return emptySearchPage(target);
    }
  }
  const cursor = target === 1 ? null : session.cursors[target - 1];
  if (target > 1 && !cursor) {
    session.exhaustedAt = session.exhaustedAt || target - 1;
    return emptySearchPage(target);
  }
  const result = await searchApp(keyword, { page: target, cursor, deadline });
  session.lastFetched = Math.max(session.lastFetched, target);
  if (result.hasMore && result.cursor) {
    session.cursors[target] = result.cursor;
  } else {
    session.cursors[target] = null;
    session.exhaustedAt = target;
  }
  return result;
}

const SEARCH_FILL_MIN = 8;
const SEARCH_FILL_MAX_APP_PAGES = 3;
const SEARCH_APP_DEADLINE_MS = 8000;

async function searchOnce(keyword, page) {
  const appDeadline = Date.now() + SEARCH_APP_DEADLINE_MS;
  const webPromise = searchHongguo(keyword, { page, retries: 1, deadline: Date.now() + 15000 }).then(
    value => ({ status: 'fulfilled', value }),
    reason => ({ status: 'rejected', reason }),
  );
  let appValue = null;
  let appError = null;
  const appPages = [];
  try {
    appValue = await searchAppPaged(keyword, page, appDeadline);
    appPages.push(appValue);
    let collected = appValue.results || [];
    let lastPage = Number(appValue.page) || page;
    while (
      collected.length < SEARCH_FILL_MIN
      && appValue.hasMore
      && appPages.length < SEARCH_FILL_MAX_APP_PAGES
      && appDeadline - Date.now() > 250
    ) {
      let next;
      try {
        next = await searchAppPaged(keyword, lastPage + 1, appDeadline);
      } catch {
        break;
      }
      appPages.push(next);
      collected = collected.concat(next.results || []);
      appValue = next;
      lastPage = Number(next.page) || lastPage + 1;
    }
  } catch (error) {
    appError = error;
  }
  const web = await webPromise;
  const appOk = !appError && appValue != null;
  const webOk = web.status === 'fulfilled';
  if (!appOk && !webOk) {
    throw fail('搜索暂不可用，请稍后重试', 502, 'SEARCH_FAILED');
  }
  const appList = appPages.flatMap(entry => entry.results || []);
  const webList = webOk ? web.value.results || [] : [];
  const rich = new Map();
  for (const item of webList) {
    rich.set(String(item.series_id), {
      cover: item.cover || '',
      description: item.description || '',
      tags: item.tags || [],
      title: item.series_title || '',
      rating: item.rating,
      heat: item.heat,
      like_count: item.like_count,
      favorite_count: item.favorite_count,
    });
  }
  const ordered = appList.length ? appList : webList;
  const results = [];
  const seen = new Set();
  for (const item of ordered) {
    const sid = String(item.series_id);
    if (!/^\d{1,30}$/.test(sid) || seen.has(sid)) continue;
    seen.add(sid);
    const extra = rich.get(sid) || {};
    const tags = [];
    for (const tag of [...(item.tags || []), ...(extra.tags || [])]) {
      if (tag && !tags.includes(tag)) tags.push(tag);
    }
    const rating = item.rating ?? extra.rating;
    const heat = item.heat || extra.heat || '';
    const likeCount = item.like_count ?? extra.like_count;
    const favoriteCount = item.favorite_count ?? extra.favorite_count;
    results.push({
      sid,
      title: item.series_title || extra.title || '未命名短剧',
      cover: extra.cover || item.cover || '',
      description: extra.description || item.description || '',
      tags,
      episodes: Number(item.episode_count) || 0,
      ...(rating != null ? { rating } : {}),
      ...(heat ? { heat } : {}),
      ...(likeCount != null ? { like_count: likeCount } : {}),
      ...(favoriteCount != null ? { favorite_count: favoriteCount } : {}),
    });
  }
  const ranked = rankSearchResults(results, keyword).map(withSeason);
  return {
    results: ranked,
    page: appOk ? (Number(appValue.page) || page) : page,
    hasMore: appOk ? appValue.hasMore === true : web.value.hasMore === true,
  };
}

// App 搜索前面若干页可能全是广告/搜索建议而被过滤成空页（如「少夫人」首页为空），
// 直接返回空结果会让前端误以为没有结果；这里向后跳过空页，并返回实际页码。
async function getSearch(keyword, page) {
  let current = Number(page) || 1;
  let data = await searchOnce(keyword, current);
  current = Number(data.page) || current;
  for (let attempt = 0; attempt < 5 && !data.results.length && data.hasMore; attempt += 1) {
    current += 1;
    data = await searchOnce(keyword, current);
    current = Number(data.page) || current;
  }
  return { ...data, page: current };
}

async function getSeasons(sid) {
  const series = await cached(`series:${sid}`, 600000, () => getSeries(sid));
  const parsed = webSeason(series.title || '');
  if (!parsed.base || parsed.invalid) {
    return { base: '', seasons: [{ sid, title: series.title, season: 1, total: series.total, cover: series.cover }] };
  }
  // 同一族剧的季列表按完整族名共享缓存，避免从不同季进入时重复搜索。
  const familySeasons = await cached(`seasons-family:${parsed.base}`, 600000, async () => {
    const collected = new Map();
    const add = (item) => {
      const id = String(item?.sid || '');
      if (!/^\d{1,30}$/.test(id)) return;
      const info = webSeason(item.title || '');
      if (!info.base || info.invalid || info.base !== parsed.base) return;
      if (collected.has(id)) return;
      collected.set(id, {
        sid: id,
        title: item.title || series.title,
        season: info.season,
        total: Number(item.episodes ?? item.total) || 0,
        cover: item.cover || '',
      });
    };
    add({ sid, title: series.title, total: series.total, cover: series.cover });
    // App 搜索对「完整剧名」往往只返回同名词条，带「第N季」的续季要用剧名片段才搜得到；
    // 这里用去标点后的各个片段分别搜索，再按完整族名过滤，避免漏季。
    const terms = [...new Set(parsed.base.split(/[^\p{L}\p{N}]+/u).filter((term) => term.length >= 2))];
    terms.sort((left, right) => right.length - left.length);
    const collect = async (query, maxPages) => {
      let misses = 0;
      for (let page = 1; page <= maxPages; page += 1) {
        let data;
        try {
          data = await cached(`season-search:${query}:${page}`, 300000, () => searchAppPaged(query, page));
        } catch {
          break;
        }
        const before = collected.size;
        for (const item of data.results || []) {
          add({
            sid: item.series_id,
            title: item.series_title,
            cover: item.cover,
            episodes: item.episode_count,
          });
        }
        // 搜索结果按相关度排序，同族续季集中在前面几页；连续两页没有新季才停止翻页，
        // 避免第一页恰好被同名词条占满而漏掉第二页的续季。
        misses = collected.size > before ? 0 : misses + 1;
        if (misses >= 2 || data.hasMore !== true) break;
      }
    };
    for (const term of terms.slice(0, 3)) {
      await collect(term, 4);
      // 完整剧名往往只命中正片，续季标题带「第N季」，需补搜带「第」或「季」的查询。
      // 当前条目本身可能是第二季及以后，不能只按已收集数量判断是否还需要补搜。
      await collect(`${term}第`, 3);
      if (collected.size <= 1) await collect(`${term} 季`, 2);
      // 已找到同族续季就不必再用其它片段重复搜索。
      if (collected.size > 1) break;
    }
    return [...collected.values()].sort((left, right) => left.season - right.season);
  });
  const merged = new Map(familySeasons.map((item) => [String(item.sid), item]));
  merged.set(String(sid), {
    sid: String(sid),
    title: series.title,
    season: parsed.season,
    total: series.total,
    cover: series.cover,
  });
  return { base: parsed.base, seasons: [...merged.values()].sort((left, right) => left.season - right.season) };
}

function normalizeLocalHistoryForUpload(history) {
  const deduped = new Map();
  for (const raw of Array.isArray(history) ? history.slice(0, 200) : []) {
    const sid = String(raw?.sid ?? raw?.series_id ?? '');
    if (!/^\d{6,30}$/.test(sid)) continue;
    const epIndex = Number(raw?.epIndex ?? raw?.vid_index);
    const time = Number(raw?.time ?? raw?.currentTime);
    const duration = Number(raw?.duration);
    const updatedAt = Number(raw?.updatedAt);
    if (!Number.isInteger(epIndex) || epIndex < 1 || !Number.isFinite(time) || time < 0 || !Number.isFinite(updatedAt) || updatedAt <= 0) continue;
    const previous = deduped.get(sid);
    if (previous && previous.updatedAt >= updatedAt) continue;
    const vid = String(raw?.vid || '');
    deduped.set(sid, {
      sid,
      epIndex,
      time,
      duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
      updatedAt,
      title: typeof raw?.title === 'string' ? raw.title.trim().slice(0, 120) : '',
      vid: /^\d{1,30}$/.test(vid) ? vid : '',
      total: Number(raw?.total) || 0,
    });
  }
  return [...deduped.values()].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, 50);
}

async function buildHongguoUploadItems(entries) {
  const items = [];
  for (const entry of entries) {
    let series = null;
    let vid = entry.vid;
    if (!vid) {
      try {
        series = await cached(`series:${entry.sid}`, 600000, () => getSeries(entry.sid));
      } catch {
        continue;
      }
      const episode = (series?.episodes || []).find((item) => Number(item.index) === entry.epIndex)
        || series?.episodes?.[entry.epIndex - 1];
      vid = String(episode?.vid || '');
    }
    if (!/^\d{1,30}$/.test(vid)) continue;
    items.push({
      series_id: entry.sid,
      series_title: entry.title || series?.title || `剧集 ${entry.sid}`,
      item_id: vid,
      vid_index: entry.epIndex,
      currentTime: entry.time,
      duration: entry.duration,
      total: Math.max(entry.total, Number(series?.total) || 0, entry.epIndex),
      updatedAt: entry.updatedAt,
    });
  }
  return items;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(response, status, value) {
  if (response.headersSent) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

function sendFile(response, request, file) {
  const stat = fs.statSync(file);
  const range = request.headers.range;
  const ext = path.extname(file).toLowerCase();
  const cacheControl = ext === '.mp4'
    ? 'public, max-age=3600'
    : file.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
  const baseHeaders = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
    'Accept-Ranges': 'bytes',
  };
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) return sendJson(response, 416, { success: false, error: '范围无效' });
    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : stat.size - 1;
    if (!match[1] && match[2]) {
      start = Math.max(0, stat.size - Number(match[2]));
      end = stat.size - 1;
    }
    if (start >= stat.size || end >= stat.size || start > end) {
      response.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return response.end();
    }
    response.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    });
    if (request.method === 'HEAD') return response.end();
    return fs.createReadStream(file, { start, end }).pipe(response);
  }
  response.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
  if (request.method === 'HEAD') return response.end();
  return fs.createReadStream(file).pipe(response);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function requestOrigin(request) {
  const host = String(request.headers['x-forwarded-host'] || request.headers.host || 'localhost')
    .split(',')[0]
    .trim();
  let proto = String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (!proto) proto = /^(localhost|127\.0\.0\.1|\[::1\])(?::|$)/.test(host) ? 'http' : 'https';
  return `${proto}://${host}`;
}

const SEO_START = '<!-- seo:start -->';
const SEO_END = '<!-- seo:end -->';
const HOME_TITLE = '漫潮短剧 - 免费短剧在线观看，热门短剧全集高清播放';
const HOME_DESCRIPTION = '漫潮短剧提供热门短剧、漫剧、AI剧免费在线观看，支持高清流畅播放、选集、合集与多端同步观看。';

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  }[ch]));
}

function seoJsonLd(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function renderSeoHead({ title, description, canonical, image = '', type = 'website', robots = 'index,follow,max-image-preview:large', jsonLd = null }) {
  const tags = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta name="robots" content="${escapeHtml(robots)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    '<meta property="og:locale" content="zh_CN" />',
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:type" content="${escapeHtml(type)}" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    image ? `<meta property="og:image" content="${escapeHtml(image)}" />` : '',
    image ? `<meta property="og:image:secure_url" content="${escapeHtml(image)}" />` : '',
    image ? `<meta property="og:image:alt" content="${escapeHtml(title)}" />` : '',
    image ? '<meta name="twitter:card" content="summary_large_image" />' : '<meta name="twitter:card" content="summary" />',
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    image ? `<meta name="twitter:image" content="${escapeHtml(image)}" />` : '',
    jsonLd ? `<script type="application/ld+json">${seoJsonLd(jsonLd)}</script>` : '',
  ].filter(Boolean);
  return tags.join('\n    ');
}

function injectSeoHead(html, tags) {
  const start = html.indexOf(SEO_START);
  const end = html.indexOf(SEO_END);
  if (start >= 0 && end > start) {
    return `${html.slice(0, start + SEO_START.length)}\n    ${tags}\n  ${html.slice(end)}`;
  }
  return html.replace('</head>', `    ${SEO_START}\n    ${tags}\n    ${SEO_END}\n  </head>`);
}

function sendSeoHtml(request, response, file, url, pathname) {
  const origin = requestOrigin(request);
  const isAdmin = pathname === '/admin' || pathname.startsWith('/admin/');
  let seo;
  if (isAdmin) {
    seo = {
      title: `管理后台 - ${SITE_NAME}`,
      description: `${SITE_NAME}管理后台`,
      canonical: `${origin}/admin`,
      robots: 'noindex,nofollow,noarchive',
    };
  } else {
    const sid = String(url.searchParams.get('sid') || '');
    if (/^\d{1,30}$/.test(sid)) {
      const ep = Math.max(1, Math.min(9999, Number(url.searchParams.get('ep')) || 1));
      const rawTitle = String(url.searchParams.get('title') || '').trim().slice(0, 80) || SITE_NAME;
      const rawDesc = String(url.searchParams.get('desc') || '').trim().slice(0, 120);
      const cover = String(url.searchParams.get('cover') || '');
      const image = /^https:\/\//i.test(cover) ? `${origin}/api/image?url=${encodeURIComponent(cover)}` : '';
      const episodeTitle = `${rawTitle} 第${ep}集`;
      const title = `${episodeTitle} - ${SITE_NAME}`;
      const description = rawDesc ? `${rawDesc} · ${SITE_NAME}` : `${episodeTitle}，${SITE_NAME}免费在线观看`;
      const canonical = `${origin}/?sid=${sid}&ep=${ep}`;
      seo = {
        title,
        description,
        canonical,
        image,
        type: 'video.episode',
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'VideoObject',
          name: episodeTitle,
          description,
          url: canonical,
          ...(image ? { thumbnailUrl: image } : {}),
          episodeNumber: ep,
          partOfSeries: { '@type': 'CreativeWorkSeries', name: rawTitle },
          inLanguage: 'zh-CN',
          isFamilyFriendly: true,
          publisher: { '@type': 'Organization', name: SITE_NAME, url: origin },
          potentialAction: { '@type': 'WatchAction', target: canonical },
        },
      };
    } else {
      seo = {
        title: HOME_TITLE,
        description: HOME_DESCRIPTION,
        canonical: `${origin}/`,
        jsonLd: {
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'WebSite',
              '@id': `${origin}/#website`,
              url: `${origin}/`,
              name: SITE_NAME,
              alternateName: `${SITE_NAME}在线观看`,
              description: HOME_DESCRIPTION,
              inLanguage: 'zh-CN',
              publisher: { '@id': `${origin}/#organization` },
            },
            {
              '@type': 'Organization',
              '@id': `${origin}/#organization`,
              name: SITE_NAME,
              url: `${origin}/`,
            },
          ],
        },
      };
    }
  }
  const html = injectSeoHead(fs.readFileSync(file, 'utf8'), renderSeoHead(seo));
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': isAdmin ? 'no-store' : 'no-cache',
    'Content-Length': Buffer.byteLength(html),
  });
  response.end(html);
}

function sendRobotsTxt(request, response) {
  const origin = requestOrigin(request);
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /admin/',
    'Disallow: /api/',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
  response.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
    'Content-Length': Buffer.byteLength(body),
  });
  if (request.method === 'HEAD') return response.end();
  return response.end(body);
}

function sendSitemapXml(request, response) {
  const origin = requestOrigin(request);
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    '  <url>',
    `    <loc>${escapeXml(`${origin}/`)}</loc>`,
    '    <changefreq>daily</changefreq>',
    '    <priority>1.0</priority>',
    '  </url>',
    '</urlset>',
    '',
  ].join('\n');
  response.writeHead(200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
    'Content-Length': Buffer.byteLength(body),
  });
  if (request.method === 'HEAD') return response.end();
  return response.end(body);
}

async function serveStatic(request, response, pathname, url) {
  let file = path.join(DIST, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(DIST)) throw fail('路径无效', 403);
  try {
    if (!fs.statSync(file).isFile()) throw new Error('not file');
  } catch {
    file = path.join(DIST, 'index.html');
    if (!fs.existsSync(file)) throw fail('前端尚未构建，请运行 npm run build:web', 404);
  }
  if (path.basename(file) === 'index.html') {
    sendSeoHtml(request, response, file, url, pathname);
    return;
  }
  sendFile(response, request, file);
}

process.on('unhandledRejection', (error) => {
  console.error(`[web] 未处理的异步异常：${safeMessage(error)}`);
});

async function handleHongguoLoginRoutes(request, response, pathname, basePath, { audit = false } = {}) {
  const prefix = `${basePath}/login/`;
  if (!pathname.startsWith(prefix)) return false;
  const action = pathname.slice(prefix.length);
  const method = request.method;
  const recordLogin = (data) => {
    if (!audit || !(data?.signedIn || data?.status === 'signed-in')) return;
    recordAudit(request, 'hongguo.login', { target: data?.account?.nickname || data?.account?.userId || '红果账号' });
  };
  if (action === 'start' && method === 'POST') {
    try {
      const data = await hongguoAccount.startLogin();
      sendJson(response, 200, { success: true, ...data });
      return true;
    } catch (error) {
      throw fail(safeMessage(error, '获取红果登录二维码失败'), 502, 'HONGGUO_LOGIN_FAILED');
    }
  }
  if (action === 'poll' && method === 'POST') {
    requireJson(request);
    const body = await readJsonBody(request);
    try {
      const data = await hongguoAccount.pollLogin(body.loginId);
      recordLogin(data);
      sendJson(response, 200, { success: true, ...data });
      return true;
    } catch (error) {
      throw fail(safeMessage(error, '查询红果登录状态失败'), 502, 'HONGGUO_LOGIN_FAILED');
    }
  }
  if (action === 'cookie' && method === 'POST') {
    requireJson(request);
    const body = await readJsonBody(request);
    try {
      const data = await hongguoAccount.completeWebLogin(body.cookie);
      recordLogin(data);
      sendJson(response, 200, { success: true, ...data });
      return true;
    } catch (error) {
      throw fail(safeMessage(error, '红果 Cookie 登录失败'), 502, 'HONGGUO_LOGIN_FAILED');
    }
  }
  if (action === 'cancel' && method === 'POST') {
    requireJson(request);
    const body = await readJsonBody(request);
    const data = await hongguoAccount.cancelLogin(body.loginId);
    sendJson(response, 200, { success: true, ...data });
    return true;
  }
  if (action === 'regions' && method === 'GET') {
    try {
      const data = await hongguoAccount.getLoginRegions();
      sendJson(response, 200, { success: true, ...data });
      return true;
    } catch (error) {
      throw fail(safeMessage(error, '获取区号列表失败'), 502, 'HONGGUO_LOGIN_FAILED');
    }
  }
  if (action === 'sms/send' && method === 'POST') {
    requireJson(request);
    const body = await readJsonBody(request);
    try {
      const data = await hongguoAccount.sendSmsCode(body.regionCode, body.phone);
      sendJson(response, 200, { success: true, ...data });
      return true;
    } catch (error) {
      throw fail(safeMessage(error, '发送短信验证码失败'), 502, 'HONGGUO_LOGIN_FAILED');
    }
  }
  if (action === 'sms' && method === 'POST') {
    requireJson(request);
    const body = await readJsonBody(request);
    try {
      const data = await hongguoAccount.loginWithSms({
        regionCode: body.regionCode,
        phone: body.phone,
        code: body.code,
      });
      recordLogin(data);
      sendJson(response, 200, { success: true, ...data });
      return true;
    } catch (error) {
      throw fail(safeMessage(error, '红果短信登录失败'), 502, 'HONGGUO_LOGIN_FAILED');
    }
  }
  if (action === 'sms/verify' && method === 'POST') {
    try {
      const data = await hongguoAccount.verifySmsMfa();
      recordLogin(data);
      sendJson(response, 200, { success: true, ...data });
      return true;
    } catch (error) {
      throw fail(safeMessage(error, '验证上行短信失败'), 502, 'HONGGUO_LOGIN_FAILED');
    }
  }
  if (action === 'sms/cancel' && method === 'POST') {
    const data = await hongguoAccount.cancelSmsLogin();
    sendJson(response, 200, { success: true, ...data });
    return true;
  }
  return false;
}

const server = http.createServer(async (request, response) => {
  let metricPath = '';
  try {
    const url = new URL(request.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) {
      metricPath = pathname;
      metricsStore.increment('apiRequests');
      response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    if (pathname === '/admin/') {
      response.writeHead(308, { Location: '/admin' });
      return response.end();
    }
    if (pathname === '/admin') {
      response.setHeader('X-Frame-Options', 'DENY');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Robots-Tag', 'noindex, nofollow');
      response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    }
    if (pathname.startsWith('/api/admin/')) {
      response.setHeader('X-Frame-Options', 'DENY');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Cache-Control', 'no-store');
    }
    if (!pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(request.method)) throw fail('方法不允许', 405);
      if (pathname === '/robots.txt') return sendRobotsTxt(request, response);
      if (pathname === '/sitemap.xml') return sendSitemapXml(request, response);
      return await serveStatic(request, response, pathname, url);
    }

    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (pathname === '/api/health') return sendJson(response, 200, { success: true, status: 'ok' });

    if (request.method === 'GET' && pathname === '/api/site-config') {
      return sendJson(response, 200, { success: true, ...settingsStore.publicConfig() });
    }

    if (request.method === 'POST' && pathname === '/api/presence') {
      const account = accountStore.authenticate(sessionToken(request));
      touchPresence(requestClientId(request), account?.id || null);
      return sendJson(response, 200, { success: true });
    }

    if (request.method === 'POST' && pathname === '/api/admin/setup') {
      if (adminConfigured()) throw fail('管理员账号已设置，请直接登录', 409, 'ADMIN_ALREADY_CONFIGURED');
      if (adminSetupBusy) throw fail('管理员账号正在初始化，请稍后再试', 409, 'ADMIN_SETUP_IN_PROGRESS');
      adminSetupBusy = true;
      try {
        checkAuthRate(request, 'admin-setup');
        requireJson(request);
        const body = await readJsonBody(request);
        if (adminConfigured()) throw fail('管理员账号已设置，请直接登录', 409, 'ADMIN_ALREADY_CONFIGURED');
        const nextUsername = normalizeAdminUsername(body.username);
        validateAdminUsername(nextUsername);
        if (accountStore.hasAccountUsername(nextUsername)) {
          throw fail('该账号名已被前台用户使用，请更换管理员账号名', 409, 'ADMIN_USERNAME_TAKEN');
        }
        const nextPassword = String(body.newPassword || '');
        if (nextPassword.length < 8 || nextPassword.length > 128) {
          throw fail('管理员密码需为 8 至 128 位字符', 400, 'ADMIN_PASSWORD_INVALID');
        }
        try {
          saveAdminUsername(nextUsername);
        } catch (error) {
          console.warn(`[admin] 管理员账号名文件写入失败：${safeMessage(error)}`);
          throw fail('管理员账号名保存失败，请检查数据目录写入权限', 500, 'ADMIN_USERNAME_SAVE_FAILED');
        }
        try {
          saveAdminPassword(nextPassword);
        } catch (error) {
          console.warn(`[admin] 管理员密码文件写入失败：${safeMessage(error)}`);
          throw fail('管理员密码保存失败，请检查数据目录写入权限', 500, 'ADMIN_PASSWORD_SAVE_FAILED');
        }
        adminUsername = nextUsername;
        adminPassword = nextPassword;
        pruneAdminSessions();
        const token = crypto.randomBytes(32).toString('base64url');
        adminSessionStore.create(adminSessionHash(token), Date.now() + ADMIN_SESSION_TTL_MS);
        response.setHeader('Set-Cookie', adminCookie(request, token, Math.floor(ADMIN_SESSION_TTL_MS / 1000)));
        recordAudit(request, 'admin.setup', { target: adminUsername, detail: '完成首次初始化并设置管理员账号' });
        return sendJson(response, 200, { success: true, configured: true, authenticated: true, username: adminUsername });
      } finally {
        adminSetupBusy = false;
      }
    }

    if (request.method === 'POST' && pathname === '/api/admin/login') {
      if (!adminConfigured()) throw fail('管理员后台尚未初始化，请先设置管理员账号', 503, 'ADMIN_DISABLED');
      checkAuthRate(request, 'admin-login');
      requireJson(request);
      const body = await readJsonBody(request);
      if (!adminCredentialsMatch(body.username, body.password)) {
        recordAuthFailure(authRateKey(request, 'admin-login'));
        recordAudit(request, 'admin.login', { result: 'failure', detail: '管理员账号名或密码错误' });
        throw fail('管理员账号名或密码错误', 401, 'INVALID_ADMIN_CREDENTIALS');
      }
      authFailures.delete(authRateKey(request, 'admin-login'));
      pruneAdminSessions();
      const token = crypto.randomBytes(32).toString('base64url');
      adminSessionStore.create(adminSessionHash(token), Date.now() + ADMIN_SESSION_TTL_MS);
      response.setHeader('Set-Cookie', adminCookie(request, token, Math.floor(ADMIN_SESSION_TTL_MS / 1000)));
      recordAudit(request, 'admin.login', { target: adminUsername, detail: '登录成功' });
      return sendJson(response, 200, { success: true, configured: true, authenticated: true, username: adminUsername });
    }

    if (request.method === 'POST' && pathname === '/api/admin/logout') {
      const token = adminToken(request);
      if (token) {
        adminSessionStore.remove(adminSessionHash(token));
        recordAudit(request, 'admin.logout', { target: '管理员' });
      }
      response.setHeader('Set-Cookie', adminCookie(request, '', 0));
      return sendJson(response, 200, { success: true });
    }

    if (request.method === 'GET' && pathname === '/api/admin/session') {
      const authenticated = isAdminRequest(request);
      return sendJson(response, 200, {
        success: true,
        configured: adminConfigured(),
        authenticated,
        username: authenticated ? adminUsername : '',
        suggestedUsername: !adminConfigured() ? adminUsername : '',
      });
    }

    if (pathname.startsWith('/api/admin/')) {
      requireAdmin(request);
      if (await handleHongguoLoginRoutes(request, response, pathname, '/api/admin/hongguo', { audit: true })) return;

      if (request.method === 'POST' && pathname === '/api/admin/password') {
        checkAuthRate(request, 'admin-password');
        requireJson(request);
        const body = await readJsonBody(request);
        if (!adminPasswordMatches(body.currentPassword)) {
          recordAuthFailure(authRateKey(request, 'admin-password'));
          recordAudit(request, 'admin.password_change', { target: '管理员', result: 'failure', detail: '当前密码错误' });
          throw fail('当前管理员密码错误', 401, 'INVALID_ADMIN_PASSWORD');
        }
        const nextPassword = String(body.newPassword || '');
        if (nextPassword.length < 8 || nextPassword.length > 128) {
          throw fail('新密码需为 8 至 128 位字符', 400, 'ADMIN_PASSWORD_INVALID');
        }
        saveAdminPassword(nextPassword);
        adminPassword = nextPassword;
        adminSessionStore.clear();
        accountStore.revokeAdminProfileSessions(adminUsername);
        authFailures.delete(authRateKey(request, 'admin-password'));
        response.setHeader('Set-Cookie', adminCookie(request, '', 0));
        recordAudit(request, 'admin.password_change', { target: adminUsername, detail: '修改管理员密码并退出全部后台与管理员前台会话' });
        return sendJson(response, 200, { success: true });
      }

      if (request.method === 'POST' && pathname === '/api/admin/username') {
        checkAuthRate(request, 'admin-username');
        requireJson(request);
        const body = await readJsonBody(request);
        if (!adminPasswordMatches(body.currentPassword)) {
          recordAuthFailure(authRateKey(request, 'admin-username'));
          recordAudit(request, 'admin.username_change', { target: adminUsername, result: 'failure', detail: '当前密码错误' });
          throw fail('当前管理员密码错误', 401, 'INVALID_ADMIN_PASSWORD');
        }
        const nextUsername = normalizeAdminUsername(body.newUsername);
        validateAdminUsername(nextUsername);
        if (accountStore.hasAccountUsername(nextUsername, adminUsername)) {
          throw fail('该账号名已被前台用户使用，请更换管理员账号名', 409, 'ADMIN_USERNAME_TAKEN');
        }
        const previousUsername = adminUsername;
        try {
          saveAdminUsername(nextUsername);
        } catch (error) {
          console.warn(`[admin] 管理员账号名文件写入失败：${safeMessage(error)}`);
          throw fail('管理员账号名保存失败，请检查数据目录写入权限', 500, 'ADMIN_USERNAME_SAVE_FAILED');
        }
        adminUsername = nextUsername;
        accountStore.renameAdminProfile(previousUsername, nextUsername);
        adminSessionStore.clear();
        authFailures.delete(authRateKey(request, 'admin-username'));
        response.setHeader('Set-Cookie', adminCookie(request, '', 0));
        recordAudit(request, 'admin.username_change', { target: adminUsername, detail: '修改管理员账号名并退出全部后台与管理员前台会话' });
        return sendJson(response, 200, { success: true, username: adminUsername });
      }

      if (request.method === 'POST' && pathname === '/api/admin/logout-all') {
        const count = adminSessionStore.count();
        adminSessionStore.clear();
        response.setHeader('Set-Cookie', adminCookie(request, '', 0));
        recordAudit(request, 'admin.logout_all', { target: '管理员', detail: `退出 ${count} 个后台会话` });
        return sendJson(response, 200, { success: true, removed: count });
      }

      if (request.method === 'GET' && pathname === '/api/admin/update') {
        return sendJson(response, 200, { success: true, ...webUpdater.getState() });
      }

      if (request.method === 'POST' && pathname === '/api/admin/update/check') {
        try {
          const result = await webUpdater.check();
          recordAudit(request, 'system.update_check', {
            target: '系统更新',
            detail: result.updateAvailable
              ? `发现新版本 v${result.latestVersion}（当前 v${result.currentVersion}）`
              : `当前已是最新版本 v${result.currentVersion}`,
          });
          return sendJson(response, 200, { success: true, ...webUpdater.getState(), check: result });
        } catch (error) {
          recordAudit(request, 'system.update_check', { target: '系统更新', result: 'failure', detail: error.message });
          throw error;
        }
      }

      if (request.method === 'POST' && pathname === '/api/admin/update/upgrade') {
        requireJson(request);
        const body = await readJsonBody(request);
        if (body?.confirm !== true) throw fail('请确认升级操作', 400, 'UPDATE_CONFIRM_REQUIRED');
        const state = webUpdater.startUpgrade();
        recordAudit(request, 'system.upgrade_start', {
          target: state.job.latestVersion ? `v${state.job.latestVersion}` : '系统更新',
          detail: `开始在线升级（当前 v${WEB_VERSION}）`,
        });
        return sendJson(response, 202, { success: true, ...webUpdater.getState() });
      }

      if (request.method === 'GET' && pathname === '/api/admin/overview') {
        const cacheEntries = await scanCache();
        const cacheBytes = cacheEntries.reduce((total, entry) => total + entry.size, 0);
        metricsStore.setCacheBytes(cacheBytes);
        const jobRows = adminJobList();
        const jobCount = (status) => jobRows.filter(job => job.status === status).length;
        let hongguoState = { signedIn: false, account: null, progress: null, error: '', checkedAt: Date.now() };
        try {
          const data = await hongguoAccount.status();
          hongguoState = {
            signedIn: data?.signedIn === true,
            account: data?.account || null,
            progress: data?.progress || null,
            error: data?.error || '',
            checkedAt: Date.now(),
          };
        } catch (error) {
          hongguoState.error = safeMessage(error);
          hongguoState.checkedAt = Date.now();
        }
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const weekStart = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const memoryRss = process.memoryUsage().rss;
        const recentErrors = metricsStore.snapshot({ sampleLimit: 1 }).recentErrors;
        const alerts = adminAlerts({
          cacheBytes,
          cacheMaxBytes: settings().cacheMaxBytes,
          jobError: jobCount('error'),
          hongguo: hongguoState,
          recentErrors,
          memoryRss,
        });
        return sendJson(response, 200, {
          success: true,
          now: Date.now(),
          server: {
            version: WEB_VERSION,
            upstreamVersion: UPSTREAM_VERSION,
            node: process.version,
            platform: process.platform,
            uptime: Math.floor(process.uptime()),
            memoryRss,
            totalMemory: os.totalmem(),
            loadAverage: os.loadavg(),
            host: HOST,
            port: PORT,
          },
          accounts: {
            total: accountStore.countAccounts(),
            banned: accountStore.countBannedAccounts(),
            newToday: accountStore.countAccountsCreatedSince(todayStart.getTime()),
            new7d: accountStore.countAccountsCreatedSince(weekStart),
          },
          online: presenceStats(),
          cache: {
            entries: cacheEntries.length,
            files: cacheEntries.reduce((total, entry) => total + entry.files, 0),
            bytes: cacheBytes,
            maxBytes: settings().cacheMaxBytes,
          },
          jobs: {
            total: jobRows.length,
            queued: jobCount('queued'),
            processing: jobCount('processing'),
            ready: jobCount('ready'),
            error: jobCount('error'),
            running,
            limit: settings().maxJobs,
          },
          hongguo: hongguoState,
          alerts,
        });
      }

      if (request.method === 'GET' && pathname === '/api/admin/accounts') {
        return sendJson(response, 200, {
          success: true,
          ...accountStore.listAccounts({
            query: String(url.searchParams.get('q') || '').trim().slice(0, 80),
            status: String(url.searchParams.get('status') || 'all'),
            sort: String(url.searchParams.get('sort') || 'createdAt'),
            order: String(url.searchParams.get('order') || 'desc'),
            page: Number(url.searchParams.get('page')) || 1,
            pageSize: Number(url.searchParams.get('pageSize')) || 20,
          }),
        });
      }

      if (request.method === 'GET' && pathname === '/api/admin/accounts/export') {
        const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
        const rows = accountStore.exportAccounts({
          query: String(url.searchParams.get('q') || '').trim().slice(0, 80),
          status: String(url.searchParams.get('status') || 'all'),
          sort: String(url.searchParams.get('sort') || 'createdAt'),
          order: String(url.searchParams.get('order') || 'desc'),
        });
        recordAudit(request, 'account.export', { target: format.toUpperCase(), detail: `导出 ${rows.length} 个账号` });
        if (format === 'json') {
          return sendJson(response, 200, {
            success: true,
            exportedAt: Date.now(),
            total: rows.length,
            accounts: rows,
          });
        }
        const columns = [
          ['id', 'id'],
          ['username', 'username'],
          ['createdAt', 'created_at'],
          ['updatedAt', 'updated_at'],
          ['banned', 'banned'],
          ['bannedAt', 'banned_at'],
          ['banReason', 'ban_reason'],
          ['banExpiresAt', 'ban_expires_at'],
          ['historyCount', 'history_count'],
          ['progressCount', 'progress_count'],
          ['sessions', 'sessions'],
          ['lastSessionAt', 'last_session_at'],
        ];
        const dateKeys = new Set(['createdAt', 'updatedAt', 'bannedAt', 'banExpiresAt', 'lastSessionAt']);
        const csvCell = (value) => {
          const text = value === null || value === undefined ? '' : String(value);
          return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        };
        const lines = [columns.map(([, label]) => label).join(',')];
        for (const row of rows) {
          lines.push(columns.map(([key]) => {
            if (dateKeys.has(key)) return row[key] > 0 ? new Date(row[key]).toISOString() : '';
            return csvCell(row[key]);
          }).join(','));
        }
        const body = `\uFEFF${lines.join('\r\n')}\r\n`;
        response.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="accounts-${new Date().toISOString().slice(0, 10)}.csv"`,
          'Cache-Control': 'no-store',
          'Content-Length': Buffer.byteLength(body),
        });
        return response.end(body);
      }

      if (request.method === 'POST' && pathname === '/api/admin/accounts/batch') {
        requireJson(request);
        const body = await readJsonBody(request);
        const action = String(body.action || '');
        if (!['ban', 'unban', 'logout', 'delete'].includes(action)) {
          throw fail('批量操作无效', 400, 'BAD_BATCH_ACTION');
        }
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : [])
          .map(value => String(value || ''))
          .filter(value => /^[A-Za-z0-9-]{1,64}$/.test(value)))].slice(0, 100);
        if (!ids.length) throw fail('请选择要操作的账号', 400, 'BAD_BATCH_IDS');
        let banOptions = { reason: '', expiresAt: 0 };
        if (action === 'ban') {
          banOptions = parseBanOptions(body);
        }
        const results = [];
        for (const id of ids) {
          try {
            let result;
            let target = id;
            if (action === 'ban') {
              clearPresenceAccount(id);
              result = accountStore.setBanned(id, true, banOptions);
              target = result.account.username;
              recordAudit(request, 'account.ban', { target, detail: banAuditDetail(banOptions) });
            } else if (action === 'unban') {
              result = accountStore.setBanned(id, false);
              target = result.account.username;
              recordAudit(request, 'account.unban', { target });
            } else if (action === 'logout') {
              clearPresenceAccount(id);
              result = accountStore.revokeSessions(id);
              target = result.account.username;
              recordAudit(request, 'account.logout', { target, detail: `移除 ${result.removed} 个会话` });
            } else {
              clearPresenceAccount(id);
              result = accountStore.deleteAccount(id);
              target = result.account.username;
              recordAudit(request, 'account.delete', { target, detail: `移除 ${result.removedSessions} 个会话` });
            }
            results.push({ id, success: true, ...result });
          } catch (error) {
            results.push({ id, success: false, error: safeMessage(error), code: error.code || 'ERROR' });
          }
        }
        return sendJson(response, 200, {
          success: true,
          action,
          total: ids.length,
          succeeded: results.filter(item => item.success).length,
          results,
        });
      }

      const adminAccountLogout = /^\/api\/admin\/accounts\/([A-Za-z0-9-]{1,64})\/logout$/.exec(pathname);
      if (request.method === 'POST' && adminAccountLogout) {
        clearPresenceAccount(adminAccountLogout[1]);
        const result = accountStore.revokeSessions(adminAccountLogout[1]);
        recordAudit(request, 'account.logout', { target: result.account.username, detail: `移除 ${result.removed} 个会话` });
        return sendJson(response, 200, { success: true, ...result });
      }

      const adminAccountPassword = /^\/api\/admin\/accounts\/([A-Za-z0-9-]{1,64})\/password$/.exec(pathname);
      if (request.method === 'POST' && adminAccountPassword) {
        requireJson(request);
        const body = await readJsonBody(request);
        clearPresenceAccount(adminAccountPassword[1]);
        const result = accountStore.resetPassword(adminAccountPassword[1], body.password);
        recordAudit(request, 'account.password_reset', {
          target: result.account.username,
          detail: `重置密码并移除 ${result.removedSessions} 个会话`,
        });
        return sendJson(response, 200, { success: true, ...result });
      }

      const adminAccountBan = /^\/api\/admin\/accounts\/([A-Za-z0-9-]{1,64})\/(ban|unban)$/.exec(pathname);
      if (request.method === 'POST' && adminAccountBan) {
        const banned = adminAccountBan[2] === 'ban';
        const body = banned ? await readOptionalJson(request) : {};
        const banOptions = banned ? parseBanOptions(body) : { reason: '', expiresAt: 0 };
        if (banned) clearPresenceAccount(adminAccountBan[1]);
        const result = accountStore.setBanned(adminAccountBan[1], banned, banOptions);
        if (banned) {
          recordAudit(request, 'account.ban', { target: result.account.username, detail: banAuditDetail(banOptions) });
        } else {
          recordAudit(request, 'account.unban', { target: result.account.username });
        }
        return sendJson(response, 200, { success: true, ...result });
      }

      const adminAccountMatch = /^\/api\/admin\/accounts\/([A-Za-z0-9-]{1,64})$/.exec(pathname);
      if (request.method === 'GET' && adminAccountMatch) {
        return sendJson(response, 200, { success: true, ...accountStore.accountDetail(adminAccountMatch[1]) });
      }
      if (request.method === 'DELETE' && adminAccountMatch) {
        clearPresenceAccount(adminAccountMatch[1]);
        const result = accountStore.deleteAccount(adminAccountMatch[1]);
        recordAudit(request, 'account.delete', { target: result.account.username, detail: `移除 ${result.removedSessions} 个会话` });
        return sendJson(response, 200, { success: true, ...result });
      }

      if (request.method === 'GET' && pathname === '/api/admin/cache') {
        const entries = await scanCache();
        await hydrateCacheTitles(entries);
        const bytes = entries.reduce((total, entry) => total + entry.size, 0);
        metricsStore.setCacheBytes(bytes);
        return sendJson(response, 200, { success: true, ...adminCacheView(entries, url) });
      }

      if (request.method === 'POST' && pathname === '/api/admin/cache/sweep') {
        await sweepCache();
        const entries = await scanCache();
        const bytes = entries.reduce((total, entry) => total + entry.size, 0);
        metricsStore.setCacheBytes(bytes);
        recordAudit(request, 'cache.sweep', { target: '缓存清理', detail: `清理后剩余 ${entries.length} 项 / ${bytes} 字节` });
        return sendJson(response, 200, {
          success: true,
          total: entries.length,
          bytes,
          maxBytes: settings().cacheMaxBytes,
        });
      }

      if (request.method === 'POST' && pathname === '/api/admin/cache/batch-delete') {
        requireJson(request);
        const body = await readJsonBody(request);
        const items = (Array.isArray(body.items) ? body.items : []).slice(0, 500);
        let released = 0;
        let skipped = 0;
        let freedBytes = 0;
        for (const item of items) {
          const sid = String(item?.sid || '');
          const vid = String(item?.vid || '');
          const mode = item?.mode === 'direct' ? 'direct' : 'transcode';
          if (!/^\d{1,30}$/.test(sid) || !/^[A-Za-z0-9_-]{1,80}$/.test(vid)) {
            skipped += 1;
            continue;
          }
          const tag = typeof item?.tag === 'string' ? item.tag : '';
          const result = await releaseCachedFiles(sid, vid, mode, tag);
          if (result.released) {
            released += 1;
            freedBytes += Number(item?.size) || 0;
          } else {
            skipped += 1;
          }
        }
        const entries = await scanCache();
        const bytes = entries.reduce((total, entry) => total + entry.size, 0);
        metricsStore.setCacheBytes(bytes);
        recordAudit(request, 'cache.delete', { target: `${items.length} 项缓存`, detail: `已清理 ${released} 项，跳过 ${skipped} 项` });
        return sendJson(response, 200, { success: true, matched: items.length, released, skipped, freedBytes, total: entries.length, bytes });
      }

      if (request.method === 'POST' && pathname === '/api/admin/cache/clear') {
        requireJson(request);
        const body = await readJsonBody(request);
        const scope = ['all', 'expired', 'mode'].includes(body.scope) ? body.scope : 'all';
        let targets = await scanCache();
        let scopeLabel = '全部缓存';
        if (scope === 'mode') {
          const mode = body.mode;
          if (!['direct', 'transcode'].includes(mode)) throw fail('清理模式无效', 400, 'BAD_CACHE_MODE');
          targets = targets.filter(entry => entry.mode === mode);
          scopeLabel = `${mode === 'direct' ? '直链' : '转码'}缓存`;
        } else if (scope === 'expired') {
          const hours = Number(body.hours);
          const ageHours = Number.isFinite(hours) && hours > 0 ? Math.max(1, Math.min(24 * 365, hours)) : 7 * 24;
          const cutoff = Date.now() - ageHours * 3600 * 1000;
          targets = targets.filter(entry => (entry.updatedAt || 0) <= cutoff);
          scopeLabel = `${ageHours} 小时前缓存`;
        }
        let released = 0;
        let skipped = 0;
        let freedBytes = 0;
        for (const entry of targets) {
          const result = await releaseCachedFiles(entry.sid, entry.vid, entry.mode, entry.tag);
          if (result.released) {
            released += 1;
            freedBytes += entry.size;
          } else {
            skipped += 1;
          }
        }
        await sweepCache();
        const entries = await scanCache();
        const bytes = entries.reduce((total, entry) => total + entry.size, 0);
        metricsStore.setCacheBytes(bytes);
        recordAudit(request, 'cache.delete', { target: scopeLabel, detail: `匹配 ${targets.length} 项，已清理 ${released} 项，跳过 ${skipped} 项` });
        return sendJson(response, 200, {
          success: true,
          scope,
          matched: targets.length,
          released,
          skipped,
          freedBytes,
          total: entries.length,
          bytes,
          maxBytes: settings().cacheMaxBytes,
        });
      }

      const adminCacheMatch = /^\/api\/admin\/cache\/(\d{1,30})\/([A-Za-z0-9_-]{1,80})\/(direct|transcode)$/.exec(pathname);
      if (request.method === 'DELETE' && adminCacheMatch) {
        const tag = url.searchParams.get('tag') || '';
        const result = await releaseCachedFiles(adminCacheMatch[1], adminCacheMatch[2], adminCacheMatch[3], tag);
        if (result.released) {
          recordAudit(request, 'cache.delete', { target: `${adminCacheMatch[1]}/${adminCacheMatch[2]}`, detail: `${adminCacheMatch[3]}${tag ? `:${tag}` : ''}` });
        }
        return sendJson(response, 200, { success: true, ...result });
      }

      if (request.method === 'GET' && pathname === '/api/admin/jobs') {
        const allRows = adminJobList();
        await hydrateJobTitles(allRows);
        const statusFilter = ['queued', 'processing', 'ready', 'error', 'cancelled'].includes(url.searchParams.get('status'))
          ? url.searchParams.get('status')
          : 'all';
        const query = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);
        const filtered = allRows.filter((job) => {
          if (statusFilter !== 'all' && job.status !== statusFilter) return false;
          if (!query) return true;
          return `${job.title} ${job.sid}/${job.vid}`.toLowerCase().includes(query)
            || String(job.error || '').toLowerCase().includes(query);
        });
        const pageSize = Math.max(1, Math.min(200, Number(url.searchParams.get('pageSize')) || 50));
        const total = filtered.length;
        const pages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.max(1, Math.min(pages, Number(url.searchParams.get('page')) || 1));
        const offset = (page - 1) * pageSize;
        return sendJson(response, 200, {
          success: true,
          running,
          limit: settings().maxJobs,
          queued: queue.length,
          total,
          allTotal: allRows.length,
          page,
          pageSize,
          pages,
          jobs: filtered.slice(offset, offset + pageSize),
        });
      }

      if (request.method === 'POST' && pathname === '/api/admin/jobs/cancel-queued') {
        let cancelled = 0;
        for (const job of [...queue]) {
          const result = cancelJobForAdmin(job.sid, job.vid, job.mode || 'transcode');
          if (result.cancelled) cancelled += 1;
        }
        recordAudit(request, 'job.cancel_queued', { target: '排队任务', detail: `取消 ${cancelled} 个排队任务` });
        return sendJson(response, 200, { success: true, cancelled });
      }

      if (request.method === 'POST' && pathname === '/api/admin/jobs/clear') {
        let removed = 0;
        for (const [key, job] of [...jobs]) {
          if (job.status === 'ready' || job.status === 'error' || job.status === 'cancelled') {
            jobs.delete(key);
            removed += 1;
          }
        }
        recordAudit(request, 'job.clear', { target: '任务记录', detail: `清理 ${removed} 条已结束任务` });
        return sendJson(response, 200, { success: true, removed });
      }

      const adminJobRetry = /^\/api\/admin\/jobs\/(\d{1,30})\/([A-Za-z0-9_-]{1,80})\/(direct|transcode)\/retry$/.exec(pathname);
      if (request.method === 'POST' && adminJobRetry) {
        const result = retryJobForAdmin(adminJobRetry[1], adminJobRetry[2], adminJobRetry[3]);
        if (result.retried) {
          recordAudit(request, 'job.retry', { target: `${adminJobRetry[1]}/${adminJobRetry[2]}`, detail: adminJobRetry[3] });
        }
        return sendJson(response, 200, { success: true, ...result });
      }

      const adminJobMatch = /^\/api\/admin\/jobs\/(\d{1,30})\/([A-Za-z0-9_-]{1,80})\/(direct|transcode)\/cancel$/.exec(pathname);
      if (request.method === 'POST' && adminJobMatch) {
        const result = cancelJobForAdmin(adminJobMatch[1], adminJobMatch[2], adminJobMatch[3]);
        if (result.cancelled) {
          recordAudit(request, 'job.cancel', { target: `${adminJobMatch[1]}/${adminJobMatch[2]}`, detail: `${adminJobMatch[3]} · ${result.reason}` });
        }
        return sendJson(response, 200, { success: true, ...result });
      }

      if (request.method === 'GET' && pathname === '/api/admin/hongguo') {
        try {
          const data = await hongguoAccount.status();
          return sendJson(response, 200, { success: true, ...data, checkedAt: Date.now(), lastSync: hongguoLastSync });
        } catch (error) {
          metricsStore.increment('hongguoStatusErrors');
          return sendJson(response, 200, { success: false, signedIn: false, account: null, error: safeMessage(error), checkedAt: Date.now(), lastSync: hongguoLastSync });
        }
      }

      if (request.method === 'POST' && pathname === '/api/admin/hongguo/logout') {
        try {
          const data = await hongguoAccount.logout();
          if (data?.success === false) throw fail(data.error || '退出红果账号失败', 500, 'HONGGUO_LOGOUT_FAILED');
          recordAudit(request, 'hongguo.logout', { target: '红果账号' });
          return sendJson(response, 200, { success: true, ...data });
        } catch (error) {
          throw fail(safeMessage(error, '退出红果账号失败'), 502, 'HONGGUO_LOGOUT_FAILED');
        }
      }

      if (request.method === 'POST' && pathname === '/api/admin/hongguo/progress/sync') {
        requireJson(request);
        const body = await readJsonBody(request);
        try {
          const data = hongguoAccount.setProgressSync(body.accountId, body.enabled === true);
          hongguoLastSync = { at: Date.now(), ok: true, error: '', accountId: body.accountId ? String(body.accountId) : '' };
          recordAudit(request, 'hongguo.progress_sync', {
            target: body.accountId ? String(body.accountId) : '红果账号',
            detail: body.enabled === true ? '开启进度同步' : '关闭进度同步',
          });
          return sendJson(response, 200, { success: true, ...data });
        } catch (error) {
          hongguoLastSync = {
            at: Date.now(),
            ok: false,
            error: safeMessage(error, '设置红果进度同步失败'),
            accountId: body.accountId ? String(body.accountId) : '',
          };
          recordAudit(request, 'hongguo.progress_sync', {
            target: body.accountId ? String(body.accountId) : '红果账号',
            result: 'failure',
            detail: safeMessage(error, '设置红果进度同步失败'),
          });
          throw fail(safeMessage(error, '设置红果进度同步失败'), 502, 'HONGGUO_SYNC_FAILED');
        }
      }

      if (request.method === 'GET' && pathname === '/api/admin/audit') {
        const result = auditStore.list({
          page: Number(url.searchParams.get('page')) || 1,
          pageSize: Math.max(1, Math.min(200, Number(url.searchParams.get('pageSize')) || 50)),
          action: String(url.searchParams.get('action') || '').trim().slice(0, 80),
          q: String(url.searchParams.get('q') || '').trim().slice(0, 80),
        });
        return sendJson(response, 200, { success: true, ...result });
      }

      if (request.method === 'GET' && pathname === '/api/admin/settings') {
        const avatarRuntime = avatarStorageRuntime();
        return sendJson(response, 200, {
          success: true,
          settings: publicSettingsView(settingsStore.get()),
          avatarStorage: avatarRuntime.state,
          limits: settingsStore.limits,
          env: {
            host: HOST,
            port: PORT,
            cacheDir: CACHE,
            dataDir: DATA_DIR,
            dbFile: DATABASE_FILE,
            ffmpeg: FFMPEG,
            ffprobe: FFPROBE,
            hongguoSource: process.env.HONGGUO_SOURCE || '',
            avatarStorage: avatarRuntime.storage.configured
              ? {
                repo: avatarRuntime.storage.repo,
                branch: avatarRuntime.storage.branch,
                path: avatarRuntime.storage.path,
                tokenSource: avatarRuntime.state.tokenSource,
              }
              : null,
          },
          runtime: {
            version: WEB_VERSION,
            upstreamVersion: UPSTREAM_VERSION,
            node: process.version,
            platform: process.platform,
            arch: process.arch,
            pid: process.pid,
            startedAt: STARTED_AT,
            adminUsername,
            adminUsernameSource: fs.existsSync(ADMIN_USERNAME_FILE) ? 'file' : (process.env.ADMIN_USERNAME ? 'env' : 'default'),
            adminUsernameFile: ADMIN_USERNAME_FILE,
            adminPasswordSource: fs.existsSync(ADMIN_PASSWORD_FILE) ? 'file' : (process.env.ADMIN_PASSWORD ? 'env' : 'unset'),
            adminPasswordFile: ADMIN_PASSWORD_FILE,
          },
        });
      }

      if (request.method === 'POST' && pathname === '/api/admin/settings') {
        requireJson(request);
        const body = await readJsonBody(request);
        const avatarPatch = validateAvatarStoragePatch(body?.avatarStorage);
        const patch = { ...(body || {}) };
        if (avatarPatch) patch.avatarStorage = avatarPatch;
        else delete patch.avatarStorage;
        const changed = Object.keys(body || {}).filter(key => ['cacheMaxBytes', 'maxJobs', 'presenceTtlMs', 'registrationEnabled', 'maintenanceMode', 'announcement', 'transcodeMaxrateMbps', 'transcodeCrf', 'transcodePreset'].includes(key));
        if (avatarPatch) {
          for (const key of Object.keys(avatarPatch)) changed.push(`avatarStorage.${key}`);
        }
        const previous = settings();
        const next = settingsStore.update(patch);
        avatarStorageCache = null;
        if (previous.transcodeMaxrateMbps !== next.transcodeMaxrateMbps
          || previous.transcodeCrf !== next.transcodeCrf
          || previous.transcodePreset !== next.transcodePreset) {
          resetTranscodeJobs();
        }
        pump();
        recordAudit(request, 'settings.update', { target: '系统设置', detail: `更新字段：${changed.join(', ') || '无'}` });
        return sendJson(response, 200, {
          success: true,
          settings: publicSettingsView(next),
          avatarStorage: avatarStorageRuntime().state,
          limits: settingsStore.limits,
        });
      }

      if (request.method === 'GET' && pathname === '/api/admin/monitoring') {
        const sample = systemSample();
        metricsStore.sample(sample);
        const snap = metricsStore.snapshot({
          sampleLimit: Math.max(1, Math.min(720, Number(url.searchParams.get('samples')) || 180)),
        });
        let hongguoState = null;
        try {
          hongguoState = await hongguoAccount.status();
        } catch (error) {
          hongguoState = { signedIn: false, error: safeMessage(error) };
        }
        const alerts = adminAlerts({
          cacheBytes: snap.cacheBytes,
          cacheMaxBytes: settings().cacheMaxBytes,
          jobError: adminJobList().filter(job => job.status === 'error').length,
          hongguo: hongguoState,
        });
        return sendJson(response, 200, {
          success: true,
          now: Date.now(),
          server: sample,
          counters: snap.counters,
          cacheBytes: snap.cacheBytes,
          today: snap.today,
          daily: snap.daily,
          samples: snap.samples,
          recentErrors: snap.recentErrors,
          alerts,
          hongguo: {
            checkedAt: Date.now(),
            signedIn: hongguoState?.signedIn === true,
            error: hongguoState?.error || null,
            progressStatus: hongguoState?.progressStatus || null,
            lastSync: hongguoLastSync,
          },
        });
      }

      throw fail('接口不存在', 404);
    }

    if (request.method === 'POST' && pathname === '/api/account/register') {
      if (!settings().registrationEnabled) throw fail('当前已关闭新账号注册', 403, 'REGISTRATION_DISABLED');
      checkAuthRate(request, 'register');
      requireJson(request);
      const body = await readJsonBody(request);
      const result = accountStore.register({ username: body.username, password: body.password });
      response.setHeader('Set-Cookie', sessionCookie(request, result.token, Math.floor(SESSION_TTL_MS / 1000)));
      return sendJson(response, 201, { success: true, account: result.account });
    }

    if (request.method === 'POST' && pathname === '/api/account/login') {
      checkAuthRate(request, 'login');
      requireJson(request);
      const body = await readJsonBody(request);
      let result;
      try {
        if (isAdminUsername(body.username)) {
          if (!adminCredentialsMatch(body.username, body.password)) {
            handleAuthFailure(request, 'login', fail('用户名或密码错误', 401, 'INVALID_CREDENTIALS'));
          }
          result = accountStore.loginAdminProfile({ username: adminUsername });
        } else {
          result = accountStore.login({ username: body.username, password: body.password });
        }
      } catch (error) {
        handleAuthFailure(request, 'login', error);
      }
      response.setHeader('Set-Cookie', sessionCookie(request, result.token, Math.floor(SESSION_TTL_MS / 1000)));
      return sendJson(response, 200, { success: true, account: result.account });
    }

    if (request.method === 'POST' && pathname === '/api/account/logout') {
      accountStore.logout(sessionToken(request));
      response.setHeader('Set-Cookie', sessionCookie(request, '', 0));
      return sendJson(response, 200, { success: true });
    }

    if (request.method === 'GET' && pathname === '/api/account/me') {
      const account = accountStore.authenticate(sessionToken(request));
      return sendJson(response, 200, { success: true, signedIn: !!account, account: account || null });
    }

    if (request.method === 'POST' && pathname === '/api/account/nickname') {
      const account = requireAccount(request);
      requireJson(request);
      const body = await readJsonBody(request);
      const updated = accountStore.setNickname(account.id, body.nickname);
      return sendJson(response, 200, { success: true, account: updated });
    }

    if (request.method === 'POST' && pathname === '/api/account/avatar') {
      const account = requireAccount(request);
      const storage = avatarStorageRuntime().storage;
      if (!storage.configured) throw fail('未配置 GitHub 头像图床，请设置 GITHUB_AVATAR_TOKEN 与 GITHUB_AVATAR_REPO', 503, 'AVATAR_STORAGE_NOT_CONFIGURED');
      requireJson(request);
      const body = await readJsonBody(request, MAX_AVATAR_JSON_BYTES);
      const parsed = parseAvatarDataUrl(body.data);
      const uploaded = await storage.upload({ accountId: account.id, ...parsed });
      const updated = accountStore.setAvatar(account.id, uploaded.url);
      return sendJson(response, 200, { success: true, account: updated, avatarUrl: uploaded.url });
    }

    if (request.method === 'DELETE' && pathname === '/api/account/avatar') {
      const account = requireAccount(request);
      const updated = accountStore.setAvatar(account.id, '');
      return sendJson(response, 200, { success: true, account: updated });
    }

    if (request.method === 'GET' && pathname === '/api/account/history') {
      const account = requireAccount(request);
      return sendJson(response, 200, { success: true, signedIn: true, ...accountStore.getHistory(account.id) });
    }

    if (request.method === 'POST' && pathname === '/api/account/history/sync') {
      const account = requireAccount(request);
      requireJson(request);
      const body = await readJsonBody(request);
      return sendJson(response, 200, {
        success: true,
        signedIn: true,
        ...accountStore.syncHistory(account.id, { history: body.history, progress: body.progress }),
      });
    }

    if (request.method === 'POST' && pathname === '/api/account/history/progress') {
      const account = requireAccount(request);
      requireJson(request);
      const body = await readJsonBody(request);
      return sendJson(response, 200, {
        success: true,
        signedIn: true,
        ...accountStore.recordProgress(account.id, { entry: body.entry, progress: body.progress }),
      });
    }

    if (request.method === 'DELETE' && pathname === '/api/account/history') {
      const account = requireAccount(request);
      return sendJson(response, 200, { success: true, signedIn: true, ...accountStore.clearHistory(account.id) });
    }

    if (await handleHongguoLoginRoutes(request, response, pathname, '/api/hongguo-account')) return;

    if (request.method === 'GET' && pathname === '/api/hongguo-account/status') {
      try {
        const data = await hongguoAccount.status();
        return sendJson(response, 200, { success: true, ...data });
      } catch (error) {
        return sendJson(response, 200, { success: false, signedIn: false, account: null, error: safeMessage(error) });
      }
    }

    if (request.method === 'POST' && pathname === '/api/hongguo-account/logout') {
      try {
        const data = await hongguoAccount.logout();
        if (data?.success === false) throw fail(data.error || '退出红果账号失败', 500, 'HONGGUO_LOGOUT_FAILED');
        return sendJson(response, 200, { success: true, ...data });
      } catch (error) {
        throw fail(safeMessage(error, '退出红果账号失败'), 502, 'HONGGUO_LOGOUT_FAILED');
      }
    }

    if (request.method === 'GET' && pathname === '/api/hongguo-account/history') {
      const refresh = ['1', 'true'].includes(url.searchParams.get('refresh') || '');
      try {
        const data = await hongguoAccount.history(refresh);
        return sendJson(response, 200, { success: true, ...data });
      } catch (error) {
        throw fail(safeMessage(error, '读取红果观看记录失败'), 502, 'HONGGUO_HISTORY_FAILED');
      }
    }

    if (request.method === 'POST' && pathname === '/api/hongguo-account/upload-history') {
      requireJson(request);
      const body = await readJsonBody(request);
      const accountId = String(body.accountId || '').trim();
      if (!accountId) throw fail('请重新确认红果账号', 400, 'HONGGUO_ACCOUNT_REQUIRED');
      const entries = normalizeLocalHistoryForUpload(body.history);
      const items = await buildHongguoUploadItems(entries);
      try {
        const data = await hongguoAccount.uploadLocalHistory(accountId, items);
        if (data?.success === false) throw new Error(data.error || '上传本机观看记录失败');
        return sendJson(response, 200, { success: true, ...data });
      } catch (error) {
        throw fail(safeMessage(error, '上传本机观看记录失败'), 502, 'HONGGUO_UPLOAD_FAILED');
      }
    }

    if (request.method === 'POST' && pathname === '/api/hongguo-account/progress/sync') {
      requireJson(request);
      const body = await readJsonBody(request);
      try {
        const data = hongguoAccount.setProgressSync(body.accountId, body.enabled === true);
        return sendJson(response, 200, { success: true, ...data });
      } catch (error) {
        throw fail(safeMessage(error, '设置红果进度同步失败'), 502, 'HONGGUO_SYNC_FAILED');
      }
    }

    if (request.method === 'POST' && pathname === '/api/hongguo-account/progress') {
      requireJson(request);
      const body = await readJsonBody(request);
      try {
        const data = await hongguoAccount.reportProgress({
          session: body.session,
          series: body.series,
          index: body.index,
          seconds: body.seconds,
          duration: body.duration,
        });
        return sendJson(response, 200, { success: true, ...data });
      } catch (error) {
        throw fail(safeMessage(error, '上报红果播放进度失败'), 502, 'HONGGUO_PROGRESS_FAILED');
      }
    }

    if (pathname === '/api/image') {
      const raw = String(url.searchParams.get('url') || '');
      if (!raw || raw.length > 2048) throw fail('图片地址无效', 400, 'BAD_IMAGE');
      let target;
      try {
        target = new URL(raw);
      } catch {
        throw fail('图片地址无效', 400, 'BAD_IMAGE');
      }
      let image = null;
      for (let hop = 0; hop <= 3 && !image; hop += 1) {
        const allowedHost = IMAGE_HOSTS.some((host) => target.hostname === host || target.hostname.endsWith(`.${host}`));
        if (target.protocol !== 'https:' || !allowedHost || !isPublicMediaUrl(target.href)) {
          throw fail('图片来源不允许', 403, 'BAD_IMAGE');
        }
        const response = await axios.get(target.toString(), {
          ...webMediaRequestOptions(target.href),
          adapter: 'http',
          responseType: 'arraybuffer',
          timeout: 15000,
          maxContentLength: 12 * 1024 * 1024,
          maxRedirects: 0,
          validateStatus: (status) => status >= 200 && status < 400,
          headers: { Referer: 'https://www.hongguo.com/', 'User-Agent': 'Mozilla/5.0' },
        });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers?.location;
          if (!location || hop === 3) throw fail('图片来源不允许', 403, 'BAD_IMAGE');
          try {
            target = new URL(location, target);
          } catch {
            throw fail('图片来源不允许', 403, 'BAD_IMAGE');
          }
          continue;
        }
        if (response.status < 200 || response.status >= 300) throw fail('图片加载失败', 502, 'BAD_IMAGE');
        image = response;
      }
      if (!image) throw fail('图片来源不允许', 403, 'BAD_IMAGE');
      const type = String(image.headers['content-type'] || '');
      if (!type.startsWith('image/')) throw fail('图片格式不支持', 415, 'BAD_IMAGE');
      const buffer = Buffer.from(image.data);
      response.writeHead(200, {
        'Content-Type': type,
        'Content-Length': buffer.length,
        'Cache-Control': 'public, max-age=604800',
      });
      return response.end(buffer);
    }

    if (request.method === 'GET' && pathname === '/api/feed') {
      const page = Math.max(1, Math.min(50, Number(url.searchParams.get('page') || 1)));
      const category = url.searchParams.get('category') || 'real-drama';
      const rawGenre = String(url.searchParams.get('genre') || '');
      const genre = /^cate_\d{1,8}$/.test(rawGenre) ? rawGenre : '';
      const data = await cached(`feed:${category}:${genre}:${page}`, 120000, () => getFeed(page, category, genre));
      return sendJson(response, 200, { success: true, ...data });
    }

    if (request.method === 'GET' && pathname === '/api/search') {
      const keyword = String(url.searchParams.get('q') || '').trim();
      const page = Math.max(1, Math.min(50, Number(url.searchParams.get('page') || 1)));
      if (!keyword || keyword.length > 60) throw fail('请输入 1 至 60 字的剧名或关键词', 400, 'BAD_QUERY');
      const data = await getSearch(keyword, page);
      return sendJson(response, 200, { success: true, keyword, ...data });
    }

    if (request.method === 'GET' && pathname === '/api/search/suggest') {
      const keyword = String(url.searchParams.get('q') || '').trim();
      if (!keyword || keyword.length > 60) throw fail('请输入 1 至 60 字的剧名或关键词', 400, 'BAD_QUERY');
      try {
        const data = await cached(`suggest:${normalizedTitle(keyword)}`, 120000, () => fetchSearchSuggest(keyword));
        return sendJson(response, 200, { success: true, items: data.items || [] });
      } catch (error) {
        throw fail(safeMessage(error, '搜索联想加载失败'), 502, 'SEARCH_SUGGEST_FAILED');
      }
    }

    if (request.method === 'POST' && pathname === '/api/share/resolve') {
      requireJson(request);
      const body = await readJsonBody(request);
      const raw = typeof body.url === 'string' ? body.url : typeof body.text === 'string' ? body.text : '';
      const input = raw.trim().slice(0, 1000);
      if (!input) throw fail('请输入或粘贴漫潮短剧分享链接', 400, 'BAD_SHARE_LINK');
      const data = await resolveShareLink(input);
      if (!data?.success) throw fail(data?.error || '分享链接解析失败', 400, 'BAD_SHARE_LINK');
      return sendJson(response, 200, { success: true, seriesId: data.seriesId, vidIndex: data.vidIndex || 0 });
    }

    const seriesMatch = /^\/api\/series\/(\d{1,30})$/.exec(pathname);
    if (request.method === 'GET' && seriesMatch) {
      const sid = numeric(seriesMatch[1]);
      const data = await cached(`series:${sid}`, 600000, () => getSeries(sid));
      return sendJson(response, 200, { success: true, series: data });
    }

    const detailsMatch = /^\/api\/details\/(\d{1,30})$/.exec(pathname);
    if (request.method === 'GET' && detailsMatch) {
      const sid = numeric(detailsMatch[1]);
      const data = await cached(`details:${sid}`, 600000, async () => {
        const details = await fetchPublicDetails(sid, '', { reviewsLimit: 1 });
        if (!details?.success) throw fail(details?.error || '剧集详情加载失败', 502, 'DETAILS_FAILED');
        return {
          success: true,
          series_id: sid,
          rating: details.rating,
          rating_count: details.rating_count,
          like_count: details.like_count,
          favorite_count: details.favorite_count,
          description: details.description || '',
          cover: details.cover || '',
        };
      });
      return sendJson(response, 200, data);
    }

    const seasonsMatch = /^\/api\/seasons\/(\d{1,30})$/.exec(pathname);
    if (request.method === 'GET' && seasonsMatch) {
      const sid = numeric(seasonsMatch[1]);
      const data = await cached(`seasons:${sid}`, 600000, () => getSeasons(sid));
      return sendJson(response, 200, { success: true, ...data });
    }

    const commentsMatch = /^\/api\/comments\/(\d{1,30})\/(\d{1,30})$/.exec(pathname);
    if (request.method === 'GET' && commentsMatch) {
      const limit = Math.max(1, Math.min(30, Number(url.searchParams.get('limit') || 30)));
      const cursor = url.searchParams.get('cursor');
      const data = await fetchEpisodeComments({ seriesId: commentsMatch[1], episodeId: commentsMatch[2], limit, cursor });
      if (!data.success) throw fail(data.error || '评论加载失败', 502, 'COMMENTS_FAILED');
      return sendJson(response, 200, {
        success: true,
        comments: data.items || [],
        total: data.total ?? null,
        nextCursor: data.next_cursor ?? null,
        hasMore: data.has_more === true,
        notice: data.notice || '',
        sourceLimited: data.source_limited === true,
      });
    }

    const modeParam = url.searchParams.get('mode') === 'direct' ? 'direct' : 'transcode';
    const priorityParam = ['1', 'high', 'true'].includes(url.searchParams.get('priority') || '');
    const prefetchParam = ['1', 'true'].includes(url.searchParams.get('prefetch') || '');

    const playMatch = /^\/api\/play\/(\d{1,30})\/([A-Za-z0-9_-]{1,80})$/.exec(pathname);
    if ((request.method === 'GET' || request.method === 'POST') && playMatch) {
      const titleParam = String(url.searchParams.get('title') || '')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      const refreshParam = ['1', 'true'].includes(url.searchParams.get('refresh') || '');
      const job = ensureJob(playMatch[1], playMatch[2], modeParam, priorityParam, requestClientId(request), prefetchParam, refreshParam);
      if (titleParam) {
        job.title = titleParam;
        if (job.status === 'ready') {
          const meta = getCachedMeta(playMatch[1], playMatch[2], modeParam);
          if (meta) {
            if (meta.title !== titleParam) {
              meta.title = titleParam;
              rememberMeta(playMatch[1], playMatch[2], modeParam, meta);
            }
          } else if (fs.existsSync(cacheFiles(playMatch[1], playMatch[2], modeParam).final)) {
            rememberMeta(playMatch[1], playMatch[2], modeParam, {
              sid: playMatch[1],
              vid: playMatch[2],
              mode: modeParam,
              title: titleParam,
              createdAt: Date.now(),
            });
          }
        }
      }
      return sendJson(response, job.status === 'ready' ? 200 : 202, { success: true, play: publicJob(job) });
    }

    if (request.method === 'POST' && pathname === '/api/play/cancel') {
      const sid = numeric(url.searchParams.get('sid'));
      const vid = vidParam(url.searchParams.get('vid'));
      if (!sid || !vid) throw fail('参数无效', 400, 'BAD_QUERY');
      const result = cancelJobForClient(sid, vid, modeParam, requestClientId(request));
      return sendJson(response, 200, { success: true, ...result });
    }

    const statusMatch = /^\/api\/play-status\/(\d{1,30})\/([A-Za-z0-9_-]{1,80})$/.exec(pathname);
    if (request.method === 'GET' && statusMatch) {
      const job = jobs.get(`${statusMatch[1]}_${statusMatch[2]}_${modeParam}`);
      if (!job) {
        const meta = getCachedMeta(statusMatch[1], statusMatch[2], modeParam);
        if (meta) return sendJson(response, 200, { success: true, play: { ...publicJob({ sid: statusMatch[1], vid: statusMatch[2], mode: modeParam, status: 'ready', progress: 100, phase: '就绪', timing: meta.timing }) } });
        throw fail('尚未开始准备该分集', 404);
      }
      return sendJson(response, 200, { success: true, play: publicJob(job) });
    }

    if (request.method === 'POST' && pathname === '/api/cache/release') {
      const sid = numeric(url.searchParams.get('sid'));
      const vid = vidParam(url.searchParams.get('vid'));
      if (!sid || !vid) throw fail('参数无效', 400, 'BAD_QUERY');
      const result = await releaseCachedFiles(sid, vid, modeParam);
      return sendJson(response, 200, { success: true, ...result });
    }

    const streamMatch = /^\/api\/stream\/(\d{1,30})\/([A-Za-z0-9_-]{1,80})$/.exec(pathname);
    if ((request.method === 'GET' || request.method === 'HEAD') && streamMatch) {
      const cache = cacheFiles(streamMatch[1], streamMatch[2], modeParam);
      if (fs.existsSync(cache.final)) {
        metricsStore.touchCacheAccess(`${streamMatch[1]}_${streamMatch[2]}_${modeParam}`, { hit: true });
        activeStreams.set(cache.base, (activeStreams.get(cache.base) || 0) + 1);
        response.on('close', () => {
          const count = (activeStreams.get(cache.base) || 1) - 1;
          if (count > 0) activeStreams.set(cache.base, count);
          else activeStreams.delete(cache.base);
        });
        return sendFile(response, request, cache.final);
      }
      const job = jobs.get(`${streamMatch[1]}_${streamMatch[2]}_${modeParam}`);
      if (job && job.streaming && job.streamPath) {
        return await followPartial(response, request, job, cache);
      }
      throw fail('分集尚未准备好', 409, 'NOT_READY');
    }

    throw fail('接口不存在', 404);
  } catch (error) {
    const status = error.status || 500;
    if (metricPath && (status >= 500 || (status >= 400 && status !== 401 && status !== 403))) {
      metricsStore.recordError({ path: metricPath, status, code: error.code || 'ERROR', message: safeMessage(error) });
    }
    sendJson(response, status, { success: false, error: safeMessage(error), code: error.code || 'ERROR' });
  }
});

server.requestTimeout = 180000;
server.headersTimeout = 30000;

const REUSE_PORT_SUPPORTED = ['linux', 'freebsd', 'dragonfly', 'netbsd', 'openbsd', 'sunos'].includes(process.platform);
const LISTEN_OPTIONS = { port: PORT, host: HOST };
if (REUSE_PORT_SUPPORTED) LISTEN_OPTIONS.reusePort = true;
const HANDOFF_READY_FILE = String(process.env.WEB_HANDOFF_READY_FILE || '');
const HANDOFF_TIMEOUT_MS = Math.max(1000, Number(process.env.WEB_UPDATE_HANDOFF_TIMEOUT_MS) || 20000);
const UPDATE_DRAIN_TIMEOUT_MS = Math.max(1000, Number(process.env.WEB_UPDATE_DRAIN_TIMEOUT_MS) || 10 * 60 * 1000);
const LISTEN_RETRY_WINDOW_MS = Math.max(0, Number(process.env.WEB_LISTEN_RETRY_MS) || 0);
const HANDOFF_CHILD = process.env.WEB_HANDOFF_CHILD === '1';
const ACTIVE_SERVER_FILE = path.join(CACHE, `.active-server-${PORT}.json`);
const RESTART_LOG_FILE = path.join(CACHE, 'update-restart.log');
const listenStartedAt = Date.now();
let handoffReady = false;
let listenRetryTimer = null;

function writeHandoffError(error) {
  if (!HANDOFF_READY_FILE || handoffReady) return;
  try {
    fs.writeFileSync(`${HANDOFF_READY_FILE}.error`, JSON.stringify({
      code: String(error?.code || ''),
      message: safeMessage(error),
    }));
  } catch {}
}

function writeActiveServerFile() {
  try {
    fs.mkdirSync(path.dirname(ACTIVE_SERVER_FILE), { recursive: true });
    const temp = `${ACTIVE_SERVER_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ pid: process.pid, port: PORT, at: Date.now() }));
    fs.renameSync(temp, ACTIVE_SERVER_FILE);
  } catch {}
}

function readActiveServerPid() {
  try {
    const payload = JSON.parse(fs.readFileSync(ACTIVE_SERVER_FILE, 'utf8'));
    const pid = Number(payload?.pid);
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}

function cleanupActiveServerFile() {
  if (readActiveServerPid() !== process.pid) return;
  try { fs.rmSync(ACTIVE_SERVER_FILE, { force: true }); } catch {}
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

server.on('error', (error) => {
  writeHandoffError(error);
  console.error(`[server] 服务监听异常：${safeMessage(error)}`);
  if (HANDOFF_READY_FILE && !handoffReady) process.exit(1);
  if (error?.code === 'EADDRINUSE' && !HANDOFF_READY_FILE && LISTEN_RETRY_WINDOW_MS > 0) {
    if (Date.now() - listenStartedAt < LISTEN_RETRY_WINDOW_MS) {
      if (!listenRetryTimer) {
        listenRetryTimer = setTimeout(() => {
          listenRetryTimer = null;
          try { server.listen(LISTEN_OPTIONS); } catch (listenError) { console.error(`[server] 重试监听失败：${safeMessage(listenError)}`); }
        }, 200);
        listenRetryTimer.unref?.();
      }
      return;
    }
    process.exit(1);
  }
});

async function repairLegacyFragmentedCache() {
  let names = [];
  try {
    names = await fsp.readdir(CACHE);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith('.mp4') || name.endsWith('.remux.mp4')) continue;
    const file = path.join(CACHE, name);
    if (!isFragmentedMp4(file)) continue;
    try {
      await remuxFaststart(file, file);
      console.log(`[web] 已整理旧分片缓存：${name}`);
    } catch (error) {
      console.warn(`[web] 整理旧分片缓存失败 ${name}: ${safeMessage(error)}`);
    }
  }
}

server.listen(LISTEN_OPTIONS, () => {
  if (listenRetryTimer) {
    clearTimeout(listenRetryTimer);
    listenRetryTimer = null;
  }
  console.log(`漫潮短剧 · 抖音式在线播放已启动：http://localhost:${PORT}`);
  ensureTranscoderTools();
  repairLegacyFragmentedCache().catch(() => {});
  writeActiveServerFile();
  if (!HANDOFF_READY_FILE) return;
  handoffReady = true;
  try {
    fs.mkdirSync(path.dirname(HANDOFF_READY_FILE), { recursive: true });
    fs.writeFileSync(HANDOFF_READY_FILE, JSON.stringify({ pid: process.pid, port: PORT, at: Date.now() }));
  } catch (error) {
    console.error(`[update] 写入升级就绪标记失败：${safeMessage(error)}`);
  }
});

const maintenance = setInterval(() => {
  pruneState();
  sweepCache();
  recordSystemSample();
}, CACHE_SWEEP_MS);
maintenance.unref();
setTimeout(() => sweepCache(), 5000).unref();

let updateRestarting = false;
let supervisorTimer = null;
let supervisorShuttingDown = false;
let supervisorSpawnedAt = 0;

function spawnServiceProcess(extraEnv = null) {
  const env = { ...process.env, WEB_HANDOFF_CHILD: '1' };
  if (extraEnv) Object.assign(env, extraEnv);
  else delete env.WEB_HANDOFF_READY_FILE;
  let logFd = null;
  try {
    fs.mkdirSync(path.dirname(RESTART_LOG_FILE), { recursive: true });
    logFd = fs.openSync(RESTART_LOG_FILE, 'a');
  } catch {}
  try {
    return spawn(process.execPath, [__filename], {
      cwd: ROOT_DIR,
      env,
      detached: true,
      stdio: logFd === null ? 'ignore' : ['ignore', logFd, logFd],
    });
  } finally {
    if (logFd !== null) {
      try { fs.closeSync(logFd); } catch {}
    }
  }
}

function stopAccepting(onClosed) {
  let closed = false;
  let drainTimer = null;
  const finish = () => {
    if (closed) return;
    closed = true;
    if (drainTimer) clearInterval(drainTimer);
    cleanupActiveServerFile();
    try { metricsStore.flush(); } catch {}
    try { db.close(); } catch {}
    onClosed();
  };
  try {
    server.close(finish);
    server.closeIdleConnections?.();
  } catch {
    finish();
    return;
  }
  drainTimer = setInterval(() => {
    try { server.closeIdleConnections?.(); } catch {}
  }, 1000);
  drainTimer.unref();
  setTimeout(() => {
    try { server.closeAllConnections?.(); } catch {}
    finish();
  }, UPDATE_DRAIN_TIMEOUT_MS).unref();
}

function stopAcceptingAndExit() {
  stopAccepting(() => process.exit(0));
}

function becomeSupervisor(child) {
  try { child?.unref?.(); } catch {}
  supervisorSpawnedAt = Date.now();
  const spawnReplacement = () => {
    if (supervisorShuttingDown) return;
    const activePid = readActiveServerPid();
    if (activePid && isProcessAlive(activePid)) return;
    if (Date.now() - supervisorSpawnedAt < 10000) return;
    supervisorSpawnedAt = Date.now();
    try {
      const replacement = spawnServiceProcess({ WEB_LISTEN_RETRY_MS: '5000' });
      replacement.once('error', (error) => {
        console.error(`[update] 重新拉起服务失败：${safeMessage(error)}`);
      });
      replacement.unref();
      console.error('[update] 检测到服务进程已退出，正在重新拉起');
    } catch (error) {
      console.error(`[update] 重新拉起服务失败：${safeMessage(error)}`);
    }
  };
  supervisorTimer = setInterval(spawnReplacement, 3000);
}

function legacyRestart() {
  let child;
  try {
    child = spawnServiceProcess({ WEB_LISTEN_RETRY_MS: '5000' });
  } catch (error) {
    updateRestarting = false;
    console.error(`[update] 启动新服务进程失败：${safeMessage(error)}`);
    try { webUpdater.failRestart?.(`启动新服务进程失败：${safeMessage(error)}`); } catch {}
    return;
  }
  child.once('error', (error) => {
    console.error(`[update] 启动新服务进程失败：${safeMessage(error)}`);
  });
  if (HANDOFF_CHILD) {
    try { child.unref(); } catch {}
    stopAcceptingAndExit();
    return;
  }
  stopAccepting(() => becomeSupervisor(child));
}

function restartForUpdate() {
  if (updateRestarting) return;
  updateRestarting = true;
  const readyFile = path.resolve(CACHE, `.update-handoff-${process.pid}-${Date.now()}.ready`);
  try { fs.mkdirSync(path.dirname(readyFile), { recursive: true }); } catch {}
  let child;
  try {
    child = spawnServiceProcess({ WEB_HANDOFF_READY_FILE: readyFile });
  } catch (error) {
    updateRestarting = false;
    try { webUpdater.failRestart?.(`启动新服务进程失败：${safeMessage(error)}`); } catch {}
    console.error(`[update] 启动新服务进程失败：${safeMessage(error)}`);
    return;
  }
  waitForHandoffChild(child, readyFile, { timeoutMs: HANDOFF_TIMEOUT_MS }).then((result) => {
    cleanupHandoffFiles(readyFile);
    if (result.ok) {
      if (HANDOFF_CHILD) {
        try { child.unref(); } catch {}
        stopAcceptingAndExit();
        return;
      }
      stopAccepting(() => becomeSupervisor(child));
      return;
    }
    if (result.code === 'EADDRINUSE') {
      legacyRestart();
      return;
    }
    try { child.kill(); } catch {}
    updateRestarting = false;
    const message = '新服务启动失败，已保留当前服务';
    console.error(`[update] ${message}`);
    try { webUpdater.failRestart?.(message); } catch {}
  });
}

function shutdown(signal = 'SIGTERM') {
  if (supervisorTimer) {
    if (supervisorShuttingDown) return;
    supervisorShuttingDown = true;
    clearInterval(supervisorTimer);
    supervisorTimer = null;
    const activePid = readActiveServerPid();
    if (activePid && isProcessAlive(activePid)) {
      try { process.kill(activePid, signal); } catch {}
    }
    const deadline = Date.now() + 8000;
    const wait = setInterval(() => {
      const pid = readActiveServerPid();
      if (!pid || !isProcessAlive(pid) || Date.now() >= deadline) {
        clearInterval(wait);
        process.exit(0);
      }
    }, 200);
    return;
  }
  try { metricsStore.flush(); } catch {}
  const finish = () => {
    cleanupActiveServerFile();
    try { db.close(); } catch {}
    process.exit(0);
  };
  server.close(finish);
  setTimeout(finish, 4000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGHUP', () => shutdown('SIGHUP'));

module.exports = { server };
