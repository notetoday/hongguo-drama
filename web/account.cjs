const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const axios = require('axios');

const { createAccountService, safeMessage } = require('../src/native/account-session');
const hongguo = require('../src/native/hongguo');

const DATA_DIR = process.env.WEB_DATA_DIR || path.join(__dirname, '.data');
const DB_FILE = process.env.WEB_DB_PATH || path.join(DATA_DIR, 'hongguo.db');
const SESSION_FILE = path.join(DATA_DIR, 'account-session.bin');
const KEY_FILE = path.join(DATA_DIR, 'account-session.key');

fs.mkdirSync(DATA_DIR, { recursive: true });

function readKey() {
  try {
    const existing = fs.readFileSync(KEY_FILE);
    if (existing.length === 32) return existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
  try { fs.chmodSync(KEY_FILE, 0o600); } catch {}
  return key;
}

const localKey = readKey();

const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'file',
  encryptString(text) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', localKey, iv);
    const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  },
  decryptString(buffer) {
    const raw = Buffer.from(buffer);
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', localKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  },
};

async function webRequest(url, options = {}) {
  const response = await axios({
    url,
    method: options.method || 'GET',
    headers: options.headers || {},
    timeout: 12000,
    maxRedirects: 0,
    responseType: 'text',
    transformResponse: [data => data],
    maxContentLength: 2 * 1024 * 1024,
    maxBodyLength: 1024 * 1024,
    validateStatus: () => true,
  });
  const headers = { ...(response.headers || {}) };
  const cookies = response.headers?.['set-cookie'];
  if (cookies) headers['set-cookie'] = Array.isArray(cookies) ? cookies : [cookies];
  return { status: response.status, headers, data: response.data || '' };
}

let latestProgress = null;
let sharedDatabase = null;
let service = null;

function setDatabase(db) {
  sharedDatabase = db || null;
}

function getService() {
  if (!service) {
    service = createAccountService({
      db: sharedDatabase || undefined,
      dbPath: sharedDatabase ? undefined : DB_FILE,
      legacyFilePath: SESSION_FILE,
      safeStorage,
      webRequest,
      onProgress: (progress) => { latestProgress = progress; },
      onAccountExpired: () => { if (typeof hongguo.setAccountAuth === 'function') hongguo.setAccountAuth(null); else hongguo.setAccountCookie(''); },
    });
  }
  return service;
}

let pending = null;

function syncCookie() {
  const service = getService();
  const cookie = service.cookie();
  const auth = typeof service.sourceAuth === 'function'
    ? service.sourceAuth()
    : (cookie ? { Cookie: cookie } : null);
  if (typeof hongguo.setAccountAuth === 'function') hongguo.setAccountAuth(auth);
  else hongguo.setAccountCookie(cookie);
  return cookie;
}

async function init() {
  pending = getService().status()
    .then((result) => { syncCookie(); return result; })
    .catch((error) => {
      console.warn('[Account] 恢复登录态失败:', safeMessage(error));
      return { success: true, signedIn: false, account: null };
    });
  return pending;
}

function ready() {
  return pending || init();
}

async function status() {
  const result = await ready();
  const restored = result?.signedIn ? result : await getService().status();
  syncCookie();
  if (restored?.signedIn) {
    if (restored.progress) latestProgress = restored.progress;
    return { signedIn: true, account: restored.account, progress: restored.progress || latestProgress || null };
  }
  return { signedIn: false, account: null, error: restored?.error };
}

async function startLogin() {
  await ready();
  const result = await getService().startLogin();
  return result;
}

async function pollLogin(loginId) {
  await ready();
  const result = await getService().pollLogin(String(loginId || ''));
  if (result?.status === 'signed-in') syncCookie();
  return result;
}

async function completeWebLogin(cookie) {
  await ready();
  const result = await getService().completeWebLogin(cookie);
  if (result?.status === 'signed-in') syncCookie();
  return result;
}

async function cancelLogin(loginId) {
  const result = getService().cancelLogin(loginId ? String(loginId) : undefined);
  return result || { success: true };
}

async function getLoginRegions() {
  await ready();
  return getService().getLoginRegions();
}

async function sendSmsCode(regionCode, phone) {
  await ready();
  return getService().sendSmsCode({ regionCode: String(regionCode || '86'), phone: String(phone || '') });
}

async function loginWithSms({ regionCode = '86', phone = '', code = '' } = {}) {
  await ready();
  const result = await getService().loginWithSms({
    regionCode: String(regionCode || '86'),
    phone: String(phone || ''),
    code: String(code || ''),
  });
  if (result?.status === 'signed-in') {
    latestProgress = null;
    syncCookie();
  }
  return result;
}

async function verifySmsMfa() {
  await ready();
  const result = await getService().verifySmsMfa();
  if (result?.status === 'signed-in') {
    latestProgress = null;
    syncCookie();
  }
  return result;
}

async function cancelSmsLogin() {
  return getService().cancelSmsLogin();
}

async function logout() {
  await ready();
  const result = await getService().logout();
  if (result?.success !== false) {
    latestProgress = null;
    if (typeof hongguo.setAccountAuth === 'function') hongguo.setAccountAuth(null);
    else hongguo.setAccountCookie('');
  }
  return result;
}

async function history(refresh = false) {
  await ready();
  const result = await getService().history({ refresh: refresh === true });
  syncCookie();
  if (result?.progress) latestProgress = result.progress;
  return result;
}

async function setProgressSync(accountId, enabled) {
  await ready();
  const result = getService().setProgressSync(String(accountId || ''), enabled === true);
  if (result?.progress) latestProgress = result.progress;
  return result;
}

async function reportProgress({ session, series, index, seconds, duration } = {}) {
  await ready();
  await getService().reportProgress(session, series, index, seconds, duration);
  return { success: true, progress: latestProgress };
}

async function uploadLocalHistory(accountId, items = []) {
  await ready();
  const result = await getService().uploadLocalHistory(String(accountId || ''), items);
  if (result?.progress) latestProgress = result.progress;
  return result;
}

module.exports = {
  setDatabase,
  init, ready, status, startLogin, pollLogin, completeWebLogin, cancelLogin, logout,
  getLoginRegions, sendSmsCode, loginWithSms, verifySmsMfa, cancelSmsLogin,
  history, setProgressSync, reportProgress, uploadLocalHistory,
};
