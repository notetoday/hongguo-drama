const fs = require('node:fs');
const { resolveDatabase } = require('./sqlite-store');

const MAX_SAMPLES = 720;
const MAX_ERRORS = 100;
const MAX_CACHE_ACCESS = 2000;
const MAX_DAYS = 60;
const MAX_DAILY_KEYS = 40;

function dayKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function sanitizeCounterMap(value) {
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, raw] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)) continue;
    result[key] = numberOrZero(raw);
  }
  return result;
}

function createAdminMetricsStore({
  db,
  dbPath,
  legacyFilePath,
  maxSamples = MAX_SAMPLES,
  maxErrors = MAX_ERRORS,
  now = Date.now,
} = {}) {
  if (!db && !dbPath) throw new Error('运行指标数据库路径不能为空');
  const database = resolveDatabase({ db, dbPath });
  const selectStatement = database.prepare('SELECT data FROM admin_metrics WHERE id = 1');
  const upsertStatement = database.prepare(`
    INSERT INTO admin_metrics (id, data, updated_at) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
  `);

  function emptyState() {
    return {
      version: 1,
      startedAt: now(),
      counters: {},
      daily: {},
      samples: [],
      recentErrors: [],
      cacheAccess: {},
      lastCacheBytes: 0,
    };
  }

  function normalize(raw) {
    const base = emptyState();
    if (!raw || typeof raw !== 'object') return base;
    const samples = Array.isArray(raw.samples) ? raw.samples.filter(item => item && typeof item === 'object').map(item => ({
      at: numberOrZero(item.at),
      online: numberOrZero(item.online),
      signedIn: numberOrZero(item.signedIn),
      guests: numberOrZero(item.guests),
      memoryRss: numberOrZero(item.memoryRss),
      cpuPercent: Math.min(100, numberOrZero(item.cpuPercent)),
      diskFree: numberOrZero(item.diskFree),
      diskTotal: numberOrZero(item.diskTotal),
      cacheBytes: numberOrZero(item.cacheBytes),
    })).slice(-maxSamples) : [];
    const recentErrors = Array.isArray(raw.recentErrors) ? raw.recentErrors.filter(item => item && typeof item === 'object').map(item => ({
      at: numberOrZero(item.at),
      path: String(item.path || '').slice(0, 160),
      status: numberOrZero(item.status),
      code: String(item.code || '').slice(0, 60),
      message: String(item.message || '').slice(0, 240),
    })).slice(-maxErrors) : [];
    const daily = {};
    if (raw.daily && typeof raw.daily === 'object' && !Array.isArray(raw.daily)) {
      for (const [key, counters] of Object.entries(raw.daily)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
        daily[key] = sanitizeCounterMap(counters);
      }
    }
    const cacheAccess = {};
    if (raw.cacheAccess && typeof raw.cacheAccess === 'object' && !Array.isArray(raw.cacheAccess)) {
      const rows = Object.entries(raw.cacheAccess)
        .filter(([key, value]) => key.length <= 160 && value && typeof value === 'object')
        .map(([key, value]) => [key, { at: numberOrZero(value.at), hits: numberOrZero(value.hits) }])
        .sort((left, right) => left[1].at - right[1].at)
        .slice(-MAX_CACHE_ACCESS);
      for (const [key, value] of rows) cacheAccess[key] = value;
    }
    return {
      version: 1,
      startedAt: numberOrZero(raw.startedAt) || base.startedAt,
      counters: sanitizeCounterMap(raw.counters),
      daily,
      samples,
      recentErrors,
      cacheAccess,
      lastCacheBytes: numberOrZero(raw.lastCacheBytes),
    };
  }

  let state = emptyState();
  let persistTimer = null;

  function persist() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    upsertStatement.run(JSON.stringify(state), now());
  }

  const storedRow = selectStatement.get();
  if (storedRow) {
    try {
      state = normalize(JSON.parse(storedRow.data));
    } catch (error) {
      console.warn(`[metrics] 读取运行指标失败，已从空指标开始：${error.message}`);
      state = emptyState();
    }
  } else if (legacyFilePath) {
    try {
      if (fs.existsSync(legacyFilePath)) {
        state = normalize(JSON.parse(fs.readFileSync(legacyFilePath, 'utf8')));
        persist();
      }
    } catch (error) {
      console.warn(`[metrics] 读取运行指标失败，已从空指标开始：${error.message}`);
      state = emptyState();
    }
  }

  function schedulePersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      try {
        upsertStatement.run(JSON.stringify(state), now());
      } catch (error) {
        console.warn(`[metrics] 保存运行指标失败：${error.message}`);
      }
    }, 1500);
    persistTimer.unref?.();
  }

  function pruneDaily(current) {
    const keys = Object.keys(state.daily).sort();
    while (keys.length > MAX_DAYS) {
      const key = keys.shift();
      delete state.daily[key];
    }
    const today = state.daily[dayKey(current)];
    if (today) {
      const keys = Object.keys(today);
      for (const key of keys.slice(0, Math.max(0, keys.length - MAX_DAILY_KEYS))) delete today[key];
    }
  }

  function increment(name, amount = 1) {
    const key = String(name || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
    if (!key) return;
    const value = numberOrZero(amount) || 1;
    const current = now();
    state.counters[key] = numberOrZero(state.counters[key]) + value;
    const todayKey = dayKey(current);
    if (!state.daily[todayKey]) state.daily[todayKey] = {};
    state.daily[todayKey][key] = numberOrZero(state.daily[todayKey][key]) + value;
    pruneDaily(current);
    schedulePersist();
  }

  function recordError({ path: requestPath = '', status = 500, code = '', message = '' } = {}) {
    state.recentErrors.push({
      at: now(),
      path: String(requestPath || '').slice(0, 160),
      status: numberOrZero(status),
      code: String(code || '').slice(0, 60),
      message: String(message || '').slice(0, 240),
    });
    if (state.recentErrors.length > maxErrors) state.recentErrors = state.recentErrors.slice(-maxErrors);
    increment('apiErrors');
  }

  function sample({ online = 0, signedIn = 0, guests = 0, memoryRss = 0, cpuPercent = 0, diskFree = 0, diskTotal = 0, cacheBytes = state.lastCacheBytes } = {}) {
    const entry = {
      at: now(),
      online: numberOrZero(online),
      signedIn: numberOrZero(signedIn),
      guests: numberOrZero(guests),
      memoryRss: numberOrZero(memoryRss),
      cpuPercent: Math.min(100, numberOrZero(cpuPercent)),
      diskFree: numberOrZero(diskFree),
      diskTotal: numberOrZero(diskTotal),
      cacheBytes: numberOrZero(cacheBytes),
    };
    const last = state.samples[state.samples.length - 1];
    if (last && entry.at - last.at < 5000) state.samples[state.samples.length - 1] = entry;
    else state.samples.push(entry);
    if (state.samples.length > maxSamples) state.samples = state.samples.slice(-maxSamples);
    schedulePersist();
    return { ...entry };
  }

  function touchCacheAccess(key, extra = {}) {
    const cleanKey = String(key || '').slice(0, 160);
    if (!cleanKey) return;
    const existing = state.cacheAccess[cleanKey] || { at: 0, hits: 0 };
    const next = {
      at: now(),
      hits: numberOrZero(existing.hits) + (extra.hit ? 1 : 0),
    };
    delete state.cacheAccess[cleanKey];
    state.cacheAccess[cleanKey] = next;
    while (Object.keys(state.cacheAccess).length > MAX_CACHE_ACCESS) {
      const oldest = Object.keys(state.cacheAccess)[0];
      delete state.cacheAccess[oldest];
    }
    schedulePersist();
  }

  function setCacheBytes(bytes) {
    const value = numberOrZero(bytes);
    const current = now();
    state.lastCacheBytes = value;
    const last = state.samples[state.samples.length - 1];
    if (last && current - last.at < 5 * 60 * 1000) last.cacheBytes = value;
    schedulePersist();
  }

  function cacheAccess(key) {
    const entry = state.cacheAccess[String(key || '')];
    return entry ? { ...entry } : null;
  }

  function snapshot({ sampleLimit = maxSamples } = {}) {
    const limit = Math.max(1, Math.min(maxSamples, Math.trunc(Number(sampleLimit) || maxSamples)));
    const current = now();
    return {
      startedAt: state.startedAt,
      counters: { ...state.counters },
      cacheBytes: state.lastCacheBytes,
      today: { ...(state.daily[dayKey(current)] || {}) },
      daily: Object.fromEntries(Object.entries(state.daily).map(([key, value]) => [key, { ...value }])),
      samples: state.samples.slice(-limit).map(item => ({ ...item })),
      recentErrors: state.recentErrors.slice().reverse().map(item => ({ ...item })),
    };
  }

  function flush() {
    try {
      persist();
    } catch (error) {
      console.warn(`[metrics] 保存运行指标失败：${error.message}`);
    }
  }

  return {
    increment,
    recordError,
    sample,
    touchCacheAccess,
    cacheAccess,
    setCacheBytes,
    snapshot,
    flush,
  };
}

module.exports = { createAdminMetricsStore };
