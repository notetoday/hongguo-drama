// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const LOCKED_EPISODE_CODES = new Set([
  'PREVIEW_ONLY', 'HTTP_404', 'PUBLIC_ACCESS_LIMITED',
]);

const NON_RETRYABLE_SOURCE_CODES = new Set([
  ...LOCKED_EPISODE_CODES,
  'BAD_KEY', 'ERR_CANCELED', 'QUALITY_UNAVAILABLE', 'NO_COMPATIBLE_SOURCE', 'INVALID_OPTIONS',
]);

function isLockedEpisodeFailure(failure) {
  if (!failure || typeof failure !== 'object') return false;
  const code = String(failure.code || '');
  if (LOCKED_EPISODE_CODES.has(code)) return true;
  if (code === 'SOURCE_UNAVAILABLE' && Array.isArray(failure.sources) && failure.sources.length) {
    return failure.sources.every(item => LOCKED_EPISODE_CODES.has(String(item?.code || '')));
  }
  return false;
}

function isRetryableSourceFetchFailure(failure, timedOut) {
  if (isLockedEpisodeFailure(failure)) return false;
  const code = String(failure?.code || '');
  if (timedOut) return true;
  if (!code) return true;
  if (code === 'SOURCE_UNAVAILABLE' && Array.isArray(failure?.sources) && failure.sources.length) {
    return failure.sources.some(item => isRetryableSourceFetchFailure(item, false));
  }
  return !NON_RETRYABLE_SOURCE_CODES.has(code);
}

module.exports = {
  LOCKED_EPISODE_CODES,
  NON_RETRYABLE_SOURCE_CODES,
  isLockedEpisodeFailure,
  isRetryableSourceFetchFailure,
};
