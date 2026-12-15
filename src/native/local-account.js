const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJsonAtomic } = require('./atomic-json');
const { isPublicMediaUrl } = require('./web-media-guard');

const SESSION_COOKIE = 'mc_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_HISTORY = 60;
const MAX_PROGRESS = 500;
const MAX_ACCOUNTS = 5000;
const MAX_SESSIONS_PER_ACCOUNT = 12;
const MAX_BYTES = 8 * 1024 * 1024;
const USERNAME_PATTERN = /^[A-Za-z0-9_\u4e00-\u9fff]{3,24}$/;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function accountError(message, code = 'ACCOUNT_ERROR', status = 400) {
  return Object.assign(new Error(message), { code, status });
}

function normalizeUsername(value) {
  return String(value ?? '').trim().normalize('NFKC');
}

function usernameKey(username) {
  return normalizeUsername(username).toLowerCase();
}

function validateUsername(username) {
  if (!USERNAME_PATTERN.test(username)) {
    throw accountError('用户名需为 3 至 24 位中文、字母、数字或下划线', 'USERNAME_INVALID');
  }
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 64) {
    throw accountError('密码需为 6 至 64 位字符', 'PASSWORD_INVALID');
  }
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 64, SCRYPT_OPTIONS);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function verifyPassword(password, saltHex, hashHex) {
  let expected;
  try {
    expected = Buffer.from(String(hashHex || ''), 'hex');
  } catch {
    return false;
  }
  if (!expected.length) return false;
  let actual;
  try {
    actual = crypto.scryptSync(password, Buffer.from(String(saltHex || ''), 'hex'), expected.length, SCRYPT_OPTIONS);
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function sanitizeCover(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 1000) return '';
  return /^https:\/\//i.test(text) && isPublicMediaUrl(text) ? text : '';
}

function sanitizeHistoryEntry(raw, fallbackNow = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const sid = String(raw.sid ?? raw.series_id ?? '').trim();
  if (!/^[A-Za-z0-9:_-]{1,80}$/.test(sid)) return null;
  const epIndex = Math.trunc(Number(raw.epIndex ?? raw.vid_index));
  if (!Number.isInteger(epIndex) || epIndex < 1 || epIndex > 100000) return null;
  const title = String(raw.title ?? raw.series_title ?? '').trim().slice(0, 120) || '漫潮短剧';
  const updatedAt = finiteNumber(raw.updatedAt, fallbackNow);
  return {
    sid,
    epIndex,
    title,
    cover: sanitizeCover(raw.cover),
    total: Math.min(100000, Math.trunc(finiteNumber(raw.total, 0))),
    time: finiteNumber(raw.time, 0),
    duration: finiteNumber(raw.duration, 0),
    updatedAt: updatedAt || fallbackNow,
  };
}

function sanitizeProgressEntry(raw, fallbackNow = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const time = finiteNumber(raw.time, NaN);
  if (!Number.isFinite(time)) return null;
  const duration = finiteNumber(raw.duration, 0);
  const updatedAt = finiteNumber(raw.updatedAt, fallbackNow);
  return { time, duration, updatedAt: updatedAt || fallbackNow };
}

function progressKeyValid(key) {
  return typeof key === 'string' && key.length >= 3 && key.length <= 140 && /^[A-Za-z0-9:_-]+$/.test(key);
}

function trimProgress(entries) {
  const list = [...entries.entries()].sort((left, right) => right[1].updatedAt - left[1].updatedAt).slice(0, MAX_PROGRESS);
  return Object.fromEntries(list);
}

function mergeProgress(current, incoming) {
  const map = new Map();
  for (const source of [current, incoming]) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (!progressKeyValid(key)) continue;
      const clean = sanitizeProgressEntry(value);
      if (!clean) continue;
      const existing = map.get(key);
      if (!existing || clean.updatedAt >= existing.updatedAt) map.set(key, clean);
    }
  }
  return trimProgress(map);
}

function mergeHistory(current, incoming, now = Date.now()) {
  const map = new Map();
  for (const source of [current, incoming]) {
    if (!Array.isArray(source)) continue;
    for (const raw of source) {
      const clean = sanitizeHistoryEntry(raw, now);
      if (!clean) continue;
      const existing = map.get(clean.sid);
      if (!existing || clean.updatedAt >= existing.updatedAt) map.set(clean.sid, clean);
    }
  }
  return [...map.values()].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_HISTORY);
}

function publicAccount(record) {
  return { id: record.id, username: record.username, createdAt: record.createdAt };
}

function createLocalAccountStore({ filePath, now = Date.now, maxAccounts = MAX_ACCOUNTS } = {}) {
  if (!filePath) throw new Error('账号存储路径不能为空');

  function load() {
    if (!fs.existsSync(filePath)) return { version: 1, accounts: [], sessions: {} };
    let parsed;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_BYTES) throw new Error('账号数据文件超过大小上限');
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      throw accountError(`账号数据读取失败：${error.message}`, 'ACCOUNT_STORE_INVALID', 500);
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.accounts)) {
      throw accountError('账号数据格式无效', 'ACCOUNT_STORE_INVALID', 500);
    }
    return {
      version: 1,
      accounts: parsed.accounts.filter(item => item && typeof item === 'object' && item.id && item.username),
      sessions: parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)
        ? parsed.sessions : {},
    };
  }

  let document = load();

  function persist() {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeJsonAtomic(filePath, document, { maxBytes: MAX_BYTES });
  }

  function mutate(run) {
    const snapshot = structuredClone(document);
    try {
      const result = run();
      persist();
      return result;
    } catch (error) {
      document = snapshot;
      throw error;
    }
  }

  function pruneSessions() {
    const current = now();
    for (const [hash, session] of Object.entries(document.sessions)) {
      if (!session || !Number.isFinite(Number(session.expiresAt)) || Number(session.expiresAt) <= current) {
        delete document.sessions[hash];
      }
    }
  }

  function findAccountById(id) {
    return document.accounts.find(item => item.id === id) || null;
  }

  function issueSession(accountId) {
    const current = now();
    const token = crypto.randomBytes(32).toString('base64url');
    const existing = Object.entries(document.sessions)
      .filter(([, session]) => session?.accountId === accountId)
      .sort((left, right) => Number(left[1].createdAt || 0) - Number(right[1].createdAt || 0));
    while (existing.length >= MAX_SESSIONS_PER_ACCOUNT) {
      const [hash] = existing.shift();
      delete document.sessions[hash];
    }
    document.sessions[tokenHash(token)] = {
      accountId,
      createdAt: current,
      expiresAt: current + SESSION_TTL_MS,
    };
    return token;
  }

  function register({ username: rawUsername, password } = {}) {
    const username = normalizeUsername(rawUsername);
    validateUsername(username);
    validatePassword(password);
    const key = usernameKey(username);
    if (document.accounts.some(item => item.usernameKey === key)) {
      throw accountError('该用户名已被使用', 'USERNAME_TAKEN', 409);
    }
    if (document.accounts.length >= maxAccounts) {
      throw accountError('账号数量已达上限', 'ACCOUNT_LIMIT', 503);
    }
    const { salt, hash } = hashPassword(password);
    const current = now();
    const record = {
      id: crypto.randomUUID(),
      username,
      usernameKey: key,
      salt,
      hash,
      createdAt: current,
      updatedAt: current,
      history: [],
      progress: {},
    };
    return mutate(() => {
      pruneSessions();
      document.accounts.push(record);
      const token = issueSession(record.id);
      return { account: publicAccount(record), token };
    });
  }

  function login({ username: rawUsername, password } = {}) {
    const username = normalizeUsername(rawUsername);
    const key = usernameKey(username);
    const record = key ? document.accounts.find(item => item.usernameKey === key) : null;
    if (!record || typeof password !== 'string' || !verifyPassword(password, record.salt, record.hash)) {
      throw accountError('用户名或密码错误', 'INVALID_CREDENTIALS', 401);
    }
    return mutate(() => {
      pruneSessions();
      const token = issueSession(record.id);
      return { account: publicAccount(record), token };
    });
  }

  function logout(token) {
    if (!token) return false;
    const hash = tokenHash(token);
    if (!document.sessions[hash]) return false;
    return mutate(() => {
      delete document.sessions[hash];
      return true;
    });
  }

  function authenticate(token) {
    if (typeof token !== 'string' || !token) return null;
    const hash = tokenHash(token);
    const session = document.sessions[hash];
    if (!session) return null;
    if (!Number.isFinite(Number(session.expiresAt)) || Number(session.expiresAt) <= now()) {
      mutate(() => { delete document.sessions[hash]; });
      return null;
    }
    const record = findAccountById(session.accountId);
    if (!record) {
      mutate(() => { delete document.sessions[hash]; });
      return null;
    }
    return publicAccount(record);
  }

  function requireAccount(accountId) {
    const record = findAccountById(accountId);
    if (!record) throw accountError('账号不存在', 'ACCOUNT_NOT_FOUND', 404);
    return record;
  }

  function historyOf(record) {
    return {
      history: structuredClone(Array.isArray(record.history) ? record.history : []),
      progress: structuredClone(record.progress && typeof record.progress === 'object' ? record.progress : {}),
    };
  }

  function getHistory(accountId) {
    return historyOf(requireAccount(accountId));
  }

  function syncHistory(accountId, payload = {}) {
    const record = requireAccount(accountId);
    const current = now();
    return mutate(() => {
      record.history = mergeHistory(record.history, payload.history, current);
      record.progress = mergeProgress(record.progress, payload.progress);
      record.updatedAt = current;
      return historyOf(record);
    });
  }

  function recordProgress(accountId, payload = {}) {
    const record = requireAccount(accountId);
    const current = now();
    const entry = sanitizeHistoryEntry(payload.entry, current);
    if (!entry) throw accountError('播放记录无效', 'BAD_HISTORY', 400);
    const progressEntry = sanitizeProgressEntry(payload.progress || {
      time: entry.time,
      duration: entry.duration,
      updatedAt: entry.updatedAt,
    }, current);
    if (!progressEntry) throw accountError('播放进度无效', 'BAD_PROGRESS', 400);
    return mutate(() => {
      const rest = (Array.isArray(record.history) ? record.history : []).filter(item => item?.sid !== entry.sid);
      record.history = [entry, ...rest]
        .sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0))
        .slice(0, MAX_HISTORY);
      const progressMap = new Map(Object.entries(record.progress && typeof record.progress === 'object' ? record.progress : {}));
      progressMap.set(`${entry.sid}:${entry.epIndex}`, progressEntry);
      record.progress = trimProgress(progressMap);
      record.updatedAt = current;
      return historyOf(record);
    });
  }

  function clearHistory(accountId) {
    const record = requireAccount(accountId);
    return mutate(() => {
      record.history = [];
      record.progress = {};
      record.updatedAt = now();
      return historyOf(record);
    });
  }

  function adminAccountRows(query = '') {
    const current = now();
    const needle = normalizeUsername(query).toLowerCase();
    const activeSessions = Object.values(document.sessions).filter(session =>
      session && Number.isFinite(Number(session.expiresAt)) && Number(session.expiresAt) > current);
    return document.accounts
      .filter((record) => {
        if (!needle) return true;
        return String(record.usernameKey || usernameKey(record.username)).includes(needle)
          || String(record.id).toLowerCase().includes(needle);
      })
      .map((record) => {
        const accountSessions = activeSessions.filter(session => session.accountId === record.id);
        return {
          ...publicAccount(record),
          updatedAt: Number(record.updatedAt || record.createdAt || 0),
          historyCount: Array.isArray(record.history) ? record.history.length : 0,
          progressCount: record.progress && typeof record.progress === 'object' && !Array.isArray(record.progress)
            ? Object.keys(record.progress).length : 0,
          sessions: accountSessions.length,
          lastSessionAt: accountSessions.reduce((latest, session) => Math.max(latest, Number(session.createdAt) || 0), 0),
        };
      })
      .sort((left, right) => right.createdAt - left.createdAt);
  }

  function listAccounts({ query = '', page = 1, pageSize = 20 } = {}) {
    const size = Math.max(1, Math.min(100, Math.trunc(Number(pageSize) || 20)));
    const currentPage = Math.max(1, Math.trunc(Number(page) || 1));
    const rows = adminAccountRows(query);
    const start = (currentPage - 1) * size;
    return {
      total: rows.length,
      page: currentPage,
      pageSize: size,
      accounts: rows.slice(start, start + size),
    };
  }

  function revokeSessions(accountId) {
    const record = requireAccount(accountId);
    let removed = 0;
    mutate(() => {
      for (const [hash, session] of Object.entries(document.sessions)) {
        if (session?.accountId !== record.id) continue;
        delete document.sessions[hash];
        removed += 1;
      }
    });
    return { account: publicAccount(record), removed };
  }

  function deleteAccount(accountId) {
    const record = requireAccount(accountId);
    let removedSessions = 0;
    mutate(() => {
      document.accounts = document.accounts.filter(item => item.id !== record.id);
      for (const [hash, session] of Object.entries(document.sessions)) {
        if (session?.accountId !== record.id) continue;
        delete document.sessions[hash];
        removedSessions += 1;
      }
    });
    return { account: publicAccount(record), removedSessions };
  }

  function countAccounts() {
    return document.accounts.length;
  }

  return {
    filePath,
    register,
    login,
    logout,
    authenticate,
    getHistory,
    syncHistory,
    recordProgress,
    clearHistory,
    listAccounts,
    revokeSessions,
    deleteAccount,
    countAccounts,
  };
}

module.exports = {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  createLocalAccountStore,
  sanitizeHistoryEntry,
  sanitizeProgressEntry,
  mergeHistory,
  mergeProgress,
  verifyPassword,
};
