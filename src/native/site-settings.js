const fs = require('node:fs');
const { resolveDatabase } = require('./sqlite-store');
const {
  TRANSCODE_MAXRATE_OPTIONS,
  TRANSCODE_CRF_MIN,
  TRANSCODE_CRF_MAX,
  TRANSCODE_PRESETS,
  DEFAULT_TRANSCODE_MAXRATE_MBPS,
  DEFAULT_TRANSCODE_CRF,
  DEFAULT_TRANSCODE_PRESET,
} = require('./transcode-options');

const MIN_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_BYTES = 1024 * 1024 * 1024 * 1024;
const MIN_JOBS = 1;
const MAX_JOBS = 16;
const MIN_PRESENCE_TTL_MS = 15000;
const MAX_PRESENCE_TTL_MS = 10 * 60 * 1000;
const MAX_ANNOUNCEMENT = 500;
const DEFAULT_AVATAR_STORAGE = {
  repo: '',
  branch: 'main',
  path: 'avatars',
  cdn: '',
  token: '',
};

function sanitizeAvatarStorage(input = {}, base = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const fallback = base && typeof base === 'object' ? base : {};
  const pick = (key, fallbackValue) => (Object.prototype.hasOwnProperty.call(source, key) ? source[key] : fallbackValue);
  const branch = String(pick('branch', fallback.branch ?? DEFAULT_AVATAR_STORAGE.branch)).trim().slice(0, 100) || 'main';
  const rawPath = String(pick('path', fallback.path ?? DEFAULT_AVATAR_STORAGE.path)).trim().replace(/^\/+|\/+$/g, '').slice(0, 255);
  return {
    repo: String(pick('repo', fallback.repo ?? DEFAULT_AVATAR_STORAGE.repo)).trim().slice(0, 200),
    branch,
    path: rawPath || 'avatars',
    cdn: String(pick('cdn', fallback.cdn ?? DEFAULT_AVATAR_STORAGE.cdn)).trim().replace(/\/+$/g, '').slice(0, 500),
    token: String(pick('token', fallback.token ?? DEFAULT_AVATAR_STORAGE.token) ?? '').trim().slice(0, 2048),
  };
}

function finiteInteger(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function sanitizeTranscodeMaxrate(value, fallback) {
  const number = Number(value);
  if (TRANSCODE_MAXRATE_OPTIONS.includes(number)) return number;
  const fallbackNumber = Number(fallback);
  return TRANSCODE_MAXRATE_OPTIONS.includes(fallbackNumber) ? fallbackNumber : DEFAULT_TRANSCODE_MAXRATE_MBPS;
}

function sanitizeTranscodePreset(value, fallback) {
  const preset = String(value ?? '').trim().toLowerCase();
  if (TRANSCODE_PRESETS.includes(preset)) return preset;
  const fallbackPreset = String(fallback ?? '').trim().toLowerCase();
  return TRANSCODE_PRESETS.includes(fallbackPreset) ? fallbackPreset : DEFAULT_TRANSCODE_PRESET;
}

function sanitizeSettings(input = {}, base = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const fallback = base && typeof base === 'object' ? base : {};
  const pick = (key, fallbackValue) => (Object.prototype.hasOwnProperty.call(source, key) ? source[key] : fallbackValue);
  const defaultMaxrate = fallback.transcodeMaxrateMbps ?? DEFAULT_TRANSCODE_MAXRATE_MBPS;
  const defaultCrf = fallback.transcodeCrf ?? DEFAULT_TRANSCODE_CRF;
  const defaultPreset = fallback.transcodePreset ?? DEFAULT_TRANSCODE_PRESET;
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
    transcodeMaxrateMbps: sanitizeTranscodeMaxrate(
      pick('transcodeMaxrateMbps', defaultMaxrate),
      defaultMaxrate,
    ),
    transcodeCrf: finiteInteger(
      pick('transcodeCrf', defaultCrf),
      finiteInteger(defaultCrf, DEFAULT_TRANSCODE_CRF, TRANSCODE_CRF_MIN, TRANSCODE_CRF_MAX),
      TRANSCODE_CRF_MIN,
      TRANSCODE_CRF_MAX,
    ),
    transcodePreset: sanitizeTranscodePreset(pick('transcodePreset', defaultPreset), defaultPreset),
    avatarStorage: sanitizeAvatarStorage(
      pick('avatarStorage', fallback.avatarStorage ?? DEFAULT_AVATAR_STORAGE),
      fallback.avatarStorage ?? DEFAULT_AVATAR_STORAGE,
    ),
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
      registration_enabled, maintenance_mode, announcement,
      transcode_maxrate_mbps, transcode_crf, transcode_preset,
      avatar_repo, avatar_branch, avatar_path, avatar_cdn, avatar_token, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      cache_max_bytes = excluded.cache_max_bytes,
      max_jobs = excluded.max_jobs,
      presence_ttl_ms = excluded.presence_ttl_ms,
      registration_enabled = excluded.registration_enabled,
      maintenance_mode = excluded.maintenance_mode,
      announcement = excluded.announcement,
      transcode_maxrate_mbps = excluded.transcode_maxrate_mbps,
      transcode_crf = excluded.transcode_crf,
      transcode_preset = excluded.transcode_preset,
      avatar_repo = excluded.avatar_repo,
      avatar_branch = excluded.avatar_branch,
      avatar_path = excluded.avatar_path,
      avatar_cdn = excluded.avatar_cdn,
      avatar_token = excluded.avatar_token,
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
      settings.transcodeMaxrateMbps,
      settings.transcodeCrf,
      settings.transcodePreset,
      settings.avatarStorage.repo,
      settings.avatarStorage.branch,
      settings.avatarStorage.path,
      settings.avatarStorage.cdn,
      settings.avatarStorage.token,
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
      transcodeMaxrateMbps: row.transcode_maxrate_mbps,
      transcodeCrf: row.transcode_crf,
      transcodePreset: row.transcode_preset,
      avatarStorage: {
        repo: row.avatar_repo,
        branch: row.avatar_branch,
        path: row.avatar_path,
        cdn: row.avatar_cdn,
        token: row.avatar_token,
      },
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
      return { ...settings, avatarStorage: { ...settings.avatarStorage } };
    },
    update(patch = {}) {
      const next = sanitizeSettings(patch, settings);
      settings = next;
      persist();
      return { ...settings, avatarStorage: { ...settings.avatarStorage } };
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
      transcodeMaxrateOptions: [...TRANSCODE_MAXRATE_OPTIONS],
      transcodeCrf: [TRANSCODE_CRF_MIN, TRANSCODE_CRF_MAX],
      transcodePresets: [...TRANSCODE_PRESETS],
    },
  };
}

module.exports = {
  createSiteSettingsStore,
  sanitizeSettings,
  sanitizeAvatarStorage,
  MIN_CACHE_BYTES,
  MAX_CACHE_BYTES,
  MIN_JOBS,
  MAX_JOBS,
  MIN_PRESENCE_TTL_MS,
  MAX_PRESENCE_TTL_MS,
  MAX_ANNOUNCEMENT,
  TRANSCODE_MAXRATE_OPTIONS,
  TRANSCODE_CRF_MIN,
  TRANSCODE_CRF_MAX,
  TRANSCODE_PRESETS,
  DEFAULT_TRANSCODE_MAXRATE_MBPS,
  DEFAULT_TRANSCODE_CRF,
  DEFAULT_TRANSCODE_PRESET,
};
