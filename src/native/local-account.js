const fs = require('node:fs');
const crypto = require('node:crypto');
const { resolveDatabase, runTransaction } = require('./sqlite-store');
const { isPublicMediaUrl } = require('./web-media-guard');

const SESSION_COOKIE = 'mc_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_HISTORY = 60;
const MAX_PROGRESS = 500;
const MAX_ACCOUNTS = 5000;
const MAX_SESSIONS_PER_ACCOUNT = 12;
const MAX_BYTES = 8 * 1024 * 1024;
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,24}$/;
const NICKNAME_PATTERN = /^[A-Za-z0-9_\-\u4e00-\u9fff]{1,24}$/;
const ADMIN_RESERVED_TERMS = [
  'admin', 'administrator', 'sysadmin', 'superadmin', 'root', 'system',
  'official', 'support', 'moderator', 'webmaster',
  '管理员', '管理', '官方', '客服', '系统', '站长', '版主', '后台', '超管', '超级管理员', '超级用户',
];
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
    throw accountError('用户名需为 3 至 24 位英文字母、数字或下划线', 'USERNAME_INVALID');
  }
}

function validateNickname(value) {
  const nickname = normalizeUsername(value);
  if (nickname && !NICKNAME_PATTERN.test(nickname)) {
    throw accountError('昵称需为 1 至 24 位中文、英文字母、数字、下划线或短横线', 'NICKNAME_INVALID');
  }
  return nickname;
}

function sanitizeAvatarUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.length > 1000) return '';
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || !isPublicMediaUrl(text)) return '';
  } catch {
    return '';
  }
  return text;
}

function compactUsername(value) {
  return normalizeUsername(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

function isAdminRelatedUsername(username, adminUsername = '') {
  const candidate = compactUsername(username);
  if (!candidate) return false;
  const adminKey = compactUsername(adminUsername);
  if (adminKey && candidate.includes(adminKey)) return true;
  return ADMIN_RESERVED_TERMS.some(term => candidate.includes(term));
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
  return {
    id: record.id,
    username: record.username,
    nickname: record.nickname || '',
    avatarUrl: record.avatarUrl || '',
    createdAt: record.createdAt,
  };
}

function cleanBanReason(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function banExpired(record, current) {
  if (record?.banned !== true) return false;
  const expiresAt = Number(record.banExpiresAt);
  return Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= current;
}

function banActive(record, current) {
  return record?.banned === true && !banExpired(record, current);
}

function clearBanFields(record) {
  record.banned = false;
  delete record.bannedAt;
  delete record.banReason;
  delete record.banExpiresAt;
}

function createLocalAccountStore({
  db,
  dbPath,
  legacyFilePath,
  now = Date.now,
  maxAccounts = MAX_ACCOUNTS,
  getAdminUsername = () => '',
} = {}) {
  if (!db && !dbPath) throw new Error('账号数据库路径不能为空');
  const database = resolveDatabase({ db, dbPath });

  function parseStoredJson(text, fallback) {
    try {
      const value = JSON.parse(text);
      return value ?? fallback;
    } catch {
      return fallback;
    }
  }

  function loadFromDatabase() {
    const accounts = database.prepare('SELECT * FROM local_accounts').all().map((row) => {
      const record = {
        id: row.id,
        username: row.username,
        usernameKey: row.username_key,
        nickname: String(row.nickname || ''),
        avatarUrl: String(row.avatar_url || ''),
        salt: row.salt,
        hash: row.hash,
        createdAt: Number(row.created_at) || 0,
        updatedAt: Number(row.updated_at) || 0,
        history: parseStoredJson(row.history_json, []),
        progress: parseStoredJson(row.progress_json, {}),
      };
      if (Number(row.banned) === 1) {
        record.banned = true;
        record.bannedAt = Number(row.banned_at) || 0;
        record.banReason = String(row.ban_reason || '');
        record.banExpiresAt = Number(row.ban_expires_at) || 0;
      }
      return record;
    }).filter(item => item && item.id && item.username);
    const sessions = {};
    for (const row of database.prepare('SELECT * FROM local_account_sessions').all()) {
      sessions[row.token_hash] = {
        accountId: row.account_id,
        createdAt: Number(row.created_at) || 0,
        expiresAt: Number(row.expires_at) || 0,
      };
    }
    return { version: 1, accounts, sessions };
  }

  const insertAccount = database.prepare(`
    INSERT INTO local_accounts (
      id, username, username_key, nickname, avatar_url, salt, hash, created_at, updated_at,
      banned, banned_at, ban_reason, ban_expires_at, history_json, progress_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertSession = database.prepare(`
    INSERT INTO local_account_sessions (token_hash, account_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
  `);

  function persist() {
    database.exec('DELETE FROM local_account_sessions');
    database.exec('DELETE FROM local_accounts');
    for (const record of document.accounts) {
      insertAccount.run(
        record.id,
        record.username,
        record.usernameKey || usernameKey(record.username),
        String(record.nickname || ''),
        String(record.avatarUrl || ''),
        record.salt,
        record.hash,
        Number(record.createdAt) || 0,
        Number(record.updatedAt) || 0,
        record.banned === true ? 1 : 0,
        Number(record.bannedAt) || 0,
        String(record.banReason || ''),
        Number(record.banExpiresAt) || 0,
        JSON.stringify(Array.isArray(record.history) ? record.history : []),
        JSON.stringify(record.progress && typeof record.progress === 'object' ? record.progress : {}),
      );
    }
    for (const [hash, session] of Object.entries(document.sessions)) {
      if (!session || !findAccountById(session.accountId)) continue;
      insertSession.run(
        hash,
        session.accountId,
        Number(session.createdAt) || 0,
        Number(session.expiresAt) || 0,
      );
    }
  }

  function readLegacyDocument() {
    if (!legacyFilePath) return null;
    if (!fs.existsSync(legacyFilePath)) return null;
    let parsed;
    try {
      const stat = fs.statSync(legacyFilePath);
      if (stat.size > MAX_BYTES) throw new Error('账号数据文件超过大小上限');
      parsed = JSON.parse(fs.readFileSync(legacyFilePath, 'utf8'));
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

  let document = loadFromDatabase();
  if (!document.accounts.length && !Object.keys(document.sessions).length) {
    const legacy = readLegacyDocument();
    if (legacy) {
      document = legacy;
      runTransaction(database, persist);
    }
  }

  function mutate(run) {
    const snapshot = structuredClone(document);
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      persist();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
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
    if (isAdminRelatedUsername(username, getAdminUsername())) {
      throw accountError('该用户名包含管理员保留字样，请更换其他用户名', 'USERNAME_RESERVED');
    }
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
      nickname: '',
      avatarUrl: '',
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

  function assertNotBanned(record, current) {
    if (!banActive(record, current)) return;
    const expiresAt = Number(record.banExpiresAt) || 0;
    const suffix = expiresAt > 0 ? `，解封时间：${new Date(expiresAt).toISOString()}` : '';
    throw accountError(`账号已被封禁${suffix}`, 'ACCOUNT_BANNED', 403);
  }

  function login({ username: rawUsername, password } = {}) {
    const username = normalizeUsername(rawUsername);
    const key = usernameKey(username);
    const record = key ? document.accounts.find(item => item.usernameKey === key) : null;
    if (!record || typeof password !== 'string' || !verifyPassword(password, record.salt, record.hash)) {
      throw accountError('用户名或密码错误', 'INVALID_CREDENTIALS', 401);
    }
    const current = now();
    assertNotBanned(record, current);
    return mutate(() => {
      if (record.banned === true) clearBanFields(record);
      pruneSessions();
      const token = issueSession(record.id);
      return { account: publicAccount(record), token };
    });
  }

  function loginAdminProfile({ username: rawUsername } = {}) {
    const username = normalizeUsername(rawUsername);
    const key = usernameKey(username);
    if (!key) throw accountError('用户名无效', 'USERNAME_INVALID');
    const current = now();
    let record = document.accounts.find(item => item.usernameKey === key);
    if (record) {
      assertNotBanned(record, current);
      return mutate(() => {
        if (record.banned === true) clearBanFields(record);
        pruneSessions();
        const token = issueSession(record.id);
        return { account: publicAccount(record), token };
      });
    }
    if (document.accounts.length >= maxAccounts) {
      throw accountError('账号数量已达上限', 'ACCOUNT_LIMIT', 503);
    }
    const { salt, hash } = hashPassword(crypto.randomBytes(32).toString('base64url'));
    record = {
      id: crypto.randomUUID(),
      username,
      usernameKey: key,
      nickname: '',
      avatarUrl: '',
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

  function hasAccountUsername(username, exceptUsername = '') {
    const key = usernameKey(username);
    if (!key) return false;
    const exceptKey = exceptUsername ? usernameKey(exceptUsername) : '';
    return document.accounts.some(item => item.usernameKey === key && item.usernameKey !== exceptKey);
  }

  function renameAdminProfile(previousUsername, nextUsername) {
    const previousKey = usernameKey(previousUsername);
    const username = normalizeUsername(nextUsername);
    const nextKey = usernameKey(username);
    if (!previousKey || !nextKey) return { account: null, removedSessions: 0 };
    const record = document.accounts.find(item => item.usernameKey === previousKey);
    if (!record) return { account: null, removedSessions: 0 };
    if (nextKey !== previousKey && document.accounts.some(item => item.usernameKey === nextKey)) {
      throw accountError('该用户名已被使用', 'USERNAME_TAKEN', 409);
    }
    let removedSessions = 0;
    mutate(() => {
      record.username = username;
      record.usernameKey = nextKey;
      record.updatedAt = now();
      for (const [hash, session] of Object.entries(document.sessions)) {
        if (session?.accountId !== record.id) continue;
        delete document.sessions[hash];
        removedSessions += 1;
      }
    });
    return { account: publicAccount(record), removedSessions };
  }

  function revokeAdminProfileSessions(username) {
    const key = usernameKey(username);
    const record = key ? document.accounts.find(item => item.usernameKey === key) : null;
    if (!record) return { account: null, removed: 0 };
    return revokeSessions(record.id);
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
    if (record.banned === true) {
      if (banActive(record, now())) {
        mutate(() => { delete document.sessions[hash]; });
        return null;
      }
      mutate(() => { clearBanFields(record); });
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
      record.history = mergeHistory(record.history, [entry], current);
      const progressMap = new Map(Object.entries(record.progress && typeof record.progress === 'object' && !Array.isArray(record.progress) ? record.progress : {}));
      const progressKey = `${entry.sid}:${entry.epIndex}`;
      const existingProgress = progressMap.get(progressKey);
      if (!existingProgress || progressEntry.updatedAt >= Number(existingProgress.updatedAt || 0)) {
        progressMap.set(progressKey, progressEntry);
      }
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

  function setNickname(accountId, value) {
    const record = requireAccount(accountId);
    const nickname = validateNickname(value);
    mutate(() => {
      record.nickname = nickname;
      record.updatedAt = now();
    });
    return publicAccount(record);
  }

  function setAvatar(accountId, avatarUrl) {
    const record = requireAccount(accountId);
    const login = avatarUrl === '' || avatarUrl == null;
    const next = login ? '' : sanitizeAvatarUrl(avatarUrl);
    if (!login && !next) throw accountError('头像地址无效', 'AVATAR_INVALID');
    mutate(() => {
      record.avatarUrl = next;
      record.updatedAt = now();
    });
    return publicAccount(record);
  }

  function adminAccountRows(options = {}) {
    const opts = typeof options === 'string' ? { query: options } : (options || {});
    const current = now();
    const needle = normalizeUsername(opts.query || '').toLowerCase();
    const status = ['all', 'active', 'banned'].includes(opts.status) ? opts.status : 'all';
    const sort = ['createdAt', 'updatedAt', 'bannedAt', 'username', 'sessions', 'historyCount'].includes(opts.sort)
      ? opts.sort : 'createdAt';
    const direction = opts.order === 'asc' ? 1 : -1;
    const activeSessions = Object.values(document.sessions).filter(session =>
      session && Number.isFinite(Number(session.expiresAt)) && Number(session.expiresAt) > current);
    const rows = document.accounts
      .filter((record) => {
        if (!needle) return true;
        return String(record.usernameKey || usernameKey(record.username)).includes(needle)
          || String(record.id).toLowerCase().includes(needle);
      })
      .map((record) => {
        const accountSessions = activeSessions.filter(session => session.accountId === record.id);
        const banned = banActive(record, current);
        return {
          ...publicAccount(record),
          banned,
          bannedAt: banned ? Number(record.bannedAt || 0) : 0,
          banReason: banned ? cleanBanReason(record.banReason) : '',
          banExpiresAt: banned ? Number(record.banExpiresAt || 0) : 0,
          updatedAt: Number(record.updatedAt || record.createdAt || 0),
          historyCount: Array.isArray(record.history) ? record.history.length : 0,
          progressCount: record.progress && typeof record.progress === 'object' && !Array.isArray(record.progress)
            ? Object.keys(record.progress).length : 0,
          sessions: accountSessions.length,
          lastSessionAt: accountSessions.reduce((latest, session) => Math.max(latest, Number(session.createdAt) || 0), 0),
        };
      })
      .filter(row => status === 'all' || (status === 'banned' ? row.banned : !row.banned));
    rows.sort((left, right) => {
      const primary = sort === 'username'
        ? left.username.localeCompare(right.username, 'zh')
        : Number(left[sort] || 0) - Number(right[sort] || 0);
      return primary * direction || right.createdAt - left.createdAt;
    });
    return rows;
  }

  function listAccounts({ query = '', page = 1, pageSize = 20, status = 'all', sort = 'createdAt', order = 'desc' } = {}) {
    const size = Math.max(1, Math.min(100, Math.trunc(Number(pageSize) || 20)));
    const currentPage = Math.max(1, Math.trunc(Number(page) || 1));
    const rows = adminAccountRows({ query, status, sort, order });
    const current = now();
    const start = (currentPage - 1) * size;
    return {
      total: rows.length,
      allTotal: document.accounts.length,
      bannedTotal: document.accounts.filter(record => banActive(record, current)).length,
      page: currentPage,
      pageSize: size,
      accounts: rows.slice(start, start + size),
    };
  }

  function exportAccounts({ query = '', status = 'all', sort = 'createdAt', order = 'desc' } = {}) {
    return adminAccountRows({ query, status, sort, order });
  }

  function accountDetail(accountId) {
    const record = requireAccount(accountId);
    const row = adminAccountRows({ query: record.id }).find(item => item.id === record.id);
    const current = now();
    const sessions = Object.entries(document.sessions)
      .filter(([, session]) => session?.accountId === record.id
        && Number.isFinite(Number(session.expiresAt)) && Number(session.expiresAt) > current)
      .map(([hash, session]) => ({
        id: hash.slice(0, 10),
        createdAt: Number(session.createdAt) || 0,
        expiresAt: Number(session.expiresAt) || 0,
      }))
      .sort((left, right) => right.createdAt - left.createdAt);
    return {
      account: row,
      ...historyOf(record),
      sessions,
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

  function setBanned(accountId, banned, options = {}) {
    const record = requireAccount(accountId);
    const next = banned === true;
    const current = now();
    const reason = cleanBanReason(options?.reason);
    const requestedExpiry = Number(options?.expiresAt);
    const expiresAt = next && Number.isFinite(requestedExpiry) && requestedExpiry > current
      ? Math.trunc(requestedExpiry) : 0;
    let removedSessions = 0;
    mutate(() => {
      record.banned = next;
      if (next) {
        record.bannedAt = current;
        record.banReason = reason;
        record.banExpiresAt = expiresAt;
        for (const [hash, session] of Object.entries(document.sessions)) {
          if (session?.accountId !== record.id) continue;
          delete document.sessions[hash];
          removedSessions += 1;
        }
      } else {
        delete record.bannedAt;
        delete record.banReason;
        delete record.banExpiresAt;
      }
    });
    return {
      account: publicAccount(record),
      banned: next,
      bannedAt: next ? current : 0,
      banReason: next ? reason : '',
      banExpiresAt: next ? expiresAt : 0,
      removedSessions,
    };
  }

  function resetPassword(accountId, password) {
    const record = requireAccount(accountId);
    validatePassword(password);
    const { salt, hash } = hashPassword(password);
    const current = now();
    let removedSessions = 0;
    mutate(() => {
      record.salt = salt;
      record.hash = hash;
      record.updatedAt = current;
      for (const [sessionHash, session] of Object.entries(document.sessions)) {
        if (session?.accountId !== record.id) continue;
        delete document.sessions[sessionHash];
        removedSessions += 1;
      }
    });
    return { account: publicAccount(record), removedSessions };
  }

  function countAccountsCreatedSince(timestamp) {
    const since = Number(timestamp);
    if (!Number.isFinite(since)) return 0;
    return document.accounts.filter(record => Number(record.createdAt) >= since).length;
  }

  function countAccounts() {
    return document.accounts.length;
  }

  function countBannedAccounts() {
    const current = now();
    return document.accounts.filter(item => banActive(item, current)).length;
  }

  return {
    dbPath,
    register,
    login,
    loginAdminProfile,
    hasAccountUsername,
    renameAdminProfile,
    revokeAdminProfileSessions,
    logout,
    setNickname,
    setAvatar,
    authenticate,
    getHistory,
    syncHistory,
    recordProgress,
    clearHistory,
    listAccounts,
    exportAccounts,
    accountDetail,
    revokeSessions,
    deleteAccount,
    setBanned,
    resetPassword,
    countAccounts,
    countBannedAccounts,
    countAccountsCreatedSince,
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
  isAdminRelatedUsername,
};
