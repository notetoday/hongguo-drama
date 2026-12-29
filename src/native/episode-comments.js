// Read-only episode comments through the same signed comment API used by the
// official Android client. Request shape, cursor semantics and field layout
// are adapted from margbug01/MyDouyin internal/hg/comments.go (Apache-2.0).
// Only the list call is used; no account, cookie, like, reply or write
// endpoints are involved. See THIRD-PARTY-NOTICES.md for attribution.
'use strict';

const axios = require('axios');
const { createHash, randomBytes } = require('node:crypto');
const sign = require('./danmaku-sign');
const { fetchPublicDetails } = require('./public-details');

const APP_BASE = 'https://api5-normal-sinfonlineb.fqnovel.com';
const USER_AGENT =
  'com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; ' +
  'Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';
const FALLBACK_NOTICE = '评论接口暂时无法加载更多评论，仅展示官网预览的部分评论，请稍后重试。';
const MAX_LIMIT = 30;
const MAX_CURSOR_LENGTH = 8192;
const REQUEST_TIMEOUT = 6000;
const FALLBACK_DELAY_MS = 2000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const CACHE_TTL = 60 * 1000;
const CACHE_MAX = 128;
const MIN_REQUEST_GAP = 120;

const cache = new Map();
const pending = new Map();
let identity = null;
let nextRequestAt = 0;

function appIdentity() {
  if (!identity) identity = { deviceId: sign.newDeviceId(), installId: sign.newDeviceId() };
  return identity;
}

function validId(value) {
  return typeof value === 'string' && /^\d{6,30}$/.test(value);
}

function parseCursor(cursor) {
  if (cursor === null || cursor === undefined || cursor === '') return { value: '', offset: 0 };
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) return null;
  try {
    const value = JSON.parse(cursor);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (typeof value.session_id !== 'string' || !value.session_id || value.session_id.length > 200) return null;
    if (!Number.isInteger(value.offset) || value.offset < 0 || value.offset > 10_000_000) return null;
    return { value: cursor, offset: value.offset };
  } catch {
    return null;
  }
}

function waitForGap() {
  const now = Date.now();
  const wait = Math.max(0, nextRequestAt - now);
  nextRequestAt = Math.max(now, nextRequestAt) + MIN_REQUEST_GAP;
  return wait ? new Promise(resolve => setTimeout(resolve, wait)) : Promise.resolve();
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL });
}

function clearEpisodeCommentsCache() {
  cache.clear();
  pending.clear();
  nextRequestAt = 0;
}

function normalizeAvatar(value) {
  if (typeof value !== 'string') return '';
  const avatar = value.trim();
  if (!avatar || avatar.length > 4096 || !/^https?:\/\//i.test(avatar)) return '';
  return avatar.replace(/^http:/i, 'https:');
}

async function requestAppPage({ seriesId, episodeId, cursor, count, post }) {
  await waitForGap();
  const stampMs = Date.now();
  const stamp = Math.floor(stampMs / 1000);
  const nonce = randomBytes(sign.NONCE_BYTES);
  const { deviceId, installId } = appIdentity();
  const rawQuery = sign.buildQuery({ stampMs, deviceId, installId });
  const body = {
    aid: 8662,
    comment_source: 4,
    server_channel: 18,
    group_id: episodeId,
    group_type: 30,
    comment_type: 4,
    sort: 1,
    need_count: true,
    count,
    cursor,
    compliance_status: 0,
    business_param: { book_id: seriesId, req_type: 0 },
  };
  const headers = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
    'X-XS-From-Web': '0',
    'Sdk-Version': '2',
    'Content-Type': 'application/json; charset=utf-8',
    'Comment-Source': '4',
    'Server-Channel': '18',
    ...sign.signCommentHeaders({ rawQuery, stamp, nonce }),
  };
  const response = await post(
    `${APP_BASE}/novel/commentapi/comment/list/${encodeURIComponent(episodeId)}/v1/?${rawQuery}`,
    JSON.stringify(body),
    {
      headers,
      timeout: REQUEST_TIMEOUT,
      maxRedirects: 0,
      responseType: 'text',
      maxContentLength: MAX_RESPONSE_BYTES,
      validateStatus: () => true,
    },
  );
  if (!response || response.status < 200 || response.status >= 300) {
    throw new Error(`comment API HTTP ${response?.status ?? 'unknown'}`);
  }
  const raw = typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? null);
  if (Buffer.byteLength(raw, 'utf8') > MAX_RESPONSE_BYTES) throw new Error('comment response too large');
  const payload = JSON.parse(raw);
  if (!payload || payload.code !== 0) throw new Error(`comment API code ${payload?.code ?? 'unknown'}`);
  return payload;
}

function parseAppPage(payload, seriesId, episodeId, previousOffset) {
  const data = payload?.data;
  if (!data || typeof data !== 'object') throw new Error('comment response missing data');
  const info = data.common_list_info;
  const rows = Array.isArray(data.data_list) ? data.data_list : [];
  const seen = new Set();
  const items = [];
  for (const row of rows) {
    const comment = row?.comment;
    const common = comment?.common;
    if (!comment || !common) continue;
    const groupId = String(common.group_id || '');
    if (groupId !== episodeId && groupId !== seriesId) throw new Error('comment group mismatch');
    const bookId = String(comment.expand?.book_id || '');
    if (bookId && bookId !== '0' && bookId !== seriesId) throw new Error('comment series mismatch');
    if (common.status != null && Number(common.status) !== 1) continue;
    const id = typeof comment.comment_id === 'string' ? comment.comment_id : '';
    const content = typeof common.content?.text === 'string' ? common.content.text.trim() : '';
    if (!id || id.length > 120 || !content || seen.has(id)) continue;
    seen.add(id);
    const base = common.user_info?.base_info || {};
    const createdAt = Number(common.create_timestamp);
    items.push({
      id,
      content: content.slice(0, 20000),
      author: typeof base.user_name === 'string' && base.user_name.trim()
        ? base.user_name.trim().slice(0, 200)
        : '漫潮用户',
      avatar: normalizeAvatar(base.user_avatar || base.expand_user_avatar),
      likes: Math.max(0, Number(comment.stat?.digg_count) || 0),
      created_at: Number.isFinite(createdAt) && createdAt > 0 ? createdAt * 1000 : null,
    });
  }
  const total = Number(info?.total);
  let hasMore = info?.has_more === true;
  let nextCursor = null;
  if (hasMore && typeof info?.cursor === 'string' && info.cursor) {
    const next = parseCursor(info.cursor);
    if (next && next.offset > previousOffset) nextCursor = next.value;
    else hasMore = false;
  } else {
    hasMore = false;
  }
  return {
    items,
    total: Number.isFinite(total) && total >= 0 ? total : null,
    has_more: hasMore,
    next_cursor: nextCursor,
  };
}

async function fetchAppPage({ seriesId, episodeId, cursor, limit, post }) {
  const key = `${seriesId}:${episodeId}:${cursor}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  if (pending.has(key)) return pending.get(key);
  const request = (async () => {
    // Always request the max page size so comment-count and comment-list
    // requests share one cached first page and one upstream call.
    const payload = await requestAppPage({ seriesId, episodeId, cursor, count: MAX_LIMIT, post });
    return parseAppPage(payload, seriesId, episodeId, parseCursor(cursor).offset);
  })();
  pending.set(key, request);
  try {
    const page = await request;
    cacheSet(key, page);
    return page;
  } finally {
    pending.delete(key);
  }
}

async function fetchPublicComments(seriesId, episodeId, limit) {
  const details = await fetchPublicDetails(seriesId, episodeId, { reviewsLimit: MAX_LIMIT });
  if (!details.success) return details;
  const seen = new Set();
  const items = [];
  for (const review of details.episode_reviews?.items || []) {
    // The public preview has no comment IDs; hash stable fields, excluding changing like counts.
    const id = createHash('sha256').update(JSON.stringify([seriesId, episodeId, review.author, review.created_at, review.content])).digest('hex');
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      content: review.content,
      author: review.author || '漫潮用户',
      avatar: review.avatar || '',
      likes: review.likes ?? null,
      created_at: review.created_at ?? null,
    });
    if (items.length >= limit) break;
  }
  return {
    success: true,
    series_id: seriesId,
    episode_id: episodeId,
    items,
    next_cursor: null,
    has_more: false,
    total: details.episode_reviews?.total ?? null,
    source_limited: true,
    notice: FALLBACK_NOTICE,
  };
}

function officialResult(seriesId, episodeId, page, limit) {
  return {
    success: true,
    series_id: seriesId,
    episode_id: episodeId,
    items: page.items.slice(0, limit),
    total: page.total,
    next_cursor: page.has_more ? page.next_cursor : null,
    has_more: page.has_more,
    source_limited: false,
    notice: '',
  };
}

async function fetchPageWithFallback({ seriesId, episodeId, cursor, limit, post, delay }) {
  let timer;
  let fallbackPromise = null;
  const fallback = () => {
    if (!fallbackPromise) {
      fallbackPromise = fetchPublicComments(seriesId, episodeId, limit)
        .catch(() => ({ success: false, error: '评论加载失败' }));
    }
    return fallbackPromise;
  };
  try {
    const official = fetchAppPage({ seriesId, episodeId, cursor, limit, post })
      .then((page) => officialResult(seriesId, episodeId, page, limit))
      .catch(() => fallback());
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        fallback().then(resolve);
      }, delay);
    });
    return await Promise.race([official, timeout]);
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchEpisodeComments(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return { success: false, error: '评论请求无效' };
  const {
    seriesId, episodeId, cursor = null, limit = 30, post = axios.post,
    allowFallbackDelay = false, fallbackDelayMs = FALLBACK_DELAY_MS,
  } = options;
  if (!validId(seriesId) || !validId(episodeId) ||
      !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return { success: false, error: '评论请求编号或条数无效' };
  }
  const parsedCursor = parseCursor(cursor);
  if (!parsedCursor) return { success: false, error: '评论游标无效' };
  if (allowFallbackDelay && !parsedCursor.value) {
    const delay = Number.isFinite(Number(fallbackDelayMs))
      ? Math.max(0, Number(fallbackDelayMs))
      : FALLBACK_DELAY_MS;
    return fetchPageWithFallback({ seriesId, episodeId, cursor: '', limit, post, delay });
  }
  try {
    const page = await fetchAppPage({ seriesId, episodeId, cursor: parsedCursor.value, limit, post });
    return officialResult(seriesId, episodeId, page, limit);
  } catch {
    return fetchPublicComments(seriesId, episodeId, limit);
  }
}

module.exports = { fetchEpisodeComments, clearEpisodeCommentsCache };
