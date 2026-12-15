const fs = require('node:fs');
const { resolveDatabase } = require('./sqlite-store');

const MIN_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_BYTES = 1024 * 1024 * 1024 * 1024;
const MIN_JOBS = 1;
const MAX_JOBS = 16;
const MIN_PRESENCE_TTL_MS = 15000;
const MAX_PRESENCE_TTL_MS = 10 * 60 * 1000;
const MAX_ANNOUNCEMENT = 500;

function finiteInteger(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function sanitizeSettings(input = {}, base = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const fallback = base && typeof base === 'object' ? base : {};
  const pick = (key, fallbackValue) => (Object.prototype.hasOwnProperty.call(source, key) ? source[key] : fallbackValue);
  return {
    cacheMaxBytes: finiteInteger(
      pick('cacheMaxBytes', fallback.cacheMaxBytes ?? 20 * 1024 * 1024 * 1024),
      fallback.cacheMaxBytes ?? 20 * 1024 * 1024 * 1024,
      MIN_CACHE_BYTES,
      MAX_CACHE_BYTES,
    ),
    maxJobs: finiteInteger(pick('maxJobs', fallback.maxJobs ?? 2), fallback.maxJobs ?? 2, MIN_JOBS, MAX_JOBS),
    presenceTtlMs: finiteInteger(
      pick('presenceTtlMs', fallback.presenceTtlMs ?? 90 * 1000),
      fallback.presenceTtlMs ?? 90 * 1000,
      MIN_PRESENCE_TTL_MS,
      MAX_PRESENCE_TTL_MS,
    ),
    registrationEnabled: pick('registrationEnabled', fallback.registrationEnabled ?? true) === true,
    maintenanceMode: pick('maintenanceMode', fallback.maintenanceMode ?? false) === true,
    announcement: String(pick('announcement', fallback.announcement ?? '')).trim().slice(0, MAX_ANNOUNCEMENT),
  };
}

function createSiteSettingsStore({
  db,
  dbPath,
  legacyFilePath,
  defaults = {},
} = {}) {
  if (!db && !dbPath) throw new Error('系统设置数据库路径不能为空');
  const database = resolveDatabase({ db, dbPath });
  const base = sanitizeSettings(defaults, {});
  const selectStatement = database.prepare('SELECT * FROM site_settings WHERE id = 1');
  const upsertStatement = database.prepare(`
    INSERT INTO site_settings (
      id, cache_max_bytes, max_jobs, presence_ttl_ms,
      registration_enabled, maintenance_mode, announcement, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      cache_max_bytes = excluded.cache_max_bytes,
      max_jobs = excluded.max_jobs,
      presence_ttl_ms = excluded.presence_ttl_ms,
      registration_enabled = excluded.registration_enabled,
      maintenance_mode = excluded.maintenance_mode,
      announcement = excluded.announcement,
      updated_at = excluded.updated_at
  `);
  let settings = base;

  function persist() {
    upsertStatement.run(
      settings.cacheMaxBytes,
      settings.maxJobs,
      settings.presenceTtlMs,
      settings.registrationEnabled ? 1 : 0,
      settings.maintenanceMode ? 1 : 0,
      settings.announcement,
      Date.now(),
    );
  }

  const row = selectStatement.get();
  if (row) {
    settings = sanitizeSettings({
      cacheMaxBytes: row.cache_max_bytes,
      maxJobs: row.max_jobs,
      presenceTtlMs: row.presence_ttl_ms,
      registrationEnabled: Number(row.registration_enabled) === 1,
      maintenanceMode: Number(row.maintenance_mode) === 1,
      announcement: row.announcement,
    }, base);
  } else if (legacyFilePath) {
    try {
      if (fs.existsSync(legacyFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(legacyFilePath, 'utf8'));
        settings = sanitizeSettings(parsed, base);
        persist();
      }
    } catch (error) {
      console.warn(`[settings] 读取系统设置失败，使用默认值：${error.message}`);
      settings = base;
    }
  }

  return {
    get() {
      return { ...settings };
    },
    update(patch = {}) {
      const next = sanitizeSettings(patch, settings);
      settings = next;
      persist();
      return { ...settings };
    },
    publicConfig() {
      return {
        announcement: settings.announcement,
        maintenanceMode: settings.maintenanceMode,
        registrationEnabled: settings.registrationEnabled,
      };
    },
    limits: {
      cacheMaxBytes: [MIN_CACHE_BYTES, MAX_CACHE_BYTES],
      maxJobs: [MIN_JOBS, MAX_JOBS],
      presenceTtlMs: [MIN_PRESENCE_TTL_MS, MAX_PRESENCE_TTL_MS],
      maxAnnouncement: MAX_ANNOUNCEMENT,
    },
  };
}

module.exports = {
  createSiteSettingsStore,
  sanitizeSettings,
  MIN_CACHE_BYTES,
  MAX_CACHE_BYTES,
  MIN_JOBS,
  MAX_JOBS,
  MIN_PRESENCE_TTL_MS,
  MAX_PRESENCE_TTL_MS,
  MAX_ANNOUNCEMENT,
};
