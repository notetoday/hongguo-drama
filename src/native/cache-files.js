const path = require('node:path');

const CACHE_SID_PATTERN = /^\d{1,30}$/;
const CACHE_VID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const CACHE_TAG_PATTERN = /^[A-Za-z0-9]{1,40}$/;

function cacheBaseOf(name) {
  const raw = String(name || '');
  if (!raw || raw.startsWith('.')) return '';
  if (raw.endsWith('.part.hls')) return raw.slice(0, -'.part.hls'.length);
  if (raw.endsWith('.hls')) return raw.slice(0, -'.hls'.length);
  const match = /\.(dec\.mp4|part\.mp4|mp4|json)$/.exec(raw);
  if (!match) return '';
  return raw.slice(0, -match[0].length);
}

function parseCacheBase(base) {
  const text = String(base || '');
  if (!text || path.basename(text) !== text) return null;
  const first = text.indexOf('_');
  const last = text.lastIndexOf('_');
  if (first <= 0 || last <= first + 1 || last >= text.length - 1) return null;
  const sid = text.slice(0, first);
  const vid = text.slice(first + 1, last);
  const tag = text.slice(last + 1);
  if (!CACHE_SID_PATTERN.test(sid)) return null;
  if (!CACHE_VID_PATTERN.test(vid)) return null;
  if (!CACHE_TAG_PATTERN.test(tag)) return null;
  return { sid, vid, tag };
}

function isValidCacheIdentity(sid, vid, tag) {
  return CACHE_SID_PATTERN.test(String(sid || ''))
    && CACHE_VID_PATTERN.test(String(vid || ''))
    && CACHE_TAG_PATTERN.test(String(tag || ''));
}

module.exports = {
  CACHE_SID_PATTERN,
  CACHE_VID_PATTERN,
  CACHE_TAG_PATTERN,
  cacheBaseOf,
  parseCacheBase,
  isValidCacheIdentity,
};
