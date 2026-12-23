import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

const CATEGORIES = [
  { id: 'real-drama', label: '推荐' },
  { id: 'hot-drama', label: '热播' },
  { id: 'comic-drama', label: '漫剧' },
  { id: 'ai-drama', label: 'AI剧' },
];

function detectDirectPlayback() {
  try {
    const video = document.createElement('video');
    const hvc1 = video.canPlayType('video/mp4; codecs="hvc1"');
    const hev1 = video.canPlayType('video/mp4; codecs="hev1"');
    if (hvc1 === 'probably' || hev1 === 'probably') return true;
    const ua = navigator.userAgent || '';
    const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Android/i.test(ua);
    return isSafari && (hvc1 === 'maybe' || hev1 === 'maybe');
  } catch {
    return false;
  }
}

let PLAY_MODE = detectDirectPlayback() ? 'direct' : 'transcode';
const AUTO_RETRY_PLAY_DELAYS = [1200, 2500, 4500, 7000, 10000, 14000];
const BUFFER_RELEASE_DELAY_MS = 450;
const LOCKED_PLAY_ERROR_RE = /官方暂未开放|需在官方 App 观看|不在剧集目录中|无法获取剧集/;
// 首屏不自动播放；只有用户开始播放过一次后，才允许自动续播走静音起播兜底。
let hasStartedPlayback = false;

function createVideoElement(className) {
  if (typeof document === 'undefined') return null;
  const video = document.createElement('video');
  video.className = className;
  video.setAttribute('playsinline', 'true');
  video.setAttribute('webkit-playsinline', 'true');
  video.setAttribute('x5-playsinline', 'true');
  video.setAttribute('x5-video-player-type', 'h5');
  video.setAttribute('x5-video-player-fullscreen', 'false');
  video.setAttribute('x5-video-orientation', 'portrait');
  video.setAttribute('referrerpolicy', 'no-referrer');
  video.setAttribute('controlslist', 'nodownload noplaybackrate noremoteplayback nofullscreen');
  video.playsInline = true;
  video.webkitPlaysInline = true;
  video.controls = false;
  video.disablePictureInPicture = true;
  video.disableRemotePlayback = true;
  return video;
}

// 双缓冲：主播放器负责出声播放，备用元素静音预加载下一集；切集时两者互换并直接起播，避免黑屏与首帧占位。
const PRIMARY_VIDEO = createVideoElement('reel-video');
const STANDBY_VIDEO = createVideoElement('reel-video');
let ACTIVE_VIDEO = PRIMARY_VIDEO;
let BUFFER_VIDEO = STANDBY_VIDEO;

function getActiveVideo() {
  return ACTIVE_VIDEO;
}

function getBufferVideo() {
  return BUFFER_VIDEO;
}

function swapVideoElements() {
  const previous = ACTIVE_VIDEO;
  ACTIVE_VIDEO = BUFFER_VIDEO;
  BUFFER_VIDEO = previous;
  if (previous) {
    try { previous.pause(); } catch {}
    previous.muted = true;
    previous.defaultMuted = true;
    previous.setAttribute('muted', '');
  }
  if (ACTIVE_VIDEO) {
    ACTIVE_VIDEO.className = 'reel-video';
    ACTIVE_VIDEO.removeAttribute('aria-hidden');
    ACTIVE_VIDEO.muted = false;
    ACTIVE_VIDEO.defaultMuted = false;
    ACTIVE_VIDEO.removeAttribute('muted');
  }
  return ACTIVE_VIDEO;
}

function adoptPreloadedVideo(reelKey, src) {
  const standby = BUFFER_VIDEO;
  if (!standby || !src) return null;
  if (standby.dataset.preloadKey !== reelKey || standby.dataset.preloadSrc !== src) return null;
  if (standby.error) return null;
  return swapVideoElements();
}

function playSourceUrl(play) {
  if (!play) return '';
  if (play.directUrl) return play.directUrl;
  if (play.streamUrl) return play.streamUrl;
  return play.status === 'ready' ? (play.url || '') : '';
}

const CLIENT_ID = (() => {
  try {
    const saved = localStorage.getItem('hg-client-id');
    if (/^[A-Za-z0-9_-]{8,64}$/.test(saved || '')) return saved;
    const created = (typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    localStorage.setItem('hg-client-id', created);
    return created;
  } catch {
    return `anon-${Math.random().toString(36).slice(2)}`;
  }
})();

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      'X-Client-Id': CLIENT_ID,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    throw new Error('服务返回了无法解析的数据');
  }
  if (!response.ok && !(response.status === 202 && data?.success)) {
    const error = new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data?.code || '';
    throw error;
  }
  return data;
}

const Icon = ({ children, size = 26, fill = 'currentColor', className = '', viewBox = '0 0 24 24' }) => (
  <svg className={className} width={size} height={size} viewBox={viewBox} fill={fill} aria-hidden="true">
    {children}
  </svg>
);

const HeartIcon = ({ filled }) => (
  <Icon fill={filled ? '#fe2c55' : 'currentColor'}>
    <path d="M12 21s-7.2-4.35-9.33-9.02C1.1 8.4 3.03 4.8 6.5 4.8c2 0 3.36 1.05 4.5 2.55C12.14 5.85 13.5 4.8 15.5 4.8c3.47 0 5.4 3.6 3.83 7.18C19.2 16.65 12 21 12 21z" />
  </Icon>
);

const CommentIcon = () => (
  <Icon>
    <path d="M12 3C6.9 3 3 6.36 3 10.5c0 2.27 1.2 4.3 3.1 5.66L5.4 20.4a.6.6 0 0 0 .9.66l4.2-2.3c.48.05.98.08 1.5.08 5.1 0 9-3.36 9-7.5S17.1 3 12 3z" />
  </Icon>
);

const ShareIcon = () => (
  <Icon>
    <path d="M14 3.5 21 9l-7 5.5v-3.2C9.7 11.3 6.4 12.7 4 16c.4-4.6 3.4-7.6 10-8.1V3.5z" />
  </Icon>
);

const SeriesIcon = () => (
  <Icon>
    <path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" />
  </Icon>
);

const SearchIcon = ({ size = 22 }) => (
  <Icon size={size}>
    <path d="M10.5 3a7.5 7.5 0 0 1 5.98 12.02l4.25 4.25-1.42 1.42-4.25-4.25A7.5 7.5 0 1 1 10.5 3zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z" />
  </Icon>
);

const PlayIcon = ({ size = 78 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="rgba(255,255,255,0.92)" aria-hidden="true">
    <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.8-6.86a1 1 0 0 0 0-1.7L9.52 4.3A1 1 0 0 0 8 5.14z" />
  </svg>
);

const SpeakerIcon = ({ size = 22 }) => (
  <Icon size={size} fill="currentColor">
    <path d="M4 9v6h3.6L13 19V5L7.6 9H4zm11.5-1.6a6 6 0 0 1 0 9.2v-1.9a4 4 0 0 0 0-5.4V7.4z" />
  </Icon>
);

const FullscreenIcon = () => (
  <Icon>
    <path d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm16 0v6h-6v-2h4v-4h2z" />
  </Icon>
);

const ExitFullscreenIcon = () => (
  <Icon>
    <path d="M10 4v6H4V8h4V4h2zm4 0h2v4h4v2h-6V4zM4 14h6v6H8v-4H4v-2zm10 0h6v2h-4v4h-2v-6z" />
  </Icon>
);

const CloseIcon = () => (
  <Icon size={24}>
    <path d="M6.4 4.99 12 10.58l5.59-5.59 1.42 1.42L13.41 12l5.6 5.59-1.42 1.42L12 13.41l-5.59 5.6-1.42-1.42L10.58 12 4.99 6.41z" />
  </Icon>
);

const BackIcon = () => (
  <Icon size={24}>
    <path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z" />
  </Icon>
);

const HistoryIcon = () => (
  <Icon size={22}>
    <path d="M13 3a9 9 0 1 0 8.94 10.06l-1.98-.2A7 7 0 1 1 13 5v3l4.5-3.5L13 1v2zm-1 4h2v5.2l3.5 2.1-1 1.7-4.5-2.7V7z" />
  </Icon>
);

const UserIcon = ({ size = 22 }) => (
  <Icon size={size}>
    <path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.42 0-8 2.24-8 5v1h16v-1c0-2.76-3.58-5-8-5z" />
  </Icon>
);

function formatRelativeTime(timestamp) {
  const diff = Date.now() - Number(timestamp || 0);
  if (!Number.isFinite(diff) || diff < 0) return '';
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return new Date(Number(timestamp)).toLocaleDateString();
}

function formatNumber(value) {
  const number = Number(value) || 0;
  if (number >= 100000000) return `${(number / 100000000).toFixed(1)}亿`;
  if (number >= 10000) return `${(number / 10000).toFixed(1)}万`;
  return String(number);
}

const COMMENT_EMOJIS = {
  '赞': '👍',
  '棒': '👍',
  '好': '👍',
  '强': '💪',
  '加油': '💪',
  '弱': '👎',
  '踩': '👎',
  '鼓掌': '👏',
  '送花': '💐',
  '玫瑰': '🌹',
  '鲜花': '🌸',
  '送心': '💗',
  '爱心': '❤️',
  '心': '❤️',
  '心碎': '💔',
  '比心': '🫰',
  '爱慕': '😍',
  '色': '😍',
  '花痴': '😍',
  '喜欢': '😊',
  '可爱': '😊',
  '微笑': '🙂',
  '笑': '😊',
  '大笑': '😄',
  '笑哭': '😂',
  '偷笑': '🤭',
  '捂脸': '🤦',
  '奸笑': '😏',
  '得意': '😏',
  '爽': '😆',
  '尬笑': '😅',
  '舔屏': '🤤',
  '口水': '🤤',
  '没看够': '🥺',
  '委屈': '🥺',
  '可怜': '🥺',
  '哭': '😭',
  '流泪': '😢',
  '怒': '😠',
  '生气': '😠',
  '发怒': '😡',
  '撇嘴': '😒',
  '傲慢': '😤',
  '白眼': '🙄',
  '无语': '😑',
  '惊讶': '😲',
  '害怕': '😱',
  '恐惧': '😨',
  '困': '😴',
  '睡': '😴',
  '思考': '🤔',
  '疑问': '❓',
  '问号': '❓',
  '害羞': '😳',
  '呆': '😳',
  '懵': '😵',
  '酷': '😎',
  '打脸': '🤦',
  '鞠躬': '🙇',
  '谢谢': '🙏',
  '抱拳': '🙏',
  '祈祷': '🙏',
  '握手': '🤝',
  '再见': '👋',
  '挥手': '👋',
  '亲亲': '😘',
  '送吻': '😘',
  '吃瓜': '🍉',
  '奶茶': '🧋',
  '咖啡': '☕',
  '啤酒': '🍺',
  '干杯': '🍻',
  '蛋糕': '🎂',
  '鸡腿': '🍗',
  '红包': '🧧',
  '礼物': '🎁',
  '星星': '⭐',
  '月亮': '🌙',
  '太阳': '☀️',
  '火': '🔥',
  '炸弹': '💣',
  '钱': '💰',
  '狗头': '🐶',
  '喵': '🐱',
  '牛': '🐮',
  '猪': '🐷',
  '兔': '🐰',
  '熊猫': '🐼',
  '666': '🤙',
  'OK': '👌',
  'ok': '👌',
  '胜利': '✌️',
  '耶': '✌️',
};

function renderCommentText(text) {
  return String(text || '').split(/(\[[^\[\]]{1,10}\])/g).map((part, index) => {
    const match = /^\[([^\[\]]{1,10})\]$/.exec(part);
    const emoji = match && Object.prototype.hasOwnProperty.call(COMMENT_EMOJIS, match[1]) ? COMMENT_EMOJIS[match[1]] : '';
    if (!emoji) return part;
    return (
      <span key={index} className="comment-emoji" role="img" aria-label={match[1]} title={match[1]}>
        {emoji}
      </span>
    );
  });
}

function readStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用时忽略，播放不受影响
  }
}

function mergeHistoryLists(current, incoming) {
  const map = new Map();
  for (const item of [...(Array.isArray(current) ? current : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    if (!item?.sid) continue;
    const existing = map.get(item.sid);
    if (!existing || Number(item.updatedAt || 0) >= Number(existing.updatedAt || 0)) map.set(item.sid, item);
  }
  return [...map.values()].sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0)).slice(0, 60);
}

function mergeProgressMaps(current, incoming) {
  const map = new Map();
  for (const source of [current, incoming]) {
    if (!source || typeof source !== 'object') continue;
    for (const [key, value] of Object.entries(source)) {
      if (!value || typeof value !== 'object') continue;
      const existing = map.get(key);
      if (!existing || Number(value.updatedAt || 0) >= Number(existing.updatedAt || 0)) map.set(key, value);
    }
  }
  return Object.fromEntries([...map.entries()].sort((left, right) => Number(right[1].updatedAt || 0) - Number(left[1].updatedAt || 0)).slice(0, 500));
}

const PLAY_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function formatRate(rate) {
  const value = Number(rate) || 1;
  return `${Number.isInteger(value) ? value.toFixed(1) : String(value)}x`;
}

function normalizeMetricText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, '');
}

function metricTitleRelevance(item, keyword) {
  const title = normalizeMetricText(item?.title);
  const query = normalizeMetricText(keyword);
  if (!title || !query) return 9;
  if (title === query) return 0;
  if (title.startsWith(query)) return 1;
  if (title.includes(query)) return 2;
  return 9;
}

function formatSearchRating(value) {
  if (value == null || value === '') return '';
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || num > 10) return '';
  return `${Math.round(num * 10) / 10}分`;
}

function formatSearchHeat(item) {
  const raw = typeof item?.heat === 'string' ? item.heat.trim() : '';
  if (raw) return /热度/.test(raw) ? raw : `${raw}热度`;
  const likes = Number(item?.like_count);
  const favorites = Number(item?.favorite_count);
  let count = 0;
  if (Number.isFinite(likes) && likes > 0) count += likes;
  if (Number.isFinite(favorites) && favorites > 0) count += favorites * 2;
  if (!count) return '';
  if (count >= 1e8) return `${(count / 1e8).toFixed(1).replace(/\.0$/, '')}亿热度`;
  if (count >= 1e4) return `${(count / 1e4).toFixed(1).replace(/\.0$/, '')}万热度`;
  return `${Math.round(count)}热度`;
}

function makeSeedReel(item) {
  return {
    key: `${item.sid}:1`,
    sid: String(item.sid),
    epIndex: 1,
    vid: null,
    title: item.title,
    cover: item.cover || '',
    description: item.description || '',
    tags: Array.isArray(item.tags) ? item.tags : [],
    total: Number(item.episodes) || 0,
    play: null,
  };
}

function parseStandaloneHash() {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash || '';
  const hashParams = new URLSearchParams(hash.startsWith('#fs=') ? hash.slice(4) : '');
  const searchParams = new URLSearchParams(window.location.search || '');
  const fromSearch = !hashParams.get('sid') && Boolean(searchParams.get('sid'));
  const params = fromSearch ? searchParams : hashParams;
  const sid = params.get('sid') || '';
  if (!/^\d{1,30}$/.test(sid)) return null;
  const epIndex = Math.max(1, Math.min(9999, Number(params.get('ep')) || 1));
  return {
    sid,
    epIndex,
    title: params.get('title') || '',
    cover: params.get('cover') || '',
    description: params.get('desc') || '',
    share: params.get('share') === '1' || fromSearch,
  };
}

function isShareLikeInput(text) {
  const value = String(text || '').trim();
  if (/^\d{6,30}$/.test(value)) return true;
  return /https?:\/\/(?:[a-z0-9-]+\.)*(?:novelquickapp\.com|hongguoduanju\.com|fqnovel\.com|snssdk\.com)\//i.test(value);
}

function coverUrl(url) {
  if (!url || !/^https:\/\//i.test(url)) return url || '';
  return `/api/image?url=${encodeURIComponent(url)}`;
}

function mapRemoteComments(comments) {
  return (comments || []).map((item) => ({
    id: `r:${item.id}`,
    text: item.content || '',
    author: item.author || '漫潮用户',
    avatar: item.avatar ? coverUrl(item.avatar.replace(/^http:/i, 'https:')) : '',
    likes: item.likes ?? null,
    time: item.created_at
      ? new Date(item.created_at).toLocaleString('zh-CN', { hour12: false }).slice(0, 16)
      : '',
  })).filter((item) => item.text);
}

function mergeSeasons(local, remote) {
  const map = new Map();
  for (const item of [...(local || []), ...(remote || [])]) {
    const sid = String(item?.sid || '');
    if (!sid) continue;
    const existing = map.get(sid);
    if (!existing) {
      map.set(sid, item);
    } else {
      map.set(sid, {
        ...existing,
        ...item,
        title: item.title || existing.title,
        season: item.season || existing.season,
        total: item.total || existing.total,
        cover: item.cover || existing.cover,
      });
    }
  }
  return [...map.values()].sort((left, right) => (left.season || 1) - (right.season || 1));
}

function groupByFamily(items, { collectionsFirst = false } = {}) {
  const map = new Map();
  const groups = [];
  for (const item of items || []) {
    const family = item.family || `sid:${item.sid}`;
    const existing = map.get(family);
    if (existing) {
      if (!existing.seasons.some((season) => String(season.sid) === String(item.sid))) {
        existing.seasons.push(item);
      }
      continue;
    }
    const group = { ...item, seasons: [item] };
    map.set(family, group);
    groups.push(group);
  }
  for (const group of groups) {
    group.seasons.sort((left, right) => (left.season || 1) - (right.season || 1));
    if (group.seasons.length > 1) {
      const first = group.seasons[0];
      group.sid = first.sid;
      group.title = first.title;
      group.cover = first.cover;
      group.description = first.description;
      group.episodes = first.episodes;
    }
  }
  if (collectionsFirst) {
    const rank = (group) => (group.seasons.length > 1 ? 0 : group.seasonExplicit ? 1 : 2);
    return groups
      .map((group, index) => ({ group, index }))
      .sort((left, right) => rank(left.group) - rank(right.group) || left.index - right.index)
      .map((entry) => entry.group);
  }
  return groups;
}

function makeSeriesReel(sid, series, epIndex, previous = {}) {
  const episode = series?.episodes?.[epIndex - 1];
  const commentCount = Number(episode?.commentCount);
  const likeCount = Number(episode?.likeCount ?? series?.likeCount);
  return {
    key: `${sid}:${epIndex}`,
    sid: String(sid),
    epIndex,
    vid: episode ? String(episode.vid) : null,
    title: series?.title || previous.title || '漫潮短剧',
    cover: series?.cover || previous.cover || '',
    description: series?.description || previous.description || '',
    tags: previous.tags || [],
    total: series?.total || previous.total || 0,
    commentCount: episode?.commentCount != null && Number.isFinite(commentCount) ? commentCount : (previous.commentCount ?? null),
    likeCount: (episode?.likeCount ?? series?.likeCount) != null && Number.isFinite(likeCount) ? likeCount : (previous.likeCount ?? null),
    play: null,
  };
}

const Reel = memo(function Reel({
  reel,
  active,
  suspended,
  preload,
  liked,
  fullscreen,
  onToggleFullscreen,
  onToggleLike,
  onOpenSeries,
  onOpenComments,
  onShare,
  onEnded,
  onNextEpisode,
  onRetry,
  registerRef,
  registerHost,
  registerVideo,
  nativeFullscreen,
  getResumeTime,
  onProgress,
  onPrefetch,
  playRate,
  onPlayRateChange,
  seasons,
  onSelectSeason,
}) {
  const videoRef = useRef(null);
  const mediaHostRef = useRef(null);
  const videoHandlersRef = useRef({});
  const progressRef = useRef(null);
  const srcRef = useRef('');
  const [paused, setPaused] = useState(true);
  const [boostSpeed, setBoostSpeed] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [landscape, setLandscape] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const resumedRef = useRef(false);
  const prefetchRef = useRef(false);
  const lastSavedRef = useRef(0);
  const stallRef = useRef({ lastTime: 0, lastAt: 0, attempts: 0 });
  const errorRef = useRef(0);
  const pressTimerRef = useRef(null);
  const pressActiveRef = useRef(false);
  const suppressTapRef = useRef(false);
  const baseRateRef = useRef(1);
  const pressCleanupRef = useRef(null);
  const autoplayRef = useRef(false);
  const autoplayTimersRef = useRef([]);
  const [needsTap, setNeedsTap] = useState(false);
  const [needsSound, setNeedsSound] = useState(false);
  const mutedByAutoplayRef = useRef(false);
  const soundTapRef = useRef(false);

  const [failedDirect, setFailedDirect] = useState('');
  const [failedStream, setFailedStream] = useState('');
  const directUrl = reel.play?.directUrl || '';
  const directSrc = directUrl && failedDirect !== directUrl ? directUrl : '';
  const streamUrl = reel.play?.streamUrl || '';
  const streamSrc = streamUrl && failedStream !== streamUrl ? streamUrl : '';
  const localSrc = reel.play?.status === 'ready' ? reel.play.url : null;
  const src = directSrc || streamSrc || localSrc;
  srcRef.current = src;
  const loading = !src && reel.play?.status !== 'error';
  const error = !src && reel.play?.status === 'error' ? reel.play.error : null;

  useEffect(() => {
    setFailedDirect('');
    setFailedStream('');
  }, [reel.key, directUrl, streamUrl]);

  useLayoutEffect(() => {
    const host = mediaHostRef.current;
    if (!host) return undefined;
    registerHost?.(reel.key, host);
    return () => registerHost?.(reel.key, null);
  }, [reel.key, registerHost]);

  useLayoutEffect(() => {
    if (!active) return undefined;
    const host = mediaHostRef.current;
    const video = adoptPreloadedVideo(reel.key, srcRef.current) || getActiveVideo();
    if (!host || !video) return undefined;
    videoRef.current = video;
    registerVideo(reel.key, video);
    if (video.parentNode !== host) host.appendChild(video);
    const listeners = [
      ['contextmenu', (event) => videoHandlersRef.current.contextmenu?.(event)],
      ['play', (event) => videoHandlersRef.current.play?.(event)],
      ['playing', (event) => videoHandlersRef.current.playing?.(event)],
      ['volumechange', (event) => videoHandlersRef.current.volumechange?.(event)],
      ['pause', (event) => videoHandlersRef.current.pause?.(event)],
      ['timeupdate', (event) => videoHandlersRef.current.timeupdate?.(event)],
      ['loadedmetadata', (event) => videoHandlersRef.current.loadedmetadata?.(event)],
      ['ended', (event) => videoHandlersRef.current.ended?.(event)],
      ['ratechange', (event) => videoHandlersRef.current.ratechange?.(event)],
      ['error', (event) => videoHandlersRef.current.error?.(event)],
    ];
    for (const [name, listener] of listeners) video.addEventListener(name, listener);
    return () => {
      for (const [name, listener] of listeners) video.removeEventListener(name, listener);
      registerVideo(reel.key, null);
      if (videoRef.current === video) videoRef.current = null;
    };
  }, [active, reel.key, registerVideo]);

  useLayoutEffect(() => {
    if (!active) return;
    const video = getActiveVideo();
    if (!video) return;
    video.className = `reel-video${landscape ? ' landscape' : ''}`;
    video.preload = preload || 'auto';
    if (reel.cover && !hasStartedPlayback) video.poster = coverUrl(reel.cover);
    else video.removeAttribute('poster');
    if (!src) {
      if (video.hasAttribute('src')) {
        video.dataset.preloadKey = '';
        video.dataset.preloadSrc = '';
        video.dataset.preloadReady = '';
        video.removeAttribute('src');
        video.load();
      }
      return;
    }
    if (video.getAttribute('src') !== src) {
      video.dataset.preloadKey = reel.key;
      video.dataset.preloadSrc = src;
      video.dataset.preloadReady = '';
      video.src = src;
    } else {
      video.dataset.preloadKey = reel.key;
      video.dataset.preloadSrc = src;
      if (video.readyState >= 2) video.dataset.preloadReady = '1';
    }
  }, [active, src, reel.key, reel.cover, preload, landscape]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    video.disablePictureInPicture = true;
    const leaveFullscreen = () => {
      if (nativeFullscreen?.current) {
        nativeFullscreen.current = false;
        return;
      }
      if (video.webkitDisplayingFullscreen && typeof video.webkitExitFullscreen === 'function') {
        video.webkitExitFullscreen();
      }
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => {});
      }
    };
    const leavePip = () => {
      if (document.pictureInPictureElement && typeof document.exitPictureInPicture === 'function') {
        document.exitPictureInPicture().catch(() => {});
      }
    };
    video.addEventListener('webkitbeginfullscreen', leaveFullscreen);
    video.addEventListener('enterpictureinpicture', leavePip);
    return () => {
      video.removeEventListener('webkitbeginfullscreen', leaveFullscreen);
      video.removeEventListener('enterpictureinpicture', leavePip);
    };
  }, [src]);

  useEffect(() => {
    resumedRef.current = false;
    prefetchRef.current = false;
    lastSavedRef.current = 0;
    stallRef.current = { lastTime: 0, lastAt: 0, attempts: 0, lastBuffered: 0 };
    errorRef.current = 0;
    pressActiveRef.current = false;
    suppressTapRef.current = false;
    mutedByAutoplayRef.current = false;
    setNeedsSound(false);
    setBoostSpeed(false);
  }, [src]);

  useEffect(() => {
    if (!active || !src) return;
    const video = videoRef.current;
    if (!video || video.readyState < 1) return;
    if (video.videoWidth && video.videoHeight) setLandscape(video.videoWidth > video.videoHeight);
    if (resumedRef.current) return;
    resumedRef.current = true;
    const resume = Number(getResumeTime?.(reel)) || 0;
    const total = video.duration || 0;
    if (resume > 2 && (!total || resume < total - 8)) {
      try { video.currentTime = resume; } catch {}
    }
  }, [active, src, getResumeTime, reel]);

  useEffect(() => {
    if (!active) setSpeedOpen(false);
  }, [active]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) video.playbackRate = playRate || 1;
  }, [playRate, src]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) {
      setFrameReady(false);
      return undefined;
    }
    const markReady = () => {
      if (video.dataset.preloadKey === reel.key && video.dataset.preloadSrc === src) {
        video.dataset.preloadReady = '1';
      }
      if (video.videoWidth && video.videoHeight) setLandscape(video.videoWidth > video.videoHeight);
      setFrameReady(true);
    };
    if (video.readyState >= 2) {
      markReady();
      return undefined;
    }
    setFrameReady(false);
    let frameId;
    if (typeof video.requestVideoFrameCallback === 'function') {
      frameId = video.requestVideoFrameCallback(markReady);
    }
    video.addEventListener('loadeddata', markReady, { once: true });
    return () => {
      if (frameId !== undefined && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(frameId);
      }
      video.removeEventListener('loadeddata', markReady);
    };
  }, [src, reel.key]);

  function clearAutoplayTimers() {
    for (const id of autoplayTimersRef.current) window.clearTimeout(id);
    autoplayTimersRef.current = [];
  }

  function syncSoundState(node) {
    if (!node) return;
    if (!node.muted) {
      mutedByAutoplayRef.current = false;
      setNeedsSound(false);
      return;
    }
    if (!node.paused) {
      mutedByAutoplayRef.current = true;
      setNeedsSound(true);
    }
  }

  function unlockSound() {
    const video = videoRef.current;
    mutedByAutoplayRef.current = false;
    setNeedsSound(false);
    soundTapRef.current = true;
    window.setTimeout(() => { soundTapRef.current = false; }, 500);
    if (!video) return;
    try { video.muted = false; } catch {
      // 浏览器拒绝恢复声音时保持静音播放
    }
    if (video.paused && active && !suspended) attemptPlay();
  }

  function attemptPlay() {
    const video = videoRef.current;
    if (!video || !active || suspended || !src) return;
    if (!video.paused) {
      setNeedsTap(false);
      syncSoundState(video);
      return;
    }
    const begin = () => {
      try {
        return Promise.resolve(video.play());
      } catch (error) {
        return Promise.reject(error);
      }
    };
    begin().then(() => {
      setNeedsTap(false);
      syncSoundState(videoRef.current);
    }).catch(() => {
      const node = videoRef.current;
      if (!node || !autoplayRef.current || node.ended || !node.paused) return;
      if (!hasStartedPlayback) {
        setNeedsTap(true);
        return;
      }
      // 续集自动播放被浏览器拦截时先静音起播，保证不中断；下一次触摸即可恢复声音。
      try {
        node.muted = true;
        mutedByAutoplayRef.current = true;
      } catch {
        // 忽略，仍按自动播放失败处理
      }
      Promise.resolve(node.play()).then(() => {
        setNeedsTap(false);
        syncSoundState(videoRef.current);
      }).catch(() => {
        if (autoplayRef.current && node.paused) setNeedsTap(true);
      });
    });
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || !src) return undefined;
    if (suspended) {
      autoplayRef.current = false;
      video.pause();
      return undefined;
    }
    if (!mutedByAutoplayRef.current && video.muted) video.muted = false;
    autoplayRef.current = true;
    setNeedsTap(false);
    syncSoundState(video);
    clearAutoplayTimers();
    attemptPlay();
    const retry = (delay) => {
      autoplayTimersRef.current.push(window.setTimeout(() => {
        const node = videoRef.current;
        if (!node || !autoplayRef.current || !node.paused) return;
        attemptPlay();
      }, delay));
    };
    retry(400);
    retry(1200);
    const onReady = () => {
      const node = videoRef.current;
      if (!node || !autoplayRef.current || !node.paused) return;
      attemptPlay();
    };
    video.addEventListener('canplay', onReady);
    video.addEventListener('loadeddata', onReady);
    return () => {
      clearAutoplayTimers();
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('loadeddata', onReady);
    };
  }, [active, src, suspended]);

  useEffect(() => {
    if (!needsTap || !active || !src) return undefined;
    const wake = () => {
      autoplayRef.current = true;
      attemptPlay();
    };
    window.addEventListener('pointerdown', wake, true);
    window.addEventListener('touchend', wake, true);
    window.addEventListener('keydown', wake, true);
    return () => {
      window.removeEventListener('pointerdown', wake, true);
      window.removeEventListener('touchend', wake, true);
      window.removeEventListener('keydown', wake, true);
    };
  }, [needsTap, active, src]);

  useEffect(() => {
    if (!needsSound || !active) return undefined;
    const wake = () => {
      if (!document.hidden) unlockSound();
    };
    window.addEventListener('pointerdown', wake, true);
    window.addEventListener('touchend', wake, true);
    window.addEventListener('keydown', wake, true);
    return () => {
      window.removeEventListener('pointerdown', wake, true);
      window.removeEventListener('touchend', wake, true);
      window.removeEventListener('keydown', wake, true);
    };
  }, [needsSound, active]);

  useEffect(() => {
    if (!active) {
      autoplayRef.current = false;
      setNeedsTap(false);
      const video = videoRef.current;
      if (video) video.pause();
    }
  }, [active]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || suspended || !src) return undefined;
    const state = stallRef.current;
    state.lastTime = video.currentTime || 0;
    state.lastAt = Date.now();
    const timer = setInterval(() => {
      const node = videoRef.current;
      if (!node || node.ended) return;
      if (node.paused) {
        state.lastTime = node.currentTime || 0;
        state.lastAt = Date.now();
        state.stuckSince = 0;
        state.attempts = 0;
        return;
      }
      if (document.visibilityState !== 'visible') {
        state.lastAt = Date.now();
        return;
      }
      if (node.currentTime !== state.lastTime) {
        state.lastTime = node.currentTime;
        state.lastAt = Date.now();
        state.stuckSince = 0;
        state.attempts = 0;
        state.lastBuffered = 0;
        return;
      }
      let bufferedAhead = 0;
      try {
        const ranges = node.buffered;
        const time = node.currentTime;
        for (let i = 0; i < ranges.length; i += 1) {
          if (time >= ranges.start(i) - 0.5 && time <= ranges.end(i) + 0.5) {
            bufferedAhead = ranges.end(i) - time;
            break;
          }
        }
      } catch {
        // 部分浏览器取 buffered 会抛错，按未缓冲处理
      }
      if (!state.stuckSince) state.stuckSince = Date.now();
      const growing = bufferedAhead > (state.lastBuffered || 0) + 0.2;
      const stuckFor = Date.now() - state.stuckSince;
      state.lastBuffered = bufferedAhead;
      // 缓冲仍在增长时最多多等 10 秒；有缓存但时钟不前进（解码停滞）同样要恢复
      if (growing && stuckFor < 20000) {
        state.lastAt = Date.now();
        return;
      }
      if (Date.now() - state.lastAt < 10000) return;
      const resumeAt = state.lastTime;
      state.attempts += 1;
      state.lastAt = Date.now();
      if (state.attempts === 1) {
        if (streamSrc && src === streamSrc) {
          // 流式转码地址不支持 Range，重新 load 会从头重放；只尝试恢复播放。
          try {
            node.currentTime = resumeAt;
            Promise.resolve(node.play()).catch(() => {});
          } catch {
            // 忽略，下一步走重新取源
          }
        } else {
          try {
            node.load();
          } catch {
            // 忽略，下一步再兜底
          }
          const onMeta = () => {
            node.removeEventListener('loadedmetadata', onMeta);
            try {
              node.currentTime = resumeAt;
              Promise.resolve(node.play()).catch(() => {});
            } catch {
              // 忽略，等待用户或下次重试
            }
          };
          node.addEventListener('loadedmetadata', onMeta);
        }
      } else if (state.attempts === 2) {
        try {
          node.currentTime = resumeAt;
          Promise.resolve(node.play()).catch(() => {});
        } catch {
          // 忽略，下一步走重新取源
        }
      } else {
        state.attempts = 0;
        if (directSrc) {
          fallbackFromDirect();
          return;
        }
        if (streamSrc) {
          fallbackFromStream();
          return;
        }
        onRetry?.(reel);
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [active, suspended, src, reel, onRetry, directSrc, streamSrc]);

  function savePlaybackProgress() {
    const node = videoRef.current;
    if (node && (node.currentTime || 0) > 2) onProgress?.(reel, node.currentTime, Number.isFinite(node.duration) ? node.duration : 0);
    resumedRef.current = false;
  }

  function fallbackFromDirect() {
    savePlaybackProgress();
    setFailedDirect(directSrc);
  }

  function fallbackFromStream() {
    savePlaybackProgress();
    setFailedStream(streamUrl);
  }

  function handleVideoError() {
    setPaused(true);
    if (directSrc) {
      fallbackFromDirect();
      return;
    }
    if (streamSrc) {
      fallbackFromStream();
      return;
    }
    const node = videoRef.current;
    if (!node) return;
    errorRef.current += 1;
    const attempt = errorRef.current;
    if (attempt === 1) {
      window.setTimeout(() => {
        const video = videoRef.current;
        if (!video) return;
        try {
          video.load();
          Promise.resolve(video.play()).catch(() => {});
        } catch {
          // 忽略，下一步重新取源
        }
      }, 1200);
    } else if (attempt === 2) {
      window.setTimeout(() => onRetry?.(reel), 1200);
    }
  }

  useEffect(() => () => {
    clearAutoplayTimers();
    if (pressTimerRef.current) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    if (pressCleanupRef.current) {
      pressCleanupRef.current();
      pressCleanupRef.current = null;
    }
    const video = videoRef.current;
    if (video) video.playbackRate = baseRateRef.current || 1;
  }, []);

  function clearPressTimer() {
    if (pressTimerRef.current) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  }

  function stopPress() {
    clearPressTimer();
    if (pressCleanupRef.current) {
      pressCleanupRef.current();
      pressCleanupRef.current = null;
    }
    const video = videoRef.current;
    if (pressActiveRef.current) {
      pressActiveRef.current = false;
      setBoostSpeed(false);
      if (video) video.playbackRate = baseRateRef.current || 1;
    }
  }

  function handlePressStart(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.pointerType === 'touch' && event.isPrimary === false) return;
    const video = videoRef.current;
    if (!video || !src || video.paused) return;
    clearPressTimer();
    if (pressCleanupRef.current) {
      pressCleanupRef.current();
      pressCleanupRef.current = null;
    }
    pressActiveRef.current = false;
    suppressTapRef.current = false;
    baseRateRef.current = video.playbackRate || 1;
    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    const end = () => stopPress();
    const move = (moveEvent) => {
      if (pressActiveRef.current) return;
      if (pointerId != null && moveEvent.pointerId != null && moveEvent.pointerId !== pointerId) return;
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 12) stopPress();
    };
    const blockScroll = (touchEvent) => {
      if (!pressActiveRef.current) return;
      if (touchEvent.cancelable) touchEvent.preventDefault();
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('pointermove', move);
    window.addEventListener('touchmove', blockScroll, { passive: false });
    pressCleanupRef.current = () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('touchmove', blockScroll);
    };
    pressTimerRef.current = window.setTimeout(() => {
      pressTimerRef.current = null;
      const node = videoRef.current;
      if (!node || node.paused) return;
      pressActiveRef.current = true;
      suppressTapRef.current = true;
      node.playbackRate = 2;
      setBoostSpeed(true);
    }, 260);
  }

  function handleTap() {
    if (suppressTapRef.current) {
      suppressTapRef.current = false;
      return;
    }
    if (soundTapRef.current || needsSound) {
      soundTapRef.current = false;
      unlockSound();
      return;
    }
    const video = videoRef.current;
    if (!video || !src) return;
    if (video.paused) {
      autoplayRef.current = true;
      if (video.muted) {
        try { video.muted = false; } catch {}
        mutedByAutoplayRef.current = false;
        setNeedsSound(false);
      }
      attemptPlay();
    } else {
      autoplayRef.current = false;
      video.pause();
    }
  }

  function triggerPrefetch() {
    if (prefetchRef.current) return;
    prefetchRef.current = true;
    onPrefetch?.(reel);
  }

  function handleTimeUpdate() {
    const video = videoRef.current;
    if (!video) return;
    const current = video.currentTime || 0;
    const total = video.duration || 0;
    const wholeSeconds = Math.floor(current);
    const wholeDuration = Math.floor(total);
    setElapsed((prev) => (prev === wholeSeconds ? prev : wholeSeconds));
    setDuration((prev) => (prev === wholeDuration ? prev : wholeDuration));
    if (progressRef.current) {
      progressRef.current.style.width = total ? `${Math.min(100, (current / total) * 100)}%` : '0%';
    }
    if (active && !suspended) {
      const now = Date.now();
      if (now - lastSavedRef.current > 4000) {
        lastSavedRef.current = now;
        onProgress?.(reel, current, total);
      }
      if (current >= 2) triggerPrefetch();
    }
  }

  function handleVideoPlay() {
    hasStartedPlayback = true;
    setPaused(false);
    setNeedsTap(false);
    const video = videoRef.current;
    if (video && !mutedByAutoplayRef.current && video.muted) {
      try { video.muted = false; } catch {}
    }
    const state = stallRef.current;
    state.lastTime = video?.currentTime || 0;
    state.lastAt = Date.now();
    state.stuckSince = 0;
    state.attempts = 0;
    state.lastBuffered = 0;
    syncSoundState(video);
  }

  function handleVideoPlaying() {
    hasStartedPlayback = true;
    errorRef.current = 0;
    setPaused(false);
    setFrameReady(true);
    const video = videoRef.current;
    if (video && !mutedByAutoplayRef.current && video.muted) {
      try { video.muted = false; } catch {}
    }
    syncSoundState(video);
    triggerPrefetch();
  }

  function handleVideoVolumeChange(event) {
    syncSoundState(event.currentTarget);
  }

  function handleVideoPause() {
    stopPress();
    setPaused(true);
    const video = videoRef.current;
    if (active && video) onProgress?.(reel, video.currentTime || 0, video.duration || 0);
  }

  function handleVideoLoadedMetadata(event) {
    const video = event.currentTarget;
    setLandscape(video.videoWidth > video.videoHeight);
    if (!resumedRef.current) {
      resumedRef.current = true;
      const resume = Number(getResumeTime?.(reel)) || 0;
      const total = video.duration || 0;
      if (resume > 2 && (!total || resume < total - 8)) {
        try {
          video.currentTime = resume;
        } catch {
          // 部分浏览器在元数据阶段拒绝定位，忽略即可
        }
      }
    }
    handleTimeUpdate();
  }

  function handleVideoEnded() {
    stopPress();
    autoplayRef.current = false;
    setPaused(true);
    onEnded(reel);
  }

  function handleVideoRateChange(event) {
    if (pressActiveRef.current && event.currentTarget.playbackRate !== 2) {
      pressActiveRef.current = false;
      setBoostSpeed(false);
      event.currentTarget.playbackRate = baseRateRef.current || 1;
    }
  }

  videoHandlersRef.current = {
    contextmenu: (event) => event.preventDefault(),
    play: handleVideoPlay,
    playing: handleVideoPlaying,
    volumechange: handleVideoVolumeChange,
    pause: handleVideoPause,
    timeupdate: handleTimeUpdate,
    loadedmetadata: handleVideoLoadedMetadata,
    ended: handleVideoEnded,
    ratechange: handleVideoRateChange,
    error: handleVideoError,
  };

  return (
    <section
      className="reel"
      data-key={reel.key}
      ref={(node) => registerRef(reel.key, node)}
      aria-label={`${reel.title} 第${reel.epIndex}集`}
    >
      <div
        className="reel-media"
        onClick={handleTap}
        onDoubleClick={(event) => {
          event.preventDefault();
          onToggleFullscreen?.();
        }}
        onPointerDown={handlePressStart}
        onPointerUp={stopPress}
        onPointerCancel={stopPress}
        onLostPointerCapture={stopPress}
      >
        <div className="reel-video-host" ref={mediaHostRef} />
        {!src && (
          <div
            className="reel-poster"
            style={reel.cover ? { backgroundImage: `url("${coverUrl(reel.cover)}")` } : undefined}
          />
        )}
        {src && reel.cover && !frameReady && !hasStartedPlayback && (
          <div
            className="reel-cover-overlay"
            style={{ backgroundImage: `url("${coverUrl(reel.cover)}")` }}
          />
        )}

        <div className="reel-shade" />

        {boostSpeed && (
          <div className="speed-badge" role="status">
            2.0x 倍速播放中
          </div>
        )}

        {needsSound && (
          <button
            type="button"
            className="sound-hint"
            onClick={(event) => {
              event.stopPropagation();
              unlockSound();
            }}
            aria-label="恢复声音"
          >
            <SpeakerIcon size={18} />
            点击恢复声音
          </button>
        )}

        {loading && (
          <div className="reel-state">
            <div className="spinner" />
            <p className="state-title">
              {reel.play?.phase || (reel.vid ? '正在获取片源' : '正在加载剧集')}
            </p>
            <p className="state-sub">
              {reel.play?.status === 'processing' || reel.play?.status === 'queued'
                ? `首次播放需要准备片源，请稍候 ${reel.play?.progress || 0}%`
                : '正在解析播放地址'}
            </p>
            {!!reel.play?.progress && (
              <div className="state-bar">
                <span style={{ width: `${Math.max(4, reel.play.progress)}%` }} />
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="reel-state error">
            <p className="state-title">这一集暂时无法播放</p>
            <p className="state-sub">{error}</p>
            <button type="button" className="retry-btn" onClick={() => onRetry(reel)}>
              重新加载
            </button>
          </div>
        )}

        {active && src && paused && (
          <div className="tap-play">
            <PlayIcon />
            {needsTap && <span className="tap-play-hint">点击继续播放</span>}
          </div>
        )}

        <div className="progress-track" aria-hidden="true">
          <span ref={progressRef} className="progress-fill" />
        </div>
        <div className="time-badge" aria-hidden="true">
          {Math.floor(elapsed / 60)}:{String(Math.floor(elapsed % 60)).padStart(2, '0')}
          {duration ? ` / ${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}` : ''}
        </div>
      </div>

      <div className="action-rail">
        <button type="button" className="avatar" onClick={() => onOpenSeries(reel)} aria-label="打开剧集">
          <img src={coverUrl(reel.cover)} alt="" />
          <span className="avatar-plus">+</span>
        </button>

        <button
          type="button"
          className={`rail-btn ${liked ? 'liked' : ''}`}
          onClick={(event) => {
            event.stopPropagation();
            onToggleLike(reel);
          }}
          aria-pressed={liked}
          aria-label="喜欢"
        >
          <HeartIcon filled={liked} />
          <span>{reel.likeCount != null ? formatNumber(reel.likeCount + (liked ? 1 : 0)) : (liked ? '已喜欢' : '喜欢')}</span>
        </button>

        <button
          type="button"
          className="rail-btn"
          onClick={(event) => {
            event.stopPropagation();
            onOpenComments(reel);
          }}
          aria-label={reel.commentCount != null ? `评论 ${reel.commentCount}` : '评论'}
        >
          <CommentIcon />
          <span>{reel.commentCount != null ? formatNumber(reel.commentCount) : '评论'}</span>
        </button>

        <button
          type="button"
          className="rail-btn"
          onClick={(event) => {
            event.stopPropagation();
            onOpenSeries(reel);
          }}
          aria-label="选集"
        >
          <SeriesIcon />
          <span>{reel.total ? `全${reel.total}集` : '选集'}</span>
        </button>

        <div className="speed-control">
          <button
            type="button"
            className={`rail-btn speed-btn${speedOpen ? ' open' : ''}`}
            onClick={(event) => {
              event.stopPropagation();
              setSpeedOpen((value) => !value);
            }}
            aria-haspopup="menu"
            aria-expanded={speedOpen}
            aria-label={`播放倍速 ${formatRate(playRate)}`}
          >
            <span className="speed-pill">{formatRate(playRate)}</span>
            <span>倍速</span>
          </button>
          {speedOpen && (
            <div className="speed-menu" role="menu" aria-label="播放倍速">
              {PLAY_RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  role="menuitemradio"
                  aria-checked={rate === playRate}
                  className={`speed-option${rate === playRate ? ' active' : ''}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPlayRateChange(rate);
                    setSpeedOpen(false);
                  }}
                >
                  {formatRate(rate)}
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          className="rail-btn"
          onClick={(event) => {
            event.stopPropagation();
            onToggleFullscreen();
          }}
          aria-label={fullscreen ? '退出全屏' : '全屏'}
        >
          {fullscreen ? <ExitFullscreenIcon /> : <FullscreenIcon />}
          <span>{fullscreen ? '退出' : '全屏'}</span>
        </button>

        <button
          type="button"
          className="rail-btn"
          onClick={(event) => {
            event.stopPropagation();
            onShare(reel);
          }}
          aria-label="分享"
        >
          <ShareIcon />
          <span>分享</span>
        </button>

        <div className="music-disc" aria-hidden="true">
          <img src={coverUrl(reel.cover)} alt="" />
        </div>
      </div>

      <div className="reel-meta">
        <button type="button" className="drama-title" onClick={() => onOpenSeries(reel)}>
          {reel.title}
        </button>
        <div className="ep-row">
          <span className="ep-pill">第 {reel.epIndex} 集</span>
          {!!reel.total && <span className="ep-total">共 {reel.total} 集</span>}
          {reel.total > reel.epIndex && (
            <button
              type="button"
              className="next-ep"
              onClick={(event) => {
                event.stopPropagation();
                onNextEpisode(reel);
              }}
            >
              下一集
            </button>
          )}
        </div>
        {seasons && seasons.length > 1 && (
          <div className="reel-seasons" role="navigation" aria-label="多季切换">
            {seasons.map((season) => {
              const current = String(season.sid) === String(reel.sid);
              return (
                <button
                  key={season.sid}
                  type="button"
                  className={`reel-season-pill${current ? ' active' : ''}`}
                  disabled={current}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!current) onSelectSeason?.(season);
                  }}
                >
                  第{season.season || 1}季
                </button>
              );
            })}
          </div>
        )}
        <p className={`desc ${expanded ? 'expanded' : ''}`} onClick={() => setExpanded((value) => !value)}>
          {reel.description || '这部漫潮短剧正在热播，下滑继续发现更多好剧。'}
        </p>
        <div className="tag-row">
          {(reel.tags || []).slice(0, 4).map((tag) => (
            <span key={tag} className="tag">#{tag}</span>
          ))}
          <span className="tag brand-tag">#漫潮短剧</span>
        </div>
      </div>
    </section>
  );
});

export default function App() {
  const standaloneRef = useRef(parseStandaloneHash());
  const [standalonePrompt, setStandalonePrompt] = useState(() => Boolean(standaloneRef.current && !standaloneRef.current.share));
  const [category, setCategory] = useState('real-drama');
  const [reels, setReels] = useState(() => {
    if (!standaloneRef.current) return [];
    const { sid, epIndex, title, cover, description } = standaloneRef.current;
    return [makeSeriesReel(sid, null, epIndex, { title, cover, description })];
  });
  const [activeIndex, setActiveIndex] = useState(0);
  const [feedPage, setFeedPage] = useState(1);
  const [hasMore, setHasMore] = useState(() => !standaloneRef.current);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedError, setFeedError] = useState('');
  const [browse, setBrowse] = useState(() => (standaloneRef.current ? null : {
    category: CATEGORIES[0].id,
    label: CATEGORIES[0].label,
    items: [],
    page: 0,
    hasMore: true,
    loading: true,
    error: '',
    genres: [],
    genre: '',
  }));
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const phoneRef = useRef(null);
  const allowNativeFullscreen = useRef(false);
  const [likes, setLikes] = useState(() => new Set(readStore('hg-likes', [])));
  const [playRate, setPlayRate] = useState(() => {
    const saved = Number(readStore('hg-play-rate', 1));
    return PLAY_RATES.includes(saved) ? saved : 1;
  });
  const changePlayRate = useCallback((rate) => {
    setPlayRate(rate);
    writeStore('hg-play-rate', rate);
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState(() => readStore('hg-history', []));
  const [activeSeasons, setActiveSeasons] = useState([]);
  const [account, setAccount] = useState(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountMode, setAccountMode] = useState('login');
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [accountUsername, setAccountUsername] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [accountConfirmPassword, setAccountConfirmPassword] = useState('');
  const [accountNickname, setAccountNickname] = useState('');
  const [nicknameBusy, setNicknameBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [siteConfig, setSiteConfig] = useState({ announcement: '', maintenanceMode: false, registrationEnabled: true });
  const [announcementClosed, setAnnouncementClosed] = useState('');
  const [hongguoAccount, setHongguoAccount] = useState({ loading: true, signedIn: false, account: null, progress: null, error: '' });
  const [hongguoQr, setHongguoQr] = useState(null);
  const [hongguoBusy, setHongguoBusy] = useState(false);
  const [hongguoStatus, setHongguoStatus] = useState('');
  const [hongguoLoginMode, setHongguoLoginMode] = useState('qr');
  const [hongguoCookie, setHongguoCookie] = useState('');
  const [hongguoRegions, setHongguoRegions] = useState([{ code: '86', name: '中国大陆' }]);
  const [hongguoRegionCode, setHongguoRegionCode] = useState('86');
  const [hongguoSmsPhone, setHongguoSmsPhone] = useState('');
  const [hongguoSmsCode, setHongguoSmsCode] = useState('');
  const [hongguoSmsCooldown, setHongguoSmsCooldown] = useState(0);
  const [hongguoSmsSending, setHongguoSmsSending] = useState(false);
  const [hongguoSmsBusy, setHongguoSmsBusy] = useState(false);
  const [hongguoMfa, setHongguoMfa] = useState(null);
  const [toast, setToast] = useState('');
  const [seriesSheet, setSeriesSheet] = useState(null);
  const [commentsSheet, setCommentsSheet] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSuggestions, setSearchSuggestions] = useState([]);
  const [searchResults, setSearchResults] = useState([]);
  const [searchMetrics, setSearchMetrics] = useState({});
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchPage, setSearchPage] = useState(1);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchAutoFillDone, setSearchAutoFillDone] = useState(false);
  const [searchHistory, setSearchHistory] = useState(() => readStore('hg-search-history', []));
  const containerRef = useRef(null);
  const browseScrollRef = useRef(null);
  const searchBodyRef = useRef(null);
  const searchSeqRef = useRef(0);
  const searchSuggestSeqRef = useRef(0);
  const searchAutoFillRef = useRef({ keyword: '', count: 0 });
  const searchMetricsSeqRef = useRef(0);
  const searchMetricsAttemptedRef = useRef(new Set());
  const reelRefs = useRef(new Map());
  const videoRefs = useRef(new Map());
  const videoHosts = useRef(new Map());
  const reelsRef = useRef([]);
  const activeIndexRef = useRef(0);
  const endedReels = useRef(new Set());
  const programmaticJumpRef = useRef(0);
  const feedAnimRef = useRef(0);
  const pendingReelJumpRef = useRef('');
  const openEpisodeSeqRef = useRef(0);
  const seriesPromises = useRef(new Map());
  const seriesCache = useRef(new Map());
  const seasonsCache = useRef(new Map());
  const warmedSeasons = useRef(new Set());
  const warmedEpisodes = useRef(new Set());
  const preparing = useRef(new Set());
  const prefetching = useRef(new Set());
  const nextReelKeyRef = useRef(new Map());
  const commentCountsRef = useRef(new Map());
  const commentCountPending = useRef(new Set());
  const commentsListRef = useRef(null);
  const loadMoreCommentsRef = useRef(null);
  const pollers = useRef(new Map());
  const autoRetriedRef = useRef(new Map());
  const prefetchRetriesRef = useRef(new Map());
  const toastTimer = useRef(null);
  const historyRef = useRef(history);
  const historyOpenRef = useRef(false);
  const accountOpenRef = useRef(false);
  const progressRef = useRef(readStore('hg-progress', {}));
  const accountRef = useRef(null);
  const hongguoAccountRef = useRef(hongguoAccount);
  const hongguoPollRef = useRef(null);
  const hongguoLoginGenRef = useRef(0);
  const hongguoSyncRef = useRef(new Map());
  const hongguoAutoUploadRef = useRef('');

  useEffect(() => {
    reelsRef.current = reels;
  }, [reels]);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    historyOpenRef.current = historyOpen;
    if (historyOpen) setHistory(historyRef.current);
  }, [historyOpen]);

  useEffect(() => {
    accountOpenRef.current = accountOpen;
  }, [accountOpen]);

  useEffect(() => {
    accountRef.current = account;
  }, [account]);

  useEffect(() => {
    let stopped = false;
    const ping = () => {
      if (stopped) return;
      api('/api/presence', { method: 'POST', keepalive: true }).catch(() => {});
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') ping();
    };
    ping();
    const timer = window.setInterval(ping, 30000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    const load = () => {
      api('/api/site-config')
        .then((data) => {
          if (stopped) return;
          setSiteConfig({
            announcement: typeof data?.announcement === 'string' ? data.announcement : '',
            maintenanceMode: data?.maintenanceMode === true,
            registrationEnabled: data?.registrationEnabled !== false,
          });
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 60000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!siteConfig.registrationEnabled && accountMode === 'register') setAccountMode('login');
  }, [siteConfig.registrationEnabled, accountMode]);

  useEffect(() => {
    if (account) setAccountNickname(account.nickname || '');
    else setAccountNickname('');
  }, [account?.id, account?.nickname]);

  useEffect(() => {
    hongguoAccountRef.current = hongguoAccount;
  }, [hongguoAccount]);

  const activeReel = reels[activeIndex];
  const activeKey = activeReel?.key;
  const activePlayStatus = activeReel?.play?.status;
  const activePlayError = activeReel?.play?.error;
  const activeVid = activeReel?.vid;
  const activeNextKey = activeReel?.key
    ? (nextReelKeyRef.current.get(activeReel.key) || (activeReel.epIndex < activeReel.total ? `${activeReel.sid}:${activeReel.epIndex + 1}` : ''))
    : '';
  const activeNextReel = activeNextKey ? reels.find((item) => item.key === activeNextKey) : null;
  const activeNextPlayStatus = activeNextReel?.play?.status;
  const activeNextPlayError = activeNextReel?.play?.error;
  const activeNextVid = activeNextReel?.vid;
  const activeNextSrc = playSourceUrl(activeNextReel?.play);
  const previousActiveReelRef = useRef(null);

  useEffect(() => {
    const video = getBufferVideo();
    if (!video || !activeKey || !activeNextReel?.key || !activeNextSrc) return undefined;
    const nextKey = activeNextReel.key;
    const same = video.dataset.preloadKey === nextKey && video.dataset.preloadSrc === activeNextSrc;
    if (same && video.dataset.preloadReady === '1') {
      const host = videoHosts.current.get(nextKey);
      if (host && video.parentNode !== host) {
        if (video.parentNode) video.parentNode.removeChild(video);
        host.appendChild(video);
      }
      return undefined;
    }
    let cancelled = false;
    let timer = null;
    const attach = () => {
      const host = videoHosts.current.get(nextKey);
      if (!host || video.parentNode === host) return;
      if (video.parentNode) video.parentNode.removeChild(video);
      host.appendChild(video);
    };
    const onReady = () => {
      if (cancelled) return;
      if (video.dataset.preloadKey !== nextKey || video.dataset.preloadSrc !== activeNextSrc) return;
      video.dataset.preloadReady = '1';
    };
    const onError = () => {
      if (cancelled) return;
      video.dataset.preloadKey = '';
      video.dataset.preloadSrc = '';
      video.dataset.preloadReady = '';
      video.removeAttribute('src');
      try { video.load(); } catch {}
    };
    const start = () => {
      if (cancelled) return;
      attach();
      video.addEventListener('loadeddata', onReady, { once: true });
      video.addEventListener('error', onError, { once: true });
      if (!same) {
        try { video.pause(); } catch {}
        video.dataset.preloadKey = nextKey;
        video.dataset.preloadSrc = activeNextSrc;
        video.dataset.preloadReady = '';
        video.muted = true;
        video.defaultMuted = true;
        video.setAttribute('muted', '');
        video.preload = 'auto';
        video.src = activeNextSrc;
        try { video.load(); } catch {}
      } else if (video.readyState >= 2) {
        onReady();
      }
    };
    if (video.parentNode) timer = window.setTimeout(start, BUFFER_RELEASE_DELAY_MS);
    else start();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('error', onError);
    };
  }, [activeKey, activeNextReel?.key, activeNextSrc]);

  const primePlayback = useCallback((targetKey, sourceKey) => {
    const target = videoRefs.current.get(targetKey);
    if (!target) return;
    const item = reelsRef.current.find((entry) => entry.key === targetKey);
    const play = item?.play;
    if (!item || !play || (play.status !== 'ready' && !play.directUrl && !play.streamUrl)) return;
    const source = sourceKey ? videoRefs.current.get(sourceKey) : null;
    try {
      if (source && source !== target) source.pause();
      const result = target.play();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      // 浏览器拦截时由 Reel 的重试与点击继续播放兜底
    }
  }, []);

  useEffect(() => {
    if (!activeReel?.title) return;
    document.title = `${activeReel.title} 第${activeReel.epIndex}集 - 漫潮短剧`;
  }, [activeReel?.title, activeReel?.epIndex]);

  const showToast = useCallback((message) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2200);
  }, []);

  const applyAccountData = useCallback((data) => {
    const nextHistory = Array.isArray(data?.history) ? data.history : [];
    const nextProgress = data?.progress && typeof data.progress === 'object' && !Array.isArray(data.progress) ? data.progress : {};
    historyRef.current = nextHistory;
    progressRef.current = nextProgress;
    setHistory(nextHistory);
  }, []);

  const syncGuestHistory = useCallback(async () => {
    const guestHistory = readStore('hg-history', []);
    const guestProgress = readStore('hg-progress', {});
    const data = await api('/api/account/history/sync', {
      method: 'POST',
      body: JSON.stringify({ history: guestHistory, progress: guestProgress }),
    });
    applyAccountData(data);
    writeStore('hg-history', []);
    writeStore('hg-progress', {});
    return data;
  }, [applyAccountData]);

  const getResumeTime = useCallback((reel) => {
    if (!reel?.sid) return 0;
    const all = progressRef.current || {};
    const entry = all[`${reel.sid}:${reel.epIndex}`];
    if (!entry) return 0;
    const time = Number(entry.time) || 0;
    const duration = Number(entry.duration) || 0;
    if (time < 2) return 0;
    if (duration && time > duration - 8) return 0;
    return time;
  }, []);

  const recordProgress = useCallback((reel, time, duration) => {
    if (!reel?.sid || !Number.isFinite(time) || time < 2) return;
    const key = `${reel.sid}:${reel.epIndex}`;
    const now = Date.now();
    const safeDuration = Number.isFinite(duration) ? duration : 0;
    const progressEntry = { time, duration: safeDuration, updatedAt: now };
    const progress = { ...(progressRef.current || {}), [key]: progressEntry };
    progressRef.current = progress;
    const entry = {
      sid: reel.sid,
      epIndex: reel.epIndex,
      title: reel.title || '漫潮短剧',
      cover: reel.cover || '',
      total: reel.total || 0,
      time,
      duration: safeDuration,
      updatedAt: now,
    };
    const list = (historyRef.current || []).filter((item) => item.sid !== reel.sid);
    list.unshift(entry);
    const trimmed = list.slice(0, 60);
    historyRef.current = trimmed;
    if (historyOpenRef.current) setHistory(trimmed);

    const hongguo = hongguoAccountRef.current;
    if (hongguo?.signedIn && hongguo.progress?.syncId && reel.vid
        && safeDuration > 0 && time <= safeDuration + 1
        && /^\d{6,30}$/.test(String(reel.sid)) && /^\d{1,30}$/.test(String(reel.vid))
        && Number.isInteger(Number(reel.epIndex)) && Number(reel.epIndex) >= 1) {
      const syncKey = `${hongguo.progress.syncId}:${reel.sid}:${reel.epIndex}`;
      if (hongguoSyncRef.current.get(syncKey) !== time) {
        hongguoSyncRef.current.set(syncKey, time);
        api('/api/hongguo-account/progress', {
          method: 'POST',
          keepalive: true,
          body: JSON.stringify({
            session: hongguo.progress.syncId,
            series: { series_id: reel.sid, series_title: reel.title, episodes: [{ vid: reel.vid, vid_index: reel.epIndex }] },
            index: reel.epIndex,
            seconds: time,
            duration: safeDuration,
          }),
        }).then((data) => {
          if (data?.progress && accountOpenRef.current) setHongguoAccount((prev) => ({ ...prev, progress: data.progress }));
        }).catch(() => {
          if (hongguoSyncRef.current.get(syncKey) === time) hongguoSyncRef.current.delete(syncKey);
        });
      }
    }

    if (accountRef.current) {
      api('/api/account/history/progress', {
        method: 'POST',
        keepalive: true,
        body: JSON.stringify({ entry, progress: progressEntry }),
      }).catch((error) => {
        if (error.status === 401) {
          accountRef.current = null;
          setAccount(null);
          showToast('登录已过期，请重新登录');
        }
      });
      return;
    }
    writeStore('hg-progress', progress);
    writeStore('hg-history', trimmed);
  }, [showToast]);

  const clearHistory = useCallback(async () => {
    if (accountRef.current) {
      try {
        const data = await api('/api/account/history', { method: 'DELETE' });
        applyAccountData(data);
        showToast('观看记录已清空');
      } catch (error) {
        if (error.status === 401) {
          accountRef.current = null;
          setAccount(null);
        }
        showToast(error.message || '清空观看记录失败');
      }
      return;
    }
    writeStore('hg-history', []);
    writeStore('hg-progress', {});
    historyRef.current = [];
    progressRef.current = {};
    setHistory([]);
  }, [applyAccountData, showToast]);

  const submitAccount = useCallback(async (event) => {
    event.preventDefault();
    if (accountBusy) return;
    const username = accountUsername.trim();
    const password = accountPassword;
    if (!username || !password) {
      setAccountError('请输入用户名和密码');
      return;
    }
    if (accountMode === 'register' && !siteConfig.registrationEnabled) {
      setAccountError('当前已关闭新账号注册');
      return;
    }
    if (accountMode === 'register' && !/^[A-Za-z0-9_]{3,24}$/.test(username)) {
      setAccountError('注册用户名需为 3 至 24 位英文字母、数字或下划线，登录后可在账号内设置中文昵称');
      return;
    }
    if (accountMode === 'register' && password !== accountConfirmPassword) {
      setAccountError('两次输入的密码不一致');
      return;
    }
    setAccountBusy(true);
    setAccountError('');
    try {
      const path = accountMode === 'register' ? '/api/account/register' : '/api/account/login';
      const data = await api(path, { method: 'POST', body: JSON.stringify({ username, password }) });
      accountRef.current = data.account;
      setAccount(data.account);
      try {
        await syncGuestHistory();
      } catch (error) {
        if (error.status === 401) throw error;
        try {
          const historyData = await api('/api/account/history');
          applyAccountData(historyData);
        } catch {}
      }
      setAccountPassword('');
      setAccountConfirmPassword('');
      setAccountOpen(false);
      showToast(accountMode === 'register' ? '注册成功，已开启观看记录同步' : '登录成功');
    } catch (error) {
      setAccountError(error.message || '账号操作失败');
    } finally {
      setAccountBusy(false);
    }
  }, [accountBusy, accountConfirmPassword, accountMode, accountPassword, accountUsername, applyAccountData, showToast, syncGuestHistory, siteConfig.registrationEnabled]);

  const saveNickname = useCallback(async (event) => {
    event.preventDefault();
    if (nicknameBusy) return;
    const nickname = accountNickname.trim().normalize('NFKC');
    if (nickname && !/^[A-Za-z0-9_\-\u4e00-\u9fff]{1,24}$/.test(nickname)) {
      showToast('昵称需为 1 至 24 位中文、英文字母、数字、下划线或短横线');
      return;
    }
    setNicknameBusy(true);
    try {
      const data = await api('/api/account/nickname', {
        method: 'POST',
        body: JSON.stringify({ nickname }),
      });
      accountRef.current = data.account;
      setAccount(data.account);
      showToast(nickname ? '昵称已更新' : '已恢复使用用户名');
    } catch (error) {
      if (error.status === 401) {
        accountRef.current = null;
        setAccount(null);
        showToast('登录已过期，请重新登录');
      } else {
        showToast(error.message || '保存昵称失败');
      }
    } finally {
      setNicknameBusy(false);
    }
  }, [accountNickname, nicknameBusy, showToast]);

  const uploadAvatar = useCallback(async (event) => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file || avatarBusy) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      showToast('头像仅支持 PNG、JPEG、WebP 或 GIF 图片');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      showToast('头像图片不能超过 2MB');
      return;
    }
    setAvatarBusy(true);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      const data = await api('/api/account/avatar', {
        method: 'POST',
        body: JSON.stringify({ data: dataUrl }),
      });
      accountRef.current = data.account;
      setAccount(data.account);
      showToast('头像已更新');
    } catch (error) {
      if (error.status === 401) {
        accountRef.current = null;
        setAccount(null);
        showToast('登录已过期，请重新登录');
      } else {
        showToast(error.message || '头像上传失败');
      }
    } finally {
      setAvatarBusy(false);
    }
  }, [avatarBusy, showToast]);

  const removeAvatar = useCallback(async () => {
    if (avatarBusy) return;
    setAvatarBusy(true);
    try {
      const data = await api('/api/account/avatar', { method: 'DELETE' });
      accountRef.current = data.account;
      setAccount(data.account);
      showToast('头像已移除');
    } catch (error) {
      if (error.status === 401) {
        accountRef.current = null;
        setAccount(null);
        showToast('登录已过期，请重新登录');
      } else {
        showToast(error.message || '移除头像失败');
      }
    } finally {
      setAvatarBusy(false);
    }
  }, [avatarBusy, showToast]);

  const logoutAccount = useCallback(async () => {
    if (accountBusy) return;
    setAccountBusy(true);
    setAccountError('');
    try {
      await api('/api/account/logout', { method: 'POST' });
      accountRef.current = null;
      setAccount(null);
      historyRef.current = [];
      progressRef.current = {};
      setHistory([]);
      setAccountOpen(false);
      showToast('已退出登录');
    } catch (error) {
      setAccountError(error.message || '退出登录失败');
    } finally {
      setAccountBusy(false);
    }
  }, [accountBusy, showToast]);

  const refreshHongguoStatus = useCallback(async () => {
    try {
      const data = await api('/api/hongguo-account/status');
      setHongguoAccount({
        loading: false,
        signedIn: data.signedIn === true,
        account: data.account || null,
        progress: data.progress || null,
        error: data.error || '',
      });
      return data;
    } catch (error) {
      setHongguoAccount((prev) => ({ ...prev, loading: false, error: error.message || '读取红果账号失败' }));
      return null;
    }
  }, []);

  const stopHongguoPoll = useCallback(() => {
    if (hongguoPollRef.current) {
      clearTimeout(hongguoPollRef.current);
      hongguoPollRef.current = null;
    }
  }, []);

  const cancelHongguoLogin = useCallback(() => {
    const loginId = hongguoQr?.loginId;
    hongguoLoginGenRef.current += 1;
    stopHongguoPoll();
    setHongguoQr(null);
    setHongguoBusy(false);
    setHongguoStatus('已取消扫码登录');
    if (loginId) {
      api('/api/hongguo-account/login/cancel', { method: 'POST', body: JSON.stringify({ loginId }) }).catch(() => {});
    }
  }, [hongguoQr, stopHongguoPoll]);

  const startHongguoLogin = useCallback(async () => {
    if (hongguoBusy) return;
    const token = ++hongguoLoginGenRef.current;
    setHongguoBusy(true);
    setHongguoStatus('正在获取红果登录二维码…');
    setHongguoAccount((prev) => ({ ...prev, error: '' }));
    stopHongguoPoll();
    try {
      const data = await api('/api/hongguo-account/login/start', { method: 'POST' });
      if (token !== hongguoLoginGenRef.current) {
        if (data?.loginId) {
          api('/api/hongguo-account/login/cancel', { method: 'POST', body: JSON.stringify({ loginId: data.loginId }) }).catch(() => {});
        }
        return;
      }
      setHongguoQr({ loginId: data.loginId, image: data.image, expiresIn: data.expiresIn });
      setHongguoStatus(`请用手机红果 App 扫码，并在手机上确认登录。二维码约 ${data.expiresIn} 秒有效。`);
      const loginId = data.loginId;
      const poll = async () => {
        if (token !== hongguoLoginGenRef.current) return;
        try {
          const result = await api('/api/hongguo-account/login/poll', { method: 'POST', body: JSON.stringify({ loginId }) });
          if (token !== hongguoLoginGenRef.current) return;
          if (result.status === 'signed-in') {
            hongguoLoginGenRef.current += 1;
            hongguoSyncRef.current.clear();
            setHongguoQr(null);
            setHongguoStatus('红果账号登录成功');
            setHongguoAccount({
              loading: false,
              signedIn: true,
              account: result.account || null,
              progress: result.progress || null,
              error: '',
            });
            showToast('红果账号登录成功');
            return;
          }
          if (result.status === 'expired' || result.status === 'cancelled') {
            hongguoLoginGenRef.current += 1;
            setHongguoQr(null);
            setHongguoStatus(result.status === 'expired' ? '二维码已过期，请重新获取。' : '扫码已取消');
            showToast(result.status === 'expired' ? '二维码已过期，请重新获取' : '已取消登录');
            return;
          }
          setHongguoStatus('等待手机确认扫码登录…');
          hongguoPollRef.current = setTimeout(poll, 2000);
        } catch (error) {
          if (token !== hongguoLoginGenRef.current) return;
          hongguoLoginGenRef.current += 1;
          setHongguoQr(null);
          setHongguoStatus(error.message || '红果登录状态查询失败');
          showToast(error.message || '红果登录状态查询失败');
        }
      };
      hongguoPollRef.current = setTimeout(poll, 1500);
    } catch (error) {
      if (token !== hongguoLoginGenRef.current) return;
      setHongguoStatus(error.message || '获取红果登录二维码失败');
      showToast(error.message || '获取红果登录二维码失败');
    } finally {
      if (token === hongguoLoginGenRef.current) setHongguoBusy(false);
    }
  }, [hongguoBusy, showToast, stopHongguoPoll]);

  const submitHongguoCookie = useCallback(async (event) => {
    event.preventDefault();
    if (hongguoBusy) return;
    const cookie = hongguoCookie.trim();
    if (!cookie) {
      setHongguoStatus('请粘贴红果 Cookie');
      return;
    }
    const token = ++hongguoLoginGenRef.current;
    stopHongguoPoll();
    setHongguoQr(null);
    setHongguoBusy(true);
    setHongguoStatus('正在验证红果 Cookie…');
    setHongguoAccount((prev) => ({ ...prev, error: '' }));
    try {
      const data = await api('/api/hongguo-account/login/cookie', {
        method: 'POST',
        body: JSON.stringify({ cookie }),
      });
      if (token !== hongguoLoginGenRef.current) return;
      hongguoLoginGenRef.current += 1;
      hongguoSyncRef.current.clear();
      setHongguoCookie('');
      setHongguoBusy(false);
      setHongguoStatus('红果账号登录成功');
      setHongguoAccount({
        loading: false,
        signedIn: true,
        account: data.account || null,
        progress: data.progress || null,
        error: '',
      });
      showToast('红果账号登录成功');
    } catch (error) {
      if (token !== hongguoLoginGenRef.current) return;
      setHongguoStatus(error.message || 'Cookie 登录失败');
      showToast(error.message || 'Cookie 登录失败');
    } finally {
      if (token === hongguoLoginGenRef.current) setHongguoBusy(false);
    }
  }, [hongguoCookie, hongguoBusy, showToast, stopHongguoPoll]);

  const switchHongguoLoginMode = useCallback((mode) => {
    if (mode === hongguoLoginMode) return;
    if (hongguoQr) cancelHongguoLogin();
    if (hongguoLoginMode === 'sms') {
      setHongguoMfa(null);
      setHongguoSmsCode('');
      api('/api/hongguo-account/login/sms/cancel', { method: 'POST' }).catch(() => {});
    }
    setHongguoLoginMode(mode);
    setHongguoStatus('');
    if (mode === 'sms') {
      api('/api/hongguo-account/login/regions').then((data) => {
        const rows = Array.isArray(data?.regions) ? data.regions : [];
        if (!rows.length) return;
        setHongguoRegions(rows);
        setHongguoRegionCode((prev) => (rows.some((row) => row.code === prev) ? prev : rows[0].code));
      }).catch(() => {});
    }
  }, [cancelHongguoLogin, hongguoLoginMode, hongguoQr]);

  useEffect(() => {
    if (hongguoSmsCooldown <= 0) return undefined;
    const timer = setTimeout(() => setHongguoSmsCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [hongguoSmsCooldown]);

  const sendHongguoSmsCode = useCallback(async () => {
    if (hongguoBusy || hongguoSmsSending) return;
    const phone = hongguoSmsPhone.trim();
    if (!phone) {
      setHongguoStatus('请输入手机号');
      return;
    }
    setHongguoSmsSending(true);
    setHongguoStatus('正在发送短信验证码…');
    setHongguoAccount((prev) => ({ ...prev, error: '' }));
    try {
      const data = await api('/api/hongguo-account/login/sms/send', {
        method: 'POST',
        body: JSON.stringify({ regionCode: hongguoRegionCode, phone }),
      });
      if (data?.success === false) {
        const message = data.error || '发送验证码失败';
        setHongguoStatus(message);
        showToast(message);
        if (Number(data.retryAfter) > 0) setHongguoSmsCooldown(Number(data.retryAfter));
        return;
      }
      const retryAfter = Number(data?.retryAfter) > 0 ? Number(data.retryAfter) : 60;
      setHongguoSmsCooldown(retryAfter);
      setHongguoStatus(`验证码已发送，${retryAfter} 秒后可重新获取；也可在手机红果 App 获取验证码后填回。`);
    } catch (error) {
      const message = error.message || '发送验证码失败';
      setHongguoStatus(message);
      showToast(message);
    } finally {
      setHongguoSmsSending(false);
    }
  }, [hongguoBusy, hongguoRegionCode, hongguoSmsPhone, hongguoSmsSending, showToast]);

  const applyHongguoSmsSignedIn = useCallback((data) => {
    hongguoLoginGenRef.current += 1;
    stopHongguoPoll();
    hongguoSyncRef.current.clear();
    setHongguoQr(null);
    setHongguoMfa(null);
    setHongguoSmsCode('');
    setHongguoStatus('红果账号登录成功');
    setHongguoAccount({
      loading: false,
      signedIn: true,
      account: data?.account || null,
      progress: data?.progress || null,
      error: '',
    });
    showToast('红果账号登录成功');
  }, [showToast, stopHongguoPoll]);

  const submitHongguoSms = useCallback(async (event) => {
    event.preventDefault();
    if (hongguoBusy || hongguoSmsBusy) return;
    const phone = hongguoSmsPhone.trim();
    const code = hongguoSmsCode.trim();
    if (!phone) {
      setHongguoStatus('请输入手机号');
      return;
    }
    if (!/^\d{4,8}$/.test(code)) {
      setHongguoStatus('请输入 4–8 位短信验证码');
      return;
    }
    const token = ++hongguoLoginGenRef.current;
    stopHongguoPoll();
    setHongguoSmsBusy(true);
    setHongguoStatus('正在进行短信登录…');
    setHongguoAccount((prev) => ({ ...prev, error: '' }));
    try {
      const data = await api('/api/hongguo-account/login/sms', {
        method: 'POST',
        body: JSON.stringify({ regionCode: hongguoRegionCode, phone, code }),
      });
      if (token !== hongguoLoginGenRef.current) return;
      if (data?.success === false) {
        const message = data.error || '短信登录失败';
        setHongguoStatus(message);
        showToast(message);
        return;
      }
      if (data?.status === 'mfa_required') {
        setHongguoMfa(data.verification || null);
        setHongguoStatus('红果要求上行短信验证，请按提示发送短信后继续验证。');
        return;
      }
      if (data?.status === 'cancelled') {
        setHongguoStatus('已取消短信登录');
        return;
      }
      if (data?.status === 'signed-in' || data?.signedIn) {
        applyHongguoSmsSignedIn(data);
        return;
      }
      setHongguoStatus('短信登录未完成，请重试');
    } catch (error) {
      if (token !== hongguoLoginGenRef.current) return;
      const message = error.message || '短信登录失败';
      setHongguoStatus(message);
      showToast(message);
    } finally {
      setHongguoSmsBusy(false);
    }
  }, [applyHongguoSmsSignedIn, hongguoBusy, hongguoRegionCode, hongguoSmsBusy, hongguoSmsCode, hongguoSmsPhone, showToast, stopHongguoPoll]);

  const verifyHongguoSmsMfa = useCallback(async () => {
    if (hongguoBusy || hongguoSmsBusy) return;
    setHongguoSmsBusy(true);
    setHongguoStatus('正在确认上行短信验证…');
    try {
      const data = await api('/api/hongguo-account/login/sms/verify', { method: 'POST' });
      if (data?.success === false) {
        const message = data.error || '上行短信验证失败';
        setHongguoStatus(message);
        showToast(message);
        if (/没有待确认|验证会话已失效|过期/.test(message)) setHongguoMfa(null);
        return;
      }
      if (data?.status === 'signed-in' || data?.signedIn) {
        applyHongguoSmsSignedIn(data);
        return;
      }
      if (data?.status === 'pending') {
        setHongguoStatus('尚未收到上行短信确认，请稍等片刻后重试。');
        return;
      }
      if (data?.status === 'expired') {
        setHongguoMfa(null);
        setHongguoStatus('验证已过期，请重新获取验证码并登录。');
        showToast('验证已过期，请重新登录');
        return;
      }
      if (data?.status === 'cancelled') {
        setHongguoStatus('已取消短信登录');
        return;
      }
      setHongguoStatus('短信验证未完成，请重试');
    } catch (error) {
      const message = error.message || '上行短信验证失败';
      setHongguoStatus(message);
      showToast(message);
    } finally {
      setHongguoSmsBusy(false);
    }
  }, [applyHongguoSmsSignedIn, hongguoBusy, hongguoSmsBusy, showToast]);

  const logoutHongguoAccount = useCallback(async () => {
    if (hongguoBusy) return;
    setHongguoBusy(true);
    try {
      const data = await api('/api/hongguo-account/logout', { method: 'POST' });
      if (data?.success === false) throw new Error(data.error || '退出红果账号失败');
      hongguoLoginGenRef.current += 1;
      stopHongguoPoll();
      hongguoSyncRef.current.clear();
      setHongguoQr(null);
      setHongguoMfa(null);
      setHongguoSmsCode('');
      setHongguoStatus('已退出红果账号，本机记录不受影响。');
      setHongguoAccount({ loading: false, signedIn: false, account: null, progress: null, error: '' });
      showToast('已退出红果账号');
    } catch (error) {
      setHongguoStatus(error.message || '退出红果账号失败');
      showToast(error.message || '退出红果账号失败');
    } finally {
      setHongguoBusy(false);
    }
  }, [hongguoBusy, showToast, stopHongguoPoll]);

  const importHongguoHistory = useCallback(async () => {
    if (hongguoBusy) return;
    setHongguoBusy(true);
    try {
      const data = await api('/api/hongguo-account/history?refresh=1');
      if (!data.signedIn) {
        setHongguoAccount((prev) => ({ ...prev, loading: false, signedIn: false, account: null }));
        showToast('请先登录红果账号');
        return;
      }
      const rows = (data.results || []).filter((row) => /^\d{1,30}$/.test(String(row.series_id || '')) && Number(row.vid_index) > 0);
      const imported = rows.map((row) => ({
        sid: String(row.series_id),
        epIndex: Number(row.vid_index),
        title: row.series_title || `剧集 ${row.series_id}`,
        cover: row.cover || '',
        total: Number(row.total) || 0,
        time: Number(row.currentTime) || 0,
        duration: Number(row.duration) || 0,
        updatedAt: Number(row.updatedAt) || Date.now(),
      }));
      if (!imported.length) {
        showToast('红果账号暂无可导入的观看记录');
        return;
      }
      const importedProgress = {};
      for (const item of imported) {
        importedProgress[`${item.sid}:${item.epIndex}`] = { time: item.time, duration: item.duration, updatedAt: item.updatedAt };
      }
      if (accountRef.current) {
        const synced = await api('/api/account/history/sync', {
          method: 'POST',
          body: JSON.stringify({ history: imported, progress: importedProgress }),
        });
        applyAccountData(synced);
      } else {
        const mergedHistory = mergeHistoryLists(historyRef.current, imported);
        const mergedProgress = mergeProgressMaps(progressRef.current, importedProgress);
        historyRef.current = mergedHistory;
        progressRef.current = mergedProgress;
        setHistory(mergedHistory);
        writeStore('hg-history', mergedHistory);
        writeStore('hg-progress', mergedProgress);
      }
      showToast(`已导入 ${imported.length} 条红果观看记录`);
    } catch (error) {
      showToast(error.message || '导入红果观看记录失败');
    } finally {
      setHongguoBusy(false);
    }
  }, [applyAccountData, hongguoBusy, showToast]);

  const uploadLocalHistoryToHongguo = useCallback(async (accountId) => {
    const id = String(accountId || '');
    if (!id) return;
    setHongguoBusy(true);
    try {
      const data = await api('/api/hongguo-account/upload-history', {
        method: 'POST',
        body: JSON.stringify({
          accountId: id,
          history: historyRef.current || [],
        }),
      });
      if (data?.progress) setHongguoAccount((prev) => ({ ...prev, progress: data.progress }));
      if (!data?.total) return;
      const parts = [];
      if (data.uploaded > 0) parts.push(`已上传 ${data.uploaded} 部`);
      if (data.skipped > 0) parts.push(`跳过 ${data.skipped} 部云端已是最新`);
      if (data.failed > 0) parts.push(`${data.failed} 部上传失败`);
      if (data.unverified > 0) parts.push(`${data.unverified} 部云端校验未通过`);
      const text = `本机观看记录已自动同步到红果账号：${parts.join('，') || '无需要更新的记录'}。`;
      setHongguoStatus(text);
      showToast(text);
    } catch (error) {
      const message = error.message || '自动上传本机观看记录失败，请重试';
      setHongguoStatus(message);
      showToast(message);
    } finally {
      setHongguoBusy(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (!hongguoAccount.signedIn) return;
    const accountId = String(hongguoAccount.account?.id || '');
    if (!accountId) return;
    const local = historyRef.current || [];
    if (!local.length) return;
    const signature = `${accountId}:${local.map((item) => `${item.sid}:${item.epIndex}:${item.updatedAt}`).join('|')}`;
    if (hongguoAutoUploadRef.current === signature) return;
    hongguoAutoUploadRef.current = signature;
    uploadLocalHistoryToHongguo(accountId);
  }, [hongguoAccount.signedIn, hongguoAccount.account?.id, history, uploadLocalHistoryToHongguo]);

  const toggleHongguoProgressSync = useCallback(async (enabled) => {
    if (hongguoBusy || !hongguoAccount.account?.id) return;
    setHongguoBusy(true);
    try {
      const data = await api('/api/hongguo-account/progress/sync', {
        method: 'POST',
        body: JSON.stringify({ accountId: hongguoAccount.account.id, enabled }),
      });
      hongguoSyncRef.current.clear();
      setHongguoAccount((prev) => ({ ...prev, progress: data.progress || prev.progress }));
      setHongguoStatus(enabled ? '已开启红果播放进度同步' : '已关闭红果播放进度同步');
      showToast(enabled ? '已开启红果播放进度同步' : '已关闭红果播放进度同步');
    } catch (error) {
      showToast(error.message || '设置红果进度同步失败');
    } finally {
      setHongguoBusy(false);
    }
  }, [hongguoAccount.account, hongguoBusy, showToast]);

  useEffect(() => {
    let cancelled = false;
    api('/api/account/me').then(async (data) => {
      if (cancelled || !data?.signedIn || !data.account) return;
      accountRef.current = data.account;
      setAccount(data.account);
      try {
        await syncGuestHistory();
      } catch {
        try {
          const server = await api('/api/account/history');
          if (!cancelled) applyAccountData(server);
        } catch {}
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [applyAccountData, syncGuestHistory]);

  useEffect(() => {
    refreshHongguoStatus();
    return () => {
      hongguoLoginGenRef.current += 1;
      stopHongguoPoll();
    };
  }, [refreshHongguoStatus, stopHongguoPoll]);

  useEffect(() => {
    const save = () => {
      if (!activeReel) return;
      const video = videoRefs.current.get(activeReel.key);
      if (video && video.currentTime > 2) {
        recordProgress(activeReel, video.currentTime, video.duration || 0);
      }
    };
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [activeReel, recordProgress]);

  const patchReel = useCallback((key, patch) => {
    setReels((prev) => prev.map((reel) => {
      if (reel.key !== key) return reel;
      return { ...reel, ...(typeof patch === 'function' ? patch(reel) : patch) };
    }));
  }, []);

  const syncCommentCount = useCallback((reel) => {
    if (!reel || !/^\d{6,30}$/.test(String(reel.sid || '')) || !/^\d{6,30}$/.test(String(reel.vid || ''))) return;
    if (reel.commentCount != null) return;
    const cacheKey = `${reel.sid}:${reel.vid}`;
    if (commentCountsRef.current.has(cacheKey)) {
      patchReel(reel.key, { commentCount: commentCountsRef.current.get(cacheKey) });
      return;
    }
    if (commentCountPending.current.has(cacheKey)) return;
    commentCountPending.current.add(cacheKey);
    api(`/api/comments/${reel.sid}/${reel.vid}?limit=1`)
      .then((data) => {
        if (data.total == null) return;
        const total = Number(data.total);
        if (!Number.isFinite(total) || total < 0) return;
        commentCountsRef.current.set(cacheKey, total);
        patchReel(reel.key, { commentCount: total });
      })
      .catch(() => {})
      .finally(() => {
        commentCountPending.current.delete(cacheKey);
      });
  }, [patchReel]);

  const loadSeries = useCallback((sid) => {
    if (seriesPromises.current.has(sid)) return seriesPromises.current.get(sid);
    const promise = api(`/api/series/${sid}`)
      .then((data) => {
        seriesCache.current.set(sid, data.series);
        for (const episode of data.series?.episodes || []) {
          const commentCount = Number(episode.commentCount);
          if (episode.commentCount != null && Number.isFinite(commentCount)) {
            commentCountsRef.current.set(`${sid}:${episode.vid}`, commentCount);
          }
        }
        return data.series;
      })
      .catch((error) => {
        seriesPromises.current.delete(sid);
        throw error;
      });
    seriesPromises.current.set(sid, promise);
    return promise;
  }, []);

  const loadSeasons = useCallback((sid, { fresh = false } = {}) => {
    const key = String(sid);
    const entry = seasonsCache.current.get(key);
    if (!fresh && entry && entry.expires > Date.now()) return entry.promise;
    const promise = api(`/api/seasons/${key}`).then((data) => data.seasons || []).catch(() => []);
    const next = { promise, expires: Date.now() + 300000, value: null };
    seasonsCache.current.set(key, next);
    promise.then((seasons) => {
      if (seasonsCache.current.get(key) !== next) return;
      next.value = seasons;
      if (!seasons.length) seasonsCache.current.delete(key);
    });
    return promise;
  }, []);

  const prefetchSeasons = useCallback((seasons, currentSid) => {
    for (const season of seasons || []) {
      const target = String(season.sid);
      if (!target || target === String(currentSid)) continue;
      loadSeries(target).catch(() => {});
    }
  }, [loadSeries]);

  const warmEpisode = useCallback((sid, series) => {
    const vid = series?.episodes?.[0]?.vid;
    if (!sid || !vid) return;
    const key = `${sid}_${vid}_${PLAY_MODE}`;
    if (warmedEpisodes.current.has(key)) return;
    warmedEpisodes.current.add(key);
    const title = series?.title ? `&title=${encodeURIComponent(`${series.title} 第1集`)}` : '';
    api(`/api/play/${sid}/${vid}?mode=${PLAY_MODE}${title}`, { method: 'POST' }).catch(() => {});
  }, []);

  const familySeasons = useCallback(async (reel) => {
    const seasons = await loadSeasons(reel.sid);
    if (!Array.isArray(seasons) || seasons.length === 0) return [];
    return [...seasons].sort((left, right) => (left.season || 1) - (right.season || 1));
  }, [loadSeasons]);

  const findNextSeason = useCallback(async (reel) => {
    const ordered = await familySeasons(reel);
    if (ordered.length < 2) return null;
    const index = ordered.findIndex((season) => String(season.sid) === String(reel.sid));
    if (index < 0 || index + 1 >= ordered.length) return null;
    return ordered[index + 1];
  }, [familySeasons]);

  const pollPlay = useCallback((key, sid, vid) => {
    if (pollers.current.has(key)) return;
    let failures = 0;
    const timer = setInterval(async () => {
      try {
        const data = await api(`/api/play-status/${sid}/${vid}?mode=${PLAY_MODE}`);
        failures = 0;
        patchReel(key, { play: data.play });
        if (data.play.status === 'ready' || data.play.status === 'error') {
          clearInterval(timer);
          pollers.current.delete(key);
        }
      } catch (error) {
        failures += 1;
        if (failures < 3) return;
        clearInterval(timer);
        pollers.current.delete(key);
        patchReel(key, { play: { status: 'error', error: error.message } });
      }
    }, 1300);
    pollers.current.set(key, timer);
  }, [patchReel]);

  const prepareReel = useCallback(async (key, force = false, priority = false, reelOverride = null, prefetch = false) => {
    if (!key) return;
    if (preparing.current.has(key) && !priority) return;
    const reel = reelOverride || reelsRef.current.find((item) => item.key === key);
    if (!reel) return;
    syncCommentCount(reel);
    if (!force && reel.play && ['ready', 'processing'].includes(reel.play.status)) return;
    if (!force && reel.play?.status === 'queued' && !priority) return;
    preparing.current.add(key);
    if (force || reel.play?.status === 'error') {
      patchReel(key, { play: null });
      const poller = pollers.current.get(key);
      if (poller) {
        clearInterval(poller);
        pollers.current.delete(key);
      }
    }
    try {
      let vid = reel.vid;
      let series = seriesCache.current.get(reel.sid);
      if (!vid || !series) {
        series = await loadSeries(reel.sid);
        const episode = series.episodes[reel.epIndex - 1];
        if (!episode) throw new Error('这一集不在剧集目录中');
        vid = String(episode.vid);
        patchReel(key, {
          vid,
          total: series.total,
          title: series.title || reel.title,
          cover: series.cover || reel.cover,
          description: series.description || reel.description,
        });
        syncCommentCount({ ...reel, vid });
      }
      const target = series?.episodes?.[reel.epIndex - 1];
      if (target && target.webAvailable === false) {
        patchReel(key, { play: { status: 'error', error: '该集需在官方 App 观看' } });
        return;
      }
      const priorityQuery = priority && !prefetch ? '&priority=1' : '';
      const prefetchQuery = prefetch ? '&prefetch=1' : '';
      const refreshQuery = force ? '&refresh=1' : '';
      const titleQuery = `&title=${encodeURIComponent(`${reel.title || '漫潮短剧'} 第${reel.epIndex}集`)}`;
      const data = await api(`/api/play/${reel.sid}/${vid}?mode=${PLAY_MODE}${priorityQuery}${prefetchQuery}${refreshQuery}${titleQuery}`, { method: 'POST' });
      patchReel(key, { play: data.play });
      if (data.play.status !== 'ready' && data.play.status !== 'error') {
        pollPlay(key, reel.sid, vid);
      }
    } catch (error) {
      patchReel(key, { play: { status: 'error', error: error.message } });
    } finally {
      preparing.current.delete(key);
    }
  }, [loadSeries, patchReel, pollPlay, syncCommentCount]);

  const prefetchNextEpisode = useCallback(async (reel) => {
    if (!reel?.sid || !reel.total) return;
    const seasonEnded = reel.epIndex >= reel.total;
    const nextKey = seasonEnded ? `${reel.sid}:season-next` : `${reel.sid}:${reel.epIndex + 1}`;
    if (!seasonEnded) {
      const existing = reelsRef.current.find((item) => item.key === nextKey);
      if (existing) {
        nextReelKeyRef.current.set(reel.key, nextKey);
        syncCommentCount(existing);
        if (!existing.play || !['ready', 'processing', 'queued'].includes(existing.play.status)) prepareReel(nextKey, false, false, existing, true);
        return;
      }
    }
    if (prefetching.current.has(nextKey)) return;
    prefetching.current.add(nextKey);
    try {
      if (seasonEnded) {
        const nextSeason = await findNextSeason(reel);
        if (!nextSeason) return;
        const nextSid = String(nextSeason.sid);
        const seasonKey = `${nextSid}:1`;
        const existingSeason = reelsRef.current.find((item) => item.key === seasonKey);
        if (existingSeason) {
          nextReelKeyRef.current.set(reel.key, seasonKey);
          syncCommentCount(existingSeason);
          if (!existingSeason.play || !['ready', 'processing', 'queued'].includes(existingSeason.play.status)) prepareReel(seasonKey, false, false, existingSeason, true);
          return;
        }
        const nextSeries = seriesCache.current.get(nextSid) || await loadSeries(nextSid);
        if (!nextSeries?.episodes?.length) return;
        const nextReel = makeSeriesReel(nextSid, nextSeries, 1, reel);
        setReels((prev) => {
          if (prev.some((item) => item.key === seasonKey)) return prev;
          const at = prev.findIndex((item) => item.key === reel.key);
          if (at < 0) return prev;
          const copy = prev.slice();
          copy.splice(at + 1, 0, nextReel);
          return copy;
        });
        nextReelKeyRef.current.set(reel.key, seasonKey);
        prepareReel(seasonKey, false, false, nextReel, true);
        return;
      }
      const nextEp = reel.epIndex + 1;
      let series = seriesCache.current.get(String(reel.sid));
      if (!series) series = await loadSeries(String(reel.sid));
      if (!series?.episodes?.[nextEp - 1]) return;
      if (series.episodes[nextEp - 1].webAvailable === false) return;
      const nextReel = makeSeriesReel(reel.sid, series, nextEp, reel);
      setReels((prev) => {
        if (prev.some((item) => item.key === nextKey)) return prev;
        const at = prev.findIndex((item) => item.key === reel.key);
        if (at < 0) return prev;
        const copy = prev.slice();
        copy.splice(at + 1, 0, nextReel);
        return copy;
      });
      nextReelKeyRef.current.set(reel.key, nextKey);
      prepareReel(nextKey, false, false, nextReel, true);
    } catch {
      // 下一集信息暂不可用时保留原逻辑，结束时再插入
    } finally {
      prefetching.current.delete(nextKey);
    }
  }, [findNextSeason, loadSeries, prepareReel, syncCommentCount]);

  const retryReel = useCallback((item) => {
    autoRetriedRef.current.delete(`${item.key}:${item.vid || ''}`);
    if (PLAY_MODE === 'direct') PLAY_MODE = 'transcode';
    prepareReel(item.key, true, true);
  }, [prepareReel]);

  const loadFeed = useCallback(async (reset) => {
    setFeedLoading(true);
    setFeedError('');
    const navSeqAtStart = openEpisodeSeqRef.current;
    try {
      const page = reset ? 1 : feedPage + 1;
      const data = await api(`/api/feed?category=${encodeURIComponent(category)}&page=${page}`);
      const incoming = (data.results || []).map(makeSeedReel);
      const keepExisting = reset && openEpisodeSeqRef.current !== navSeqAtStart;
      setReels((prev) => {
        if (reset && !keepExisting) return incoming;
        const known = new Set(prev.map((reel) => reel.key));
        return [...prev, ...incoming.filter((reel) => !known.has(reel.key))];
      });
      setFeedPage(page);
      setHasMore(data.hasMore === true);
      if (reset && !keepExisting) {
        setActiveIndex(0);
        requestAnimationFrame(() => {
          containerRef.current?.scrollTo({ top: 0 });
        });
      }
    } catch (error) {
      setFeedError(error.message);
    } finally {
      setFeedLoading(false);
    }
  }, [category, feedPage]);

  const fetchBrowsePage = useCallback(async (categoryId, page, genre) => {
    try {
      const params = new URLSearchParams({ category: categoryId, page: String(page) });
      if (genre) params.set('genre', genre);
      const data = await api(`/api/feed?${params.toString()}`);
      setBrowse((prev) => {
        if (!prev || prev.category !== categoryId || prev.genre !== genre) return prev;
        const known = new Set(prev.items.map((item) => item.sid));
        const incoming = (data.results || []).filter((item) => !known.has(item.sid));
        return {
          ...prev,
          items: page === 1 ? data.results || [] : [...prev.items, ...incoming],
          page,
          hasMore: data.hasMore === true,
          genres: data.genres?.length ? data.genres : prev.genres,
          loading: false,
          error: '',
        };
      });
    } catch (error) {
      setBrowse((prev) => (prev ? { ...prev, loading: false, error: error.message } : prev));
    }
  }, []);

  const openBrowse = useCallback((categoryId) => {
    const label = CATEGORIES.find((item) => item.id === categoryId)?.label || '短剧';
    setHistoryOpen(false);
    setSearchOpen(false);
    setSeriesSheet(null);
    setCategory(categoryId);
    setBrowse({ category: categoryId, label, items: [], page: 0, hasMore: true, loading: true, error: '', genres: [], genre: '' });
    fetchBrowsePage(categoryId, 1, '');
  }, [fetchBrowsePage]);

  const chooseGenre = useCallback((genre) => {
    setBrowse((prev) => (prev ? { ...prev, genre, items: [], page: 0, hasMore: true, loading: true, error: '' } : prev));
    if (browse) fetchBrowsePage(browse.category, 1, genre);
  }, [browse, fetchBrowsePage]);

  useEffect(() => {
    if (!browse || browse.loading || !browse.hasMore) return undefined;
    const element = browseScrollRef.current;
    if (!element) return undefined;
    if (element.scrollHeight > element.clientHeight + 40) return undefined;
    const timer = setTimeout(() => {
      setBrowse((prev) => (prev && !prev.loading && prev.hasMore ? { ...prev, loading: true } : prev));
      fetchBrowsePage(browse.category, browse.page + 1, browse.genre);
    }, 120);
    return () => clearTimeout(timer);
  }, [browse, fetchBrowsePage]);

  const handleBrowseScroll = useCallback((event) => {
    const element = event.currentTarget;
    if (!browse || browse.loading || !browse.hasMore) return;
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - 420) {
      setBrowse((prev) => (prev ? { ...prev, loading: true } : prev));
      fetchBrowsePage(browse.category, browse.page + 1, browse.genre);
    }
  }, [browse, fetchBrowsePage]);

  useEffect(() => {
    if (standaloneRef.current) return;
    loadFeed(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category]);

  useEffect(() => {
    if (standaloneRef.current) return;
    fetchBrowsePage(CATEGORIES[0].id, 1, '');
  }, [fetchBrowsePage]);

  const isSuspended = !!browse || searchOpen || historyOpen || (!!seriesSheet && seriesSheet.suspendBackground === true);

  useEffect(() => {
    if (activeKey && !isSuspended) prepareReel(activeKey, false, true);
  }, [activeKey, isSuspended, prepareReel]);

  useEffect(() => {
    if (!activeKey || isSuspended) return undefined;
    const stamp = `${activeKey}:${activeVid || ''}`;
    if (activePlayStatus !== 'error') {
      if (activePlayStatus === 'ready') autoRetriedRef.current.delete(stamp);
      return undefined;
    }
    if (LOCKED_PLAY_ERROR_RE.test(String(activePlayError || ''))) return undefined;
    const attempts = autoRetriedRef.current.get(stamp) || 0;
    if (attempts >= AUTO_RETRY_PLAY_DELAYS.length) return undefined;
    autoRetriedRef.current.set(stamp, attempts + 1);
    const timer = window.setTimeout(() => prepareReel(activeKey, true, true), AUTO_RETRY_PLAY_DELAYS[attempts]);
    return () => window.clearTimeout(timer);
  }, [activeKey, activePlayStatus, activePlayError, activeVid, isSuspended, prepareReel]);

  useEffect(() => {
    if (!activeKey || isSuspended) return;
    if (activePlayStatus !== 'ready' && activePlayStatus !== 'processing') return;
    const current = reelsRef.current.find((item) => item.key === activeKey);
    if (current) prefetchNextEpisode(current);
  }, [activeKey, activePlayStatus, isSuspended, prefetchNextEpisode]);

  useEffect(() => {
    if (!activeKey || isSuspended) return undefined;
    if (activePlayStatus !== 'ready' && activePlayStatus !== 'processing') return undefined;
    const current = reelsRef.current.find((item) => item.key === activeKey);
    if (!current || current.epIndex >= current.total) return undefined;
    if (activeNextReel) {
      prefetchRetriesRef.current.delete(`prefetch:${activeKey}`);
      return undefined;
    }
    const series = seriesCache.current.get(String(current.sid));
    const target = series?.episodes?.[current.epIndex];
    if (target && target.webAvailable === false) return undefined;
    const retryKey = `prefetch:${activeKey}`;
    const attempts = prefetchRetriesRef.current.get(retryKey) || 0;
    if (attempts >= AUTO_RETRY_PLAY_DELAYS.length) return undefined;
    prefetchRetriesRef.current.set(retryKey, attempts + 1);
    const timer = window.setTimeout(() => prefetchNextEpisode(current), AUTO_RETRY_PLAY_DELAYS[attempts]);
    return () => window.clearTimeout(timer);
  }, [activeKey, activePlayStatus, activeNextReel, isSuspended, prefetchNextEpisode]);

  useEffect(() => {
    if (!activeKey || !activeNextKey || isSuspended) return undefined;
    const stamp = `${activeNextKey}:${activeNextVid || ''}`;
    if (activeNextPlayStatus !== 'error') {
      if (activeNextPlayStatus === 'ready') prefetchRetriesRef.current.delete(stamp);
      return undefined;
    }
    if (LOCKED_PLAY_ERROR_RE.test(String(activeNextPlayError || ''))) return undefined;
    const attempts = prefetchRetriesRef.current.get(stamp) || 0;
    if (attempts >= AUTO_RETRY_PLAY_DELAYS.length) return undefined;
    prefetchRetriesRef.current.set(stamp, attempts + 1);
    const timer = window.setTimeout(() => prepareReel(activeNextKey, true, false, null, true), AUTO_RETRY_PLAY_DELAYS[attempts]);
    return () => window.clearTimeout(timer);
  }, [activeKey, activeNextKey, activeNextPlayStatus, activeNextPlayError, activeNextVid, isSuspended, prepareReel]);

  useEffect(() => {
    const previous = previousActiveReelRef.current;
    previousActiveReelRef.current = activeReel || null;
    if (!previous || !activeReel || previous.key === activeReel.key) return;
    if (!previous.sid || !previous.vid) return;
    // 切到下一集后只取消本设备上一集的任务；其他设备仍需要的任务由服务端保留。
    api(`/api/play/cancel?sid=${previous.sid}&vid=${previous.vid}&mode=${PLAY_MODE}`, { method: 'POST' }).catch(() => {});
    const previousNextKey = nextReelKeyRef.current.get(previous.key);
    if (previousNextKey && previousNextKey !== activeReel.key) {
      const previousNext = reelsRef.current.find((item) => item.key === previousNextKey);
      if (previousNext?.sid && previousNext?.vid) {
        api(`/api/play/cancel?sid=${previousNext.sid}&vid=${previousNext.vid}&mode=${PLAY_MODE}`, { method: 'POST' }).catch(() => {});
      }
    }
  }, [activeKey, activeReel]);

  useEffect(() => {
    const sid = activeReel?.sid ? String(activeReel.sid) : '';
    if (!sid || isSuspended || warmedSeasons.current.has(sid)) return;
    warmedSeasons.current.add(sid);
    loadSeasons(sid).then((seasons) => {
      if (!Array.isArray(seasons) || seasons.length < 2) return;
      prefetchSeasons(seasons, sid);
    }).catch(() => {});
  }, [activeKey, isSuspended, activeReel?.sid, loadSeasons, prefetchSeasons]);

  useEffect(() => {
    const sid = activeReel?.sid ? String(activeReel.sid) : '';
    if (!sid || isSuspended) {
      setActiveSeasons([]);
      return undefined;
    }
    let cancelled = false;
    const cached = seasonsCache.current.get(sid);
    const stale = cached && Array.isArray(cached.value) && cached.value.length <= 1;
    loadSeasons(sid, { fresh: stale }).then((seasons) => {
      if (cancelled) return;
      const ordered = Array.isArray(seasons) ? [...seasons].sort((left, right) => (left.season || 1) - (right.season || 1)) : [];
      setActiveSeasons(ordered);
    }).catch(() => {
      if (!cancelled) setActiveSeasons([]);
    });
    return () => { cancelled = true; };
  }, [activeKey, isSuspended, activeReel?.sid, loadSeasons]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return undefined;
    let lock = null;
    let disposed = false;
    const acquire = async () => {
      if (disposed || isSuspended || lock || document.visibilityState !== 'visible') return;
      try {
        const granted = await navigator.wakeLock.request('screen');
        if (disposed || isSuspended) {
          granted.release().catch(() => {});
          return;
        }
        lock = granted;
        granted.addEventListener('release', () => {
          if (lock === granted) lock = null;
        });
      } catch {
        // 部分浏览器需要用户手势或前台条件，失败时不影响播放
      }
    };
    const release = () => {
      const current = lock;
      lock = null;
      current?.release().catch(() => {});
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') acquire();
    };
    if (isSuspended) release();
    else acquire();
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('pointerdown', acquire);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerdown', acquire);
      release();
    };
  }, [isSuspended]);

  useEffect(() => {
    if (activeIndex >= reels.length - 2 && reels.length > 0 && hasMore && !feedLoading) {
      loadFeed(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, reels.length, hasMore, feedLoading]);

  useEffect(() => () => {
    pollers.current.forEach((timer) => clearInterval(timer));
    pollers.current.clear();
    if (feedAnimRef.current) cancelAnimationFrame(feedAnimRef.current);
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const closeOverlays = useCallback(() => {
    setBrowse(null);
    setSearchOpen(false);
    setHistoryOpen(false);
    setSeriesSheet(null);
  }, []);

  const jumpToIndex = useCallback((index) => {
    if (index < 0) return;
    if (feedAnimRef.current) {
      cancelAnimationFrame(feedAnimRef.current);
      feedAnimRef.current = 0;
    }
    let attempts = 0;
    const finish = (container) => {
      container.classList.remove('feed-transitioning');
      programmaticJumpRef.current = performance.now() + 260;
    };
    const enforce = (container, remaining) => {
      const height = container.clientHeight || 1;
      const target = index * height;
      container.scrollTop = target;
      if (remaining <= 0) {
        finish(container);
        return;
      }
      requestAnimationFrame(() => {
        const current = containerRef.current;
        if (!current) return;
        const currentHeight = current.clientHeight || 1;
        const currentTarget = index * currentHeight;
        if (Math.abs(current.scrollTop - currentTarget) <= 2) {
          finish(current);
          return;
        }
        enforce(current, remaining - 1);
      });
    };
    const apply = () => {
      const container = containerRef.current;
      if (!container) {
        if (attempts < 30) {
          attempts += 1;
          requestAnimationFrame(apply);
        }
        return;
      }
      const height = container.clientHeight || 1;
      const target = index * height;
      if (container.scrollHeight < target + height - 2 && attempts < 30) {
        attempts += 1;
        requestAnimationFrame(apply);
        return;
      }
      container.classList.add('feed-transitioning');
      programmaticJumpRef.current = performance.now() + 900;
      activeIndexRef.current = index;
      setActiveIndex((prev) => (prev === index ? prev : index));
      enforce(container, 4);
    };
    apply();
  }, []);

  const scrollToIndex = useCallback((index) => {
    const container = containerRef.current;
    if (!container) return;
    if (feedAnimRef.current) {
      cancelAnimationFrame(feedAnimRef.current);
      feedAnimRef.current = 0;
    }
    const height = container.clientHeight || 1;
    const targetTop = Math.max(0, index) * height;
    const startTop = container.scrollTop;
    const distance = targetTop - startTop;
    const commitActive = () => {
      activeIndexRef.current = index;
      setActiveIndex((prev) => (prev === index ? prev : index));
    };
    const reduceMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || Math.abs(distance) < 2) {
      container.classList.remove('feed-transitioning');
      programmaticJumpRef.current = performance.now() + 300;
      container.scrollTop = targetTop;
      commitActive();
      return;
    }
    const duration = 340;
    const startedAt = performance.now();
    programmaticJumpRef.current = startedAt + duration + 180;
    container.classList.add('feed-transitioning');
    commitActive();
    const easeOut = (t) => 1 - Math.pow(1 - t, 3);
    const step = (now) => {
      const progress = Math.min(1, Math.max(0, (now - startedAt) / duration));
      container.scrollTop = startTop + distance * easeOut(progress);
      if (progress < 1) {
        feedAnimRef.current = requestAnimationFrame(step);
        return;
      }
      feedAnimRef.current = 0;
      container.scrollTop = targetTop;
      container.classList.remove('feed-transitioning');
      programmaticJumpRef.current = performance.now() + 120;
      commitActive();
    };
    feedAnimRef.current = requestAnimationFrame(step);
  }, []);

  const insertReel = useCallback((reel) => {
    const current = reelsRef.current;
    const existingIndex = current.findIndex((item) => item.key === reel.key);
    if (existingIndex >= 0) {
      if (reel.commentCount != null && current[existingIndex].commentCount !== reel.commentCount) {
        patchReel(reel.key, { commentCount: reel.commentCount });
      }
      pendingReelJumpRef.current = '';
      jumpToIndex(existingIndex);
      return;
    }
    const insertAt = Math.min(current.length, activeIndexRef.current + 1);
    pendingReelJumpRef.current = reel.key;
    setReels((prev) => {
      if (prev.some((item) => item.key === reel.key)) return prev;
      const copy = prev.slice();
      copy.splice(insertAt, 0, reel);
      return copy;
    });
  }, [jumpToIndex, patchReel]);

  useEffect(() => {
    const pendingKey = pendingReelJumpRef.current;
    if (!pendingKey) return;
    const index = reels.findIndex((item) => item.key === pendingKey);
    pendingReelJumpRef.current = '';
    if (index < 0) return;
    requestAnimationFrame(() => jumpToIndex(index));
  }, [reels, jumpToIndex]);

  const openEpisode = useCallback(async (sid, epIndex, fallback = {}) => {
    const seq = ++openEpisodeSeqRef.current;
    closeOverlays();
    let series = seriesCache.current.get(sid);
    if (!series) {
      try {
        series = await loadSeries(sid);
      } catch (error) {
        if (seq === openEpisodeSeqRef.current) showToast(error.message);
        return;
      }
      if (seq !== openEpisodeSeqRef.current) return;
    }
    const reel = makeSeriesReel(sid, series, epIndex, fallback);
    insertReel(reel);
  }, [closeOverlays, insertReel, loadSeries, showToast]);

  const resumeFromHistory = useCallback((item) => {
    setHistoryOpen(false);
    setBrowse(null);
    setSearchOpen(false);
    setSeriesSheet(null);
    setCommentsSheet(null);
    openEpisode(item.sid, item.epIndex, {
      title: item.title,
      cover: item.cover,
      total: item.total,
    });
  }, [openEpisode]);

  const openItemReel = useCallback((item) => {
    openEpisodeSeqRef.current += 1;
    closeOverlays();
    const reel = makeSeriesReel(item.sid, null, 1, {
      title: item.title,
      cover: item.cover,
      description: item.description,
      tags: item.tags,
      total: item.episodes,
    });
    insertReel(reel);
  }, [closeOverlays, insertReel]);

  const openSeries = useCallback(async (reel) => {
    const sid = reel.sid;
    const localSeasons = activeReel && String(activeReel.sid) === String(sid) ? activeSeasons : [];
    setSeriesSheet({ sid, series: seriesCache.current.get(sid) || null, loading: true, seasons: localSeasons, suspendBackground: false });
    loadSeasons(sid, { fresh: true }).then((seasons) => {
      setSeriesSheet((sheet) => (sheet && sheet.sid === sid && seasons.length ? { ...sheet, seasons: mergeSeasons(sheet.seasons, seasons) } : sheet));
      prefetchSeasons(seasons, sid);
    });
    try {
      const series = await loadSeries(sid);
      setSeriesSheet((sheet) => (sheet && sheet.sid === sid ? { ...sheet, series, loading: false } : sheet));
    } catch (error) {
      setSeriesSheet((sheet) => (sheet && sheet.sid === sid ? { ...sheet, series: null, loading: false, error: error.message } : sheet));
    }
  }, [activeReel, activeSeasons, loadSeries, loadSeasons, prefetchSeasons]);

  const openCollectionCard = useCallback(async (entry) => {
    const sid = String(entry.sid);
    const localSeasons = (entry.seasons || []).map((item) => ({
      sid: String(item.sid),
      title: item.title,
      season: item.season || 1,
      total: Number(item.episodes ?? item.total) || 0,
      cover: item.cover || '',
    }));
    setBrowse(null);
    setSearchOpen(false);
    setSeriesSheet({ sid, series: seriesCache.current.get(sid) || null, loading: true, seasons: localSeasons, suspendBackground: true });
    loadSeasons(sid, { fresh: true }).then((seasons) => {
      setSeriesSheet((sheet) => (sheet && sheet.sid === sid && seasons.length ? { ...sheet, seasons: mergeSeasons(sheet.seasons, seasons) } : sheet));
      prefetchSeasons(seasons, sid);
    });
    try {
      const series = await loadSeries(sid);
      setSeriesSheet((sheet) => (sheet && sheet.sid === sid ? { ...sheet, series, loading: false } : sheet));
      warmEpisode(sid, series);
    } catch (error) {
      setSeriesSheet((sheet) => (sheet && sheet.sid === sid ? { ...sheet, series: null, loading: false, error: error.message } : sheet));
    }
  }, [loadSeries, loadSeasons, prefetchSeasons, warmEpisode]);

  const switchSheetSeason = useCallback(async (sid) => {
    const target = String(sid);
    setSeriesSheet((sheet) => (sheet ? { ...sheet, sid: target, series: seriesCache.current.get(target) || null, loading: true, error: '' } : sheet));
    try {
      const series = await loadSeries(target);
      setSeriesSheet((sheet) => (sheet && sheet.sid === target ? { ...sheet, series, loading: false } : sheet));
      warmEpisode(target, series);
    } catch (error) {
      setSeriesSheet((sheet) => (sheet && sheet.sid === target ? { ...sheet, series: null, loading: false, error: error.message } : sheet));
    }
  }, [loadSeries, warmEpisode]);

  const releaseEndedCaches = useCallback(async () => {
    if (!endedReels.current.size) return;
    const activeKey = reelsRef.current[activeIndexRef.current]?.key;
    for (const key of [...endedReels.current]) {
      if (key === activeKey) continue;
      const reel = reelsRef.current.find((item) => item.key === key);
      endedReels.current.delete(key);
      if (!reel?.sid || !reel?.vid) continue;
      try {
        const data = await api(`/api/cache/release?sid=${reel.sid}&vid=${reel.vid}&mode=${PLAY_MODE}`, { method: 'POST' });
        if (data?.released) patchReel(key, { play: null });
        else endedReels.current.add(key);
      } catch {
        // 释放失败时按下次切集再尝试
      }
    }
  }, [patchReel]);

  const handleEnded = useCallback(async (reel) => {
    endedReels.current.add(reel.key);
    const list = reelsRef.current;
    // 预取已完成时直接瞬时切到下一集并起播，避免滚动动画和等待取源造成断档。
    const preparedKey = nextReelKeyRef.current.get(reel.key);
    const preparedIndex = preparedKey ? list.findIndex((item) => item.key === preparedKey) : -1;
    if (preparedIndex >= 0) {
      const prepared = list[preparedIndex];
      if (!prepared?.play || prepared.play.status === 'error') {
        prepareReel(preparedKey, prepared?.play?.status === 'error', true, prepared);
      }
      primePlayback(preparedKey, reel.key);
      scrollToIndex(preparedIndex);
      setTimeout(() => { releaseEndedCaches(); }, 1500);
      return;
    }
    if (reel.epIndex < reel.total && seriesCache.current.get(String(reel.sid))?.episodes?.[reel.epIndex]?.webAvailable === false) {
      showToast('后续分集请在官方 App 观看');
    } else if (reel.epIndex < reel.total) {
      const nextKey = `${reel.sid}:${reel.epIndex + 1}`;
      const nextIndex = list.findIndex((item) => item.key === nextKey);
      if (nextIndex >= 0) {
        const nextReel = list[nextIndex];
        if (!nextReel?.play || nextReel.play.status === 'error') {
          prepareReel(nextKey, nextReel?.play?.status === 'error', true, nextReel);
        }
        primePlayback(nextKey, reel.key);
        scrollToIndex(nextIndex);
      } else openEpisode(reel.sid, reel.epIndex + 1, reel);
    } else {
      const ordered = await familySeasons(reel);
      const currentIdx = ordered.findIndex((season) => String(season.sid) === String(reel.sid));
      const nextSeason = currentIdx >= 0 && currentIdx + 1 < ordered.length ? ordered[currentIdx + 1] : null;
      if (nextSeason) {
        openEpisode(String(nextSeason.sid), 1, reel);
      } else {
        showToast('本剧已播放完毕');
      }
    }
    setTimeout(() => { releaseEndedCaches(); }, 1500);
  }, [familySeasons, openEpisode, prepareReel, primePlayback, releaseEndedCaches, scrollToIndex, showToast]);

  const handleNextEpisode = useCallback((reel) => {
    if (reel.epIndex >= reel.total) return;
    if (seriesCache.current.get(String(reel.sid))?.episodes?.[reel.epIndex]?.webAvailable === false) {
      showToast('后续分集请在官方 App 观看');
      return;
    }
    const nextKey = nextReelKeyRef.current.get(reel.key) || `${reel.sid}:${reel.epIndex + 1}`;
    const nextIndex = reelsRef.current.findIndex((item) => item.key === nextKey);
    if (nextIndex >= 0) {
      const nextReel = reelsRef.current[nextIndex];
      if (!nextReel?.play || nextReel.play.status === 'error') {
        prepareReel(nextKey, nextReel?.play?.status === 'error', true, nextReel);
      }
      primePlayback(nextKey, reel.key);
      scrollToIndex(nextIndex);
      return;
    }
    primePlayback(nextKey, reel.key);
    openEpisode(reel.sid, reel.epIndex + 1, reel);
  }, [openEpisode, prepareReel, primePlayback, scrollToIndex, showToast]);

  const toggleLike = useCallback((reel) => {
    setLikes((prev) => {
      const next = new Set(prev);
      if (next.has(reel.key)) next.delete(reel.key);
      else next.add(reel.key);
      try {
        localStorage.setItem('hg-likes', JSON.stringify([...next]));
      } catch {}
      return next;
    });
  }, []);

  const handleShare = useCallback(async (reel) => {
    const title = reel?.sid
      ? `${reel.title || '漫潮短剧'} 第${reel.epIndex}集`
      : '漫潮短剧';
    const desc = String(reel?.description || '').trim().slice(0, 60);
    let text = desc ? `${title}｜${desc}` : `${title} · 漫潮短剧`;
    let url = location.href;
    if (reel?.sid) {
      const params = new URLSearchParams();
      params.set('sid', reel.sid);
      params.set('ep', String(reel.epIndex || 1));
      if (reel.title) params.set('title', reel.title);
      if (reel.cover) params.set('cover', reel.cover);
      if (desc) params.set('desc', desc);
      params.set('share', '1');
      url = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    }
    try {
      if (navigator.share) {
        const payload = { title, text };
        if (!/https?:\/\//i.test(text)) payload.url = url;
        await navigator.share(payload);
        return;
      }
      const copyText = /https?:\/\//i.test(text) ? text : `${text} ${url}`;
      await navigator.clipboard.writeText(copyText);
      showToast('分享链接已复制');
    } catch {
      showToast('分享已取消');
    }
  }, [showToast]);

  const openComments = useCallback((reel) => {
    const stored = readStore(`hg-comments:${reel.key}`, []);
    setCommentsSheet({
      reel, comments: stored, draft: '', loading: true, loadingMore: false,
      notice: '', total: null, cursor: null, hasMore: false,
    });
    if (!/^\d{6,30}$/.test(String(reel.vid || ''))) {
      setCommentsSheet((sheet) => (sheet && sheet.reel.key === reel.key ? { ...sheet, loading: false } : sheet));
      return;
    }
    api(`/api/comments/${reel.sid}/${reel.vid}?limit=30`)
      .then((data) => {
        const remote = mapRemoteComments(data.comments);
        const total = data.total == null ? null : Number(data.total);
        const validTotal = Number.isFinite(total) && total >= 0 ? total : null;
        const nextCursor = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
        const hasMore = data.hasMore === true && nextCursor != null;
        if (validTotal != null) {
          commentCountsRef.current.set(`${reel.sid}:${reel.vid}`, validTotal);
          patchReel(reel.key, { commentCount: validTotal });
        }
        setCommentsSheet((sheet) => {
          if (!sheet || sheet.reel.key !== reel.key) return sheet;
          const locals = readStore(`hg-comments:${reel.key}`, []);
          return {
            ...sheet, loading: false, loadingMore: false, comments: [...locals, ...remote],
            notice: data.notice || '', total: validTotal ?? remote.length, cursor: nextCursor, hasMore,
          };
        });
      })
      .catch(() => {
        setCommentsSheet((sheet) => (sheet && sheet.reel.key === reel.key ? { ...sheet, loading: false, loadingMore: false } : sheet));
      });
  }, [patchReel]);

  const loadMoreComments = useCallback(() => {
    const sheet = commentsSheet;
    if (!sheet || sheet.loadingMore || !sheet.hasMore || !sheet.cursor) return;
    const { reel, cursor } = sheet;
    setCommentsSheet((current) => (current && current.reel.key === reel.key ? { ...current, loadingMore: true } : current));
    api(`/api/comments/${reel.sid}/${reel.vid}?limit=30&cursor=${encodeURIComponent(cursor)}`)
      .then((data) => {
        const remote = mapRemoteComments(data.comments);
        const total = data.total == null ? null : Number(data.total);
        const validTotal = Number.isFinite(total) && total >= 0 ? total : null;
        const nextCursor = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
        const hasMore = data.hasMore === true && nextCursor != null;
        setCommentsSheet((current) => {
          if (!current || current.reel.key !== reel.key) return current;
          const seen = new Set(current.comments.map((item) => item.id));
          return {
            ...current,
            loadingMore: false,
            comments: [...current.comments, ...remote.filter((item) => !seen.has(item.id))],
            total: validTotal ?? current.total,
            cursor: nextCursor,
            hasMore,
            notice: data.notice || current.notice,
          };
        });
      })
      .catch(() => {
        setCommentsSheet((current) => (current && current.reel.key === reel.key ? { ...current, loadingMore: false } : current));
      });
  }, [commentsSheet]);
  loadMoreCommentsRef.current = loadMoreComments;

  const handleCommentsScroll = useCallback((event) => {
    const element = event.currentTarget;
    if (element.scrollHeight - element.scrollTop - element.clientHeight > 120) return;
    loadMoreComments();
  }, [loadMoreComments]);

  useEffect(() => {
    if (!commentsSheet || commentsSheet.loading || commentsSheet.loadingMore || !commentsSheet.hasMore || !commentsSheet.cursor) return;
    const element = commentsListRef.current;
    if (!element) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight > 120) return;
    loadMoreCommentsRef.current?.();
  }, [commentsSheet?.reel.key, commentsSheet?.comments?.length, commentsSheet?.loading, commentsSheet?.loadingMore, commentsSheet?.hasMore, commentsSheet?.cursor]);

  const sendComment = useCallback(() => {
    setCommentsSheet((sheet) => {
      if (!sheet) return sheet;
      const text = sheet.draft.trim();
      if (!text) return sheet;
      const comment = { id: `${Date.now()}`, text, author: '我', time: new Date().toLocaleString('zh-CN', { hour12: false }).slice(0, 16) };
      const comments = [comment, ...sheet.comments];
      try {
        localStorage.setItem(`hg-comments:${sheet.reel.key}`, JSON.stringify(comments.filter((item) => !String(item.id).startsWith('r:'))));
      } catch {}
      return { ...sheet, comments, draft: '', total: sheet.total != null ? sheet.total + 1 : sheet.total };
    });
  }, []);

  const fetchSearchResults = useCallback(async (keyword, page = 1, append = false) => {
    const kw = String(keyword || '').trim();
    if (!kw) return;
    const requestId = searchSeqRef.current + 1;
    searchSeqRef.current = requestId;
    setSearchSuggestions([]);
    if (append) setSearchLoadingMore(true);
    else {
      setSearchLoading(true);
      setSearchError('');
      setSearchKeyword(kw);
      setSearchAutoFillDone(false);
      searchAutoFillRef.current = { keyword: kw, count: 0 };
    }
    try {
      const data = await api(`/api/search?q=${encodeURIComponent(kw)}&page=${page}`);
      if (searchSeqRef.current !== requestId) return;
      const incoming = data.results || [];
      setSearchResults((prev) => {
        if (!append) return incoming;
        const seen = new Set(prev.map((item) => item.sid));
        return [...prev, ...incoming.filter((item) => !seen.has(item.sid))];
      });
      setSearchPage(Number(data.page) || page);
      setSearchHasMore(data.hasMore === true);
      if (!append) {
        setSearchHistory((prev) => {
          const next = [kw, ...prev.filter((item) => item !== kw)].slice(0, 12);
          writeStore('hg-search-history', next);
          return next;
        });
        requestAnimationFrame(() => {
          searchBodyRef.current?.scrollTo({ top: 0 });
        });
      }
    } catch (error) {
      if (searchSeqRef.current !== requestId) return;
      if (!append) {
        setSearchError(error.message);
        setSearchResults([]);
      }
    } finally {
      if (searchSeqRef.current !== requestId) return;
      if (append) setSearchLoadingMore(false);
      else setSearchLoading(false);
    }
  }, []);

  const selectSearchSuggestion = useCallback((item) => {
    if (!item) return;
    if (/^\d{6,30}$/.test(String(item.seriesId || ''))) {
      setSearchSuggestions([]);
      openEpisode(String(item.seriesId), 1, {
        title: item.text || '',
        cover: item.cover || '',
      });
      return;
    }
    const keyword = String(item.text || '').trim();
    if (!keyword) return;
    setSearchQuery(keyword);
    fetchSearchResults(keyword, 1, false);
  }, [fetchSearchResults, openEpisode]);

  useEffect(() => {
    if (!searchOpen) {
      setSearchSuggestions([]);
      return;
    }
    const keyword = searchQuery.trim();
    const seq = searchSuggestSeqRef.current + 1;
    searchSuggestSeqRef.current = seq;
    if (!keyword || keyword === searchKeyword || isShareLikeInput(keyword)) {
      setSearchSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      api(`/api/search/suggest?q=${encodeURIComponent(keyword)}`)
        .then((data) => {
          if (searchSuggestSeqRef.current !== seq) return;
          setSearchSuggestions(Array.isArray(data.items) ? data.items.slice(0, 8) : []);
        })
        .catch(() => {
          if (searchSuggestSeqRef.current === seq) setSearchSuggestions([]);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [searchOpen, searchQuery, searchKeyword]);

  const switchPlayerSeason = useCallback((season) => {
    const targetSid = String(season?.sid || '');
    if (!targetSid || targetSid === String(activeReel?.sid || '')) return;
    openEpisode(targetSid, 1, {
      title: season.title || '',
      cover: season.cover || '',
      total: Number(season.total) || 0,
    });
  }, [activeReel?.sid, openEpisode]);

  useEffect(() => {
    if (!searchOpen || !searchResults.length) return undefined;
    const matched = searchResults.filter((item) => (
      /^\d{6,30}$/.test(String(item.sid || '')) && metricTitleRelevance(item, searchKeyword) <= 1
    ));
    if (matched.length < 2) return undefined;
    const targets = matched.filter((item) => (
      !formatSearchRating(item.rating)
      && !formatSearchHeat(item)
      && !searchMetricsAttemptedRef.current.has(String(item.sid))
    )).slice(0, 8);
    if (!targets.length) return undefined;
    const version = ++searchMetricsSeqRef.current;
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length && version === searchMetricsSeqRef.current) {
        const item = targets[cursor];
        cursor += 1;
        const sid = String(item.sid);
        if (searchMetricsAttemptedRef.current.has(sid)) continue;
        searchMetricsAttemptedRef.current.add(sid);
        try {
          const data = await api(`/api/details/${sid}`);
          if (version !== searchMetricsSeqRef.current || !data?.success) continue;
          const patch = {};
          if (formatSearchRating(data.rating)) patch.rating = data.rating;
          if (Number.isFinite(Number(data.like_count)) && Number(data.like_count) > 0) patch.like_count = Number(data.like_count);
          if (Number.isFinite(Number(data.favorite_count)) && Number(data.favorite_count) > 0) patch.favorite_count = Number(data.favorite_count);
          if (Object.keys(patch).length) {
            setSearchMetrics((prev) => ({ ...prev, [sid]: { ...(prev[sid] || {}), ...patch } }));
          }
        } catch {
          // 单个详情失败不影响其余搜索结果
        }
      }
    };
    const concurrency = Math.min(2, targets.length);
    for (let i = 0; i < concurrency; i += 1) void worker();
    return () => { searchMetricsSeqRef.current += 1; };
  }, [searchOpen, searchKeyword, searchResults]);

  const openSearch = useCallback(() => {
    searchSeqRef.current += 1;
    searchSuggestSeqRef.current += 1;
    searchMetricsSeqRef.current += 1;
    searchMetricsAttemptedRef.current = new Set();
    setSearchMetrics({});
    setSearchQuery('');
    setSearchSuggestions([]);
    setSearchResults([]);
    setSearchError('');
    setSearchKeyword('');
    setSearchPage(1);
    setSearchHasMore(false);
    setSearchAutoFillDone(false);
    setSearchLoading(false);
    setSearchLoadingMore(false);
    setSearchOpen(true);
  }, []);

  const runSearch = useCallback(async (event) => {
    event.preventDefault();
    const keyword = searchQuery.trim();
    if (!keyword) return;
    if (isShareLikeInput(keyword)) {
      setSearchSuggestions([]);
      setSearchError('');
      try {
        const data = await api('/api/share/resolve', {
          method: 'POST',
          body: JSON.stringify({ text: keyword }),
        });
        if (!data?.seriesId) throw new Error('分享链接解析失败');
        setSearchQuery('');
        setSearchResults([]);
        setSearchKeyword('');
        await openEpisode(String(data.seriesId), Math.max(1, Number(data.vidIndex) || 1), {});
      } catch (error) {
        const message = error.message || '分享链接解析失败';
        setSearchResults([]);
        setSearchError(message);
        showToast(message);
      }
      return;
    }
    fetchSearchResults(keyword, 1, false);
  }, [searchQuery, fetchSearchResults, openEpisode, showToast]);

  const handleSearchScroll = useCallback(() => {
    const element = searchBodyRef.current;
    if (!element || !searchHasMore || searchLoading || searchLoadingMore) return;
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - 320) {
      fetchSearchResults(searchKeyword, searchPage + 1, true);
    }
  }, [searchHasMore, searchLoading, searchLoadingMore, searchKeyword, searchPage, fetchSearchResults]);

  // 搜索后若结果不足以填满列表，自动继续拉取下一页，避免用户还要手动点“加载更多”；
  // 列表可滚动后交由 handleSearchScroll 做无限加载。
  useEffect(() => {
    if (!searchOpen || !searchKeyword || searchLoading || searchLoadingMore || !searchHasMore) return;
    const element = searchBodyRef.current;
    if (!element) return;
    if (searchAutoFillRef.current.keyword !== searchKeyword) {
      searchAutoFillRef.current = { keyword: searchKeyword, count: 0 };
    }
    if (searchAutoFillRef.current.count >= 8) {
      setSearchAutoFillDone(true);
      return;
    }
    const filled = element.scrollHeight > element.clientHeight + 8;
    if (filled && searchResults.length >= 8) return;
    searchAutoFillRef.current.count += 1;
    fetchSearchResults(searchKeyword, searchPage + 1, true);
  }, [searchOpen, searchKeyword, searchLoading, searchLoadingMore, searchHasMore, searchResults.length, searchPage, fetchSearchResults]);

  const clearSearchHistory = useCallback(() => {
    writeStore('hg-search-history', []);
    setSearchHistory([]);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    searchBodyRef.current?.scrollTo({ top: 0 });
  }, [searchOpen]);

  const handleScroll = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (performance.now() < programmaticJumpRef.current) return;
    const height = container.clientHeight || 1;
    const index = Math.round(container.scrollTop / height);
    activeIndexRef.current = index;
    setActiveIndex((prev) => (prev === index ? prev : index));
    if (endedReels.current.size) releaseEndedCaches();
  }, [releaseEndedCaches]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    let frame = 0;
    let lastHeight = container.clientHeight;
    const realign = (index) => {
      const element = containerRef.current;
      if (!element) return;
      const height = element.clientHeight || 1;
      if (height === lastHeight) return;
      lastHeight = height;
      programmaticJumpRef.current = performance.now() + 600;
      element.scrollTop = index * height;
      activeIndexRef.current = index;
    };
    const schedule = () => {
      const index = activeIndexRef.current;
      programmaticJumpRef.current = performance.now() + 600;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => requestAnimationFrame(() => realign(index)));
    };
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);
    document.addEventListener('fullscreenchange', schedule);
    document.addEventListener('webkitfullscreenchange', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('orientationchange', schedule);
      document.removeEventListener('fullscreenchange', schedule);
      document.removeEventListener('webkitfullscreenchange', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, []);

  const registerRef = useCallback((key, node) => {
    if (node) reelRefs.current.set(key, node);
    else reelRefs.current.delete(key);
  }, []);

  const registerHost = useCallback((key, node) => {
    if (node) {
      videoHosts.current.set(key, node);
      const buffer = getBufferVideo();
      if (buffer && buffer.dataset.preloadKey === key && buffer.dataset.preloadSrc && buffer.parentNode !== node) {
        if (buffer.parentNode) buffer.parentNode.removeChild(buffer);
        node.appendChild(buffer);
      }
    } else {
      videoHosts.current.delete(key);
    }
  }, []);

  const registerVideo = useCallback((key, node) => {
    if (node) videoRefs.current.set(key, node);
    else videoRefs.current.delete(key);
  }, []);

  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(document.fullscreenElement || document.webkitFullscreenElement));
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);

  useEffect(() => {
    if (!pseudoFullscreen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setPseudoFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pseudoFullscreen]);

  const activeVideoElement = useCallback(
    () => (activeReel ? videoRefs.current.get(activeReel.key) || null : null),
    [activeReel],
  );

  const openStandaloneFullscreen = useCallback(() => {
    const params = new URLSearchParams();
    if (activeReel) {
      params.set('sid', activeReel.sid);
      params.set('ep', String(activeReel.epIndex));
      if (activeReel.title) params.set('title', activeReel.title);
      if (activeReel.cover) params.set('cover', activeReel.cover);
    }
    const url = `${window.location.origin}${window.location.pathname}#fs=${params.toString()}`;
    const win = window.open(url, '_blank');
    if (win) win.opener = null;
    else {
      setPseudoFullscreen(true);
      showToast('弹窗被拦截，已铺满窗口；请允许弹窗或在新标签打开后全屏');
    }
  }, [activeReel, showToast]);

  const enterStandaloneFullscreen = useCallback(async () => {
    const element = phoneRef.current;
    if (!element) return;
    setStandalonePrompt(false);
    try {
      if (element.requestFullscreen) await element.requestFullscreen({ navigationUI: 'hide' });
      else if (element.webkitRequestFullscreen) element.webkitRequestFullscreen();
      else throw new Error('unsupported');
    } catch {
      setPseudoFullscreen(true);
    }
    const video = activeVideoElement();
    if (video) {
      video.muted = false;
      Promise.resolve(video.play()).catch(() => {});
    }
  }, [activeVideoElement]);

  const toggleFullscreen = useCallback(async () => {
    const element = phoneRef.current;
    if (!element) return;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      return;
    }
    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }
    if (window.self !== window.top && document.fullscreenEnabled === false) {
      openStandaloneFullscreen();
      return;
    }
    try {
      if (element.requestFullscreen) await element.requestFullscreen({ navigationUI: 'hide' });
      else if (element.webkitRequestFullscreen) element.webkitRequestFullscreen();
      else throw new Error('unsupported');
    } catch {
      const video = activeVideoElement();
      if (video && typeof video.webkitEnterFullscreen === 'function') {
        allowNativeFullscreen.current = true;
        try {
          video.webkitEnterFullscreen();
          return;
        } catch {
          allowNativeFullscreen.current = false;
        }
      }
      setPseudoFullscreen(true);
      showToast(
        window.self !== window.top
          ? '嵌入页面无法真正全屏，已铺满窗口；可在新标签打开后全屏'
          : '浏览器不支持真正全屏，已铺满窗口',
      );
    }
  }, [activeVideoElement, openStandaloneFullscreen, pseudoFullscreen, showToast]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      if (searchOpen || historyOpen || seriesSheet || commentsSheet) return;
      const video = activeVideoElement();
      if (!video) return;
      if (event.key === ' ' || event.key === 'k' || event.key === 'K') {
        event.preventDefault();
        if (video.paused) Promise.resolve(video.play()).catch(() => {});
        else video.pause();
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const delta = event.key === 'ArrowRight' ? 5 : -5;
        const total = video.duration || 0;
        const next = Math.max(0, (video.currentTime || 0) + delta);
        video.currentTime = total ? Math.min(next, Math.max(0, total - 0.1)) : next;
        showToast(delta > 0 ? `快进 ${delta} 秒` : `后退 ${-delta} 秒`);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        toggleFullscreen();
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        if (activeReel) handleNextEpisode(activeReel);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeReel, activeVideoElement, commentsSheet, handleNextEpisode, historyOpen, searchOpen, seriesSheet, showToast, toggleFullscreen]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return undefined;
    const session = navigator.mediaSession;
    if (activeReel) {
      try {
        session.metadata = new MediaMetadata({
          title: `${activeReel.title} 第${activeReel.epIndex}集`,
          artist: '漫潮短剧',
          album: activeReel.title || '',
          artwork: activeReel.cover ? [{ src: coverUrl(activeReel.cover), sizes: '512x512', type: 'image/jpeg' }] : [],
        });
      } catch {
        // 部分浏览器不支持完整元数据
      }
    }
    const video = () => activeVideoElement();
    const handlers = {
      play: () => Promise.resolve(video()?.play()).catch(() => {}),
      pause: () => video()?.pause(),
      seekbackward: (details) => {
        const node = video();
        if (!node) return;
        node.currentTime = Math.max(0, (node.currentTime || 0) - (details?.seekOffset || 10));
      },
      seekforward: (details) => {
        const node = video();
        if (!node) return;
        node.currentTime = Math.min(node.duration || Infinity, (node.currentTime || 0) + (details?.seekOffset || 10));
      },
      seekto: (details) => {
        const node = video();
        if (node && Number.isFinite(details?.seekTime)) node.currentTime = details.seekTime;
      },
      nexttrack: () => { if (activeReel) handleNextEpisode(activeReel); },
    };
    for (const [action, handler] of Object.entries(handlers)) {
      try { session.setActionHandler(action, handler); } catch { /* 浏览器不支持该动作 */ }
    }
    return () => {
      for (const action of Object.keys(handlers)) {
        try { session.setActionHandler(action, null); } catch { /* 忽略 */ }
      }
    };
  }, [activeReel, activeVideoElement, handleNextEpisode]);

  const currentComments = commentsSheet?.comments || [];
  const browseGroups = useMemo(() => groupByFamily(browse?.items || []), [browse]);
  const searchGroups = useMemo(() => groupByFamily(searchResults), [searchResults]);
  const showSearchSuggest = !searchLoading && !searchError
    && Boolean(searchQuery.trim()) && searchQuery.trim() !== searchKeyword && searchSuggestions.length > 0;

  if (siteConfig.maintenanceMode) {
    return (
      <div className="maintenance-screen">
        <div className="maintenance-card">
          <div className="desktop-brand maintenance-brand">漫潮<span>短剧</span></div>
          <h1>系统维护中</h1>
          <p>我们正在进行维护升级，请稍后再访问。</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`phone${browse || historyOpen ? ' list-open' : ''}${pseudoFullscreen ? ' pseudo-fullscreen' : ''}`} ref={phoneRef}>
      <aside className="desktop-side" aria-label="主导航">
        <div className="desktop-brand">
          漫潮<span>短剧</span>
        </div>
        <nav className="desktop-nav">
          {CATEGORIES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={browse && browse.category === item.id ? 'active' : ''}
              onClick={() => openBrowse(item.id)}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            className={historyOpen ? 'active' : ''}
            onClick={() => { setBrowse(null); setHistoryOpen(true); }}
          >
            观看记录
          </button>
          <button
            type="button"
            className={accountOpen ? 'active' : ''}
            onClick={() => { setAccountError(''); setAccountOpen(true); }}
          >
            {account ? (account.nickname || account.username) : '登录账号'}
          </button>
        </nav>
        <p className="desktop-side-tip">漫潮短剧 · 网页版</p>
      </aside>
      <header className="topbar">
        <div className="topbar-spacer" aria-hidden="true" />
        <button type="button" className="desktop-search" onClick={openSearch}>
          <SearchIcon size={18} />
          <span>搜索你感兴趣的短剧</span>
        </button>
        <nav className="category-tabs" aria-label="内容分类">
          {CATEGORIES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={item.id === (browse?.category || category) ? 'active' : ''}
              onClick={() => openBrowse(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="topbar-actions">
          <button type="button" className="search-entry" aria-label="搜索" onClick={openSearch}>
            <SearchIcon />
          </button>
          <button type="button" className="search-entry" aria-label="观看记录" onClick={() => { setBrowse(null); setHistoryOpen(true); }}>
            <HistoryIcon />
          </button>
          <button
            type="button"
            className={`search-entry account-entry${account ? ' signed-in' : ''}`}
            aria-label={account ? `账号 ${account.nickname || account.username}` : '登录账号'}
            onClick={() => { setAccountError(''); setAccountOpen(true); }}
          >
            <UserIcon />
            {account && <span className="account-dot" aria-hidden="true" />}
          </button>
        </div>
      </header>

      {siteConfig.announcement && announcementClosed !== siteConfig.announcement && (
        <div className="site-announcement" role="status">
          <span>{siteConfig.announcement}</span>
          <button type="button" aria-label="关闭公告" onClick={() => setAnnouncementClosed(siteConfig.announcement)}>×</button>
        </div>
      )}

      {standalonePrompt && (
        <div className="fs-prompt">
          <p className="fs-prompt-title">准备全屏播放</p>
          <p className="fs-prompt-sub">点击下方按钮进入真正全屏</p>
          <button type="button" className="fs-prompt-btn" onClick={enterStandaloneFullscreen}>
            进入全屏
          </button>
          <button type="button" className="fs-prompt-skip" onClick={() => setStandalonePrompt(false)}>
            稍后
          </button>
        </div>
      )}

      {feedError && reels.length === 0 && (
        <div className="feed-error">
          <p className="state-title">内容加载失败</p>
          <p className="state-sub">{feedError}</p>
          <button type="button" className="retry-btn" onClick={() => loadFeed(true)}>重新加载</button>
        </div>
      )}

      <div className="feed" ref={containerRef} onScroll={handleScroll}>
        {reels.map((reel, index) => (
          <Reel
            key={reel.key}
            reel={reel}
            active={index === activeIndex}
            suspended={isSuspended}
            preload={index <= activeIndex + 1 ? 'auto' : 'metadata'}
            liked={likes.has(reel.key)}
            fullscreen={isFullscreen || pseudoFullscreen}
            onToggleFullscreen={toggleFullscreen}
            onToggleLike={toggleLike}
            onOpenSeries={openSeries}
            onOpenComments={openComments}
            onShare={handleShare}
            onEnded={handleEnded}
            onNextEpisode={handleNextEpisode}
            onRetry={retryReel}
            registerRef={registerRef}
            registerHost={registerHost}
            registerVideo={registerVideo}
            nativeFullscreen={allowNativeFullscreen}
            getResumeTime={getResumeTime}
            onProgress={recordProgress}
            onPrefetch={prefetchNextEpisode}
            playRate={playRate}
            onPlayRateChange={changePlayRate}
            seasons={index === activeIndex ? activeSeasons : undefined}
            onSelectSeason={switchPlayerSeason}
          />
        ))}
        {feedLoading && reels.length === 0 && (
          <div className="feed-skeleton">
            <div className="spinner" />
            <p className="state-sub">正在加载漫潮短剧</p>
          </div>
        )}
        {feedLoading && reels.length > 0 && (
          <div className="feed-more">
            <div className="spinner small" />
            <span>正在加载更多</span>
          </div>
        )}
      </div>

      {browse && (
        <div className="browse-page" role="dialog" aria-label={`${browse.label}剧集列表`}>
          <header className="browse-head">
            <button type="button" className="icon-btn" onClick={() => setBrowse(null)} aria-label="返回视频">
              <BackIcon />
            </button>
            <div className="browse-title">
              {browse.label}
              <span>剧集列表</span>
            </div>
          </header>
          {browse.genres.length > 0 && (
            <div className="genre-row" role="tablist" aria-label="题材筛选">
              <button type="button" className={!browse.genre ? 'active' : ''} onClick={() => chooseGenre('')}>
                全部
              </button>
              {browse.genres.map((genre) => (
                <button
                  key={genre.slug}
                  type="button"
                  className={browse.genre === genre.slug ? 'active' : ''}
                  onClick={() => chooseGenre(genre.slug)}
                >
                  {genre.label}
                </button>
              ))}
            </div>
          )}
          <div className="browse-scroll" ref={browseScrollRef} onScroll={handleBrowseScroll}>
            <div className="browse-grid">
              {browseGroups.map((item) => (
                <button
                  key={item.family || item.sid}
                  type="button"
                  className="browse-card"
                  onClick={() => (item.seasons.length > 1 || item.seasonExplicit ? openCollectionCard(item) : openItemReel(item))}
                >
                  <div className="browse-cover" style={{ backgroundImage: `url("${coverUrl(item.cover)}")` }}>
                    {item.seasons.length > 1
                      ? <span className="browse-ep collection">{item.seasons.length}季合集</span>
                      : item.seasonExplicit
                        ? <span className="browse-ep collection">查看合集</span>
                        : item.episodes ? <span className="browse-ep">全{item.episodes}集</span> : null}
                    <span className="browse-play" aria-hidden="true">
                      <PlayIcon size={34} />
                    </span>
                  </div>
                  <p className="browse-name">{item.title}</p>
                  <p className="browse-sub">
                    {(item.tags || []).slice(0, 2).map((tag) => `#${tag}`).join(' ') || '漫潮短剧'}
                  </p>
                </button>
              ))}
            </div>
            {browse.loading && (
              <div className="browse-loading"><div className="spinner small" /><span>正在加载</span></div>
            )}
            {!browse.loading && browse.error && (
              <div className="browse-empty">
                <p>{browse.error}</p>
                <button type="button" onClick={() => fetchBrowsePage(browse.category, 1, browse.genre)}>重新加载</button>
              </div>
            )}
            {!browse.loading && !browse.error && browse.items.length === 0 && (
              <div className="browse-empty"><p>这个分类暂时没有内容</p></div>
            )}
          </div>
        </div>
      )}

      {historyOpen && (
        <div className="browse-page history-page" role="dialog" aria-label="观看记录">
          <header className="browse-head">
            <button type="button" className="icon-btn" onClick={() => setHistoryOpen(false)} aria-label="返回视频">
              <BackIcon />
            </button>
            <div className="browse-title">
              观看记录
              <span>继续观看</span>
            </div>
            {history.length > 0 && (
              <button type="button" className="history-clear" onClick={clearHistory}>
                清空
              </button>
            )}
          </header>
          <div className="browse-scroll">
            <div className="history-account-bar">
              {account ? (
                <>
                  <span>已登录 {account.nickname || account.username}，观看记录已同步到账号</span>
                  <button type="button" onClick={() => { setAccountError(''); setAccountOpen(true); }}>账号设置</button>
                </>
              ) : (
                <>
                  <span>登录后可跨设备保存观看记录和播放进度</span>
                  <button type="button" onClick={() => { setAccountMode('login'); setAccountError(''); setAccountOpen(true); }}>登录 / 注册</button>
                </>
              )}
            </div>
            {history.length === 0 ? (
              <div className="history-empty">
                <p>还没有观看记录</p>
                <span>开始播放后会自动记录进度</span>
              </div>
            ) : (
              <div className="history-list">
                {history.map((item) => {
                  const percent = item.duration
                    ? Math.max(1, Math.min(100, Math.round((item.time / item.duration) * 100)))
                    : 0;
                  return (
                    <button
                      key={item.sid}
                      type="button"
                      className="history-card"
                      onClick={() => resumeFromHistory(item)}
                    >
                      <div className="history-cover" style={{ backgroundImage: `url("${coverUrl(item.cover)}")` }}>
                        <span className="history-play" aria-hidden="true">
                          <PlayIcon size={28} />
                        </span>
                        {percent > 0 && (
                          <span className="history-bar" aria-hidden="true">
                            <span style={{ width: `${percent}%` }} />
                          </span>
                        )}
                      </div>
                      <div className="history-info">
                        <p className="history-title">{item.title}</p>
                        <p className="history-sub">
                          看到第 {item.epIndex} 集{percent > 0 ? ` · ${percent}%` : ''}
                        </p>
                        <p className="history-time">{formatRelativeTime(item.updatedAt)}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {accountOpen && (
        <div
          className="sheet-mask"
          onClick={() => {
            if (hongguoQr) cancelHongguoLogin();
            setAccountOpen(false);
          }}
        >
          <div className="sheet account-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="账号">
            <div className="sheet-grip" />
            <button
              type="button"
              className="sheet-close"
              onClick={() => {
                if (hongguoQr) cancelHongguoLogin();
                setAccountOpen(false);
              }}
              aria-label="关闭"
            >
              <CloseIcon />
            </button>
            <div className="account-scroll">
              <h3 className="account-title">{account ? '我的账号' : accountMode === 'register' ? '注册账号' : '登录账号'}</h3>
              {account ? (
                <div className="account-panel">
                  <div className="account-profile">
                    {account.avatarUrl ? (
                      <img className="account-avatar account-avatar-img" src={account.avatarUrl} alt="" />
                    ) : (
                      <div className="account-avatar">{(account.nickname || account.username).slice(0, 1)}</div>
                    )}
                    <div>
                      <p className="account-name">{account.nickname || account.username}</p>
                      <p className="account-sub">{account.nickname ? `账号：${account.username}` : '观看记录与播放进度已保存到账号'}</p>
                    </div>
                  </div>
                  <div className="account-profile-edit">
                    <form className="account-form account-profile-form" onSubmit={saveNickname}>
                      <label>
                        <span>昵称（支持中文，1-24 位，可留空）</span>
                        <input
                          value={accountNickname}
                          onChange={(event) => setAccountNickname(event.target.value)}
                          maxLength={24}
                          placeholder="设置中文昵称"
                        />
                      </label>
                      <button type="submit" className="account-secondary" disabled={nicknameBusy}>
                        {nicknameBusy ? '保存中…' : '保存昵称'}
                      </button>
                    </form>
                    <div className="account-avatar-actions">
                      <label className={`account-secondary account-upload-btn${avatarBusy ? ' disabled' : ''}`}>
                        {avatarBusy ? '上传中…' : account.avatarUrl ? '更换头像' : '上传头像'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          onChange={uploadAvatar}
                          disabled={avatarBusy}
                        />
                      </label>
                      {account.avatarUrl && (
                        <button type="button" className="account-danger" disabled={avatarBusy} onClick={removeAvatar}>
                          移除头像
                        </button>
                      )}
                    </div>
                    <p className="account-tip">头像存储于 GitHub 图床，支持 PNG/JPEG/WebP/GIF，最大 2MB。</p>
                  </div>
                  <div className="account-actions">
                    <button
                      type="button"
                      className="account-secondary"
                      onClick={() => { setAccountOpen(false); setBrowse(null); setHistoryOpen(true); }}
                    >
                      查看观看记录
                    </button>
                    <button type="button" className="account-danger" disabled={accountBusy} onClick={logoutAccount}>
                      {accountBusy ? '处理中…' : '退出登录'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="account-tabs">
                    <button
                      type="button"
                      className={accountMode === 'login' ? 'active' : ''}
                      onClick={() => { setAccountMode('login'); setAccountError(''); setAccountConfirmPassword(''); }}
                    >
                      登录
                    </button>
                    {siteConfig.registrationEnabled ? (
                      <button
                        type="button"
                        className={accountMode === 'register' ? 'active' : ''}
                        onClick={() => { setAccountMode('register'); setAccountError(''); }}
                      >
                        注册
                      </button>
                    ) : (
                      <span className="account-tab-disabled">注册已关闭</span>
                    )}
                  </div>
                  <form className="account-form" onSubmit={submitAccount}>
                    <label>
                      <span>用户名</span>
                      <input
                        value={accountUsername}
                        onChange={(event) => setAccountUsername(event.target.value)}
                        autoComplete="username"
                        maxLength={24}
                        placeholder={accountMode === 'register' ? '3-24 位英文字母、数字或下划线' : '输入账号用户名'}
                      />
                    </label>
                    <label>
                      <span>密码</span>
                      <input
                        type="password"
                        value={accountPassword}
                        onChange={(event) => setAccountPassword(event.target.value)}
                        autoComplete={accountMode === 'register' ? 'new-password' : 'current-password'}
                        maxLength={64}
                        placeholder="6-64 位密码"
                      />
                    </label>
                    {accountMode === 'register' && (
                      <label>
                        <span>确认密码</span>
                        <input
                          type="password"
                          value={accountConfirmPassword}
                          onChange={(event) => setAccountConfirmPassword(event.target.value)}
                          autoComplete="new-password"
                          maxLength={64}
                          placeholder="请再次输入密码"
                        />
                      </label>
                    )}
                    {accountError && <p className="account-error">{accountError}</p>}
                    <button type="submit" className="account-submit" disabled={accountBusy}>
                      {accountBusy ? '处理中…' : accountMode === 'register' ? '注册并登录' : '登录'}
                    </button>
                  </form>
                  <p className="account-tip">注册用户名仅支持英文、数字或下划线，登录后可在账号内设置中文昵称和头像；观看记录会保存到服务器并跨设备同步。</p>
                </>
              )}
              <div className="hongguo-section">
                <div className="hongguo-head">
                  <div>
                    <h4>红果账号</h4>
                    <p>登录后可导入红果官方观看记录，并可选同步播放进度</p>
                  </div>
                  {hongguoAccount.signedIn ? (
                    <button type="button" className="account-secondary small" disabled={hongguoBusy} onClick={logoutHongguoAccount}>
                      退出
                    </button>
                  ) : (
                    <div className="hongguo-actions">
                      {hongguoLoginMode === 'qr' ? (
                        <button
                          type="button"
                          className="account-secondary small"
                          disabled={hongguoBusy || !!hongguoQr}
                          onClick={startHongguoLogin}
                        >
                          {hongguoBusy ? '处理中…' : hongguoQr ? '等待扫码' : '扫码登录'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="account-secondary small"
                          disabled={hongguoBusy}
                          onClick={() => switchHongguoLoginMode('qr')}
                        >
                          扫码登录
                        </button>
                      )}
                      {hongguoLoginMode !== 'sms' && (
                        <button
                          type="button"
                          className="account-secondary small"
                          disabled={hongguoBusy}
                          onClick={() => switchHongguoLoginMode('sms')}
                        >
                          短信登录
                        </button>
                      )}
                      {hongguoLoginMode !== 'cookie' && (
                        <button
                          type="button"
                          className="account-secondary small"
                          disabled={hongguoBusy}
                          onClick={() => switchHongguoLoginMode('cookie')}
                        >
                          Cookie 登录
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {hongguoAccount.loading && <p className="hongguo-status">正在读取红果账号状态…</p>}
                {!hongguoAccount.loading && hongguoAccount.error && !hongguoAccount.signedIn && (
                  <p className="hongguo-status error">{hongguoAccount.error}</p>
                )}
                {hongguoStatus && <p className="hongguo-status">{hongguoStatus}</p>}
                {!hongguoAccount.signedIn && hongguoLoginMode === 'cookie' && (
                  <form className="hongguo-cookie-form" onSubmit={submitHongguoCookie}>
                    <label>
                      <span>红果网页 Cookie</span>
                      <textarea
                        value={hongguoCookie}
                        onChange={(event) => setHongguoCookie(event.target.value)}
                        rows={3}
                        maxLength={32768}
                        spellCheck={false}
                        placeholder="粘贴已登录红果网页的 Cookie，需包含 sessionid"
                      />
                    </label>
                    <p>仅用于向红果验证登录，并加密保存在本机。</p>
                    <button type="submit" className="account-secondary small" disabled={hongguoBusy || !hongguoCookie.trim()}>
                      {hongguoBusy ? '验证中…' : '使用 Cookie 登录'}
                    </button>
                  </form>
                )}
                {!hongguoAccount.signedIn && hongguoLoginMode === 'sms' && (
                  <form className="hongguo-cookie-form hongguo-sms-form" onSubmit={submitHongguoSms}>
                    <label>
                      <span>手机号</span>
                      <div className="hongguo-sms-phone">
                        <select
                          value={hongguoRegionCode}
                          onChange={(event) => setHongguoRegionCode(event.target.value)}
                          disabled={hongguoBusy || hongguoSmsBusy}
                          aria-label="国家或地区区号"
                        >
                          {hongguoRegions.map((region) => (
                            <option key={region.code} value={region.code}>
                              {region.name || `+${region.code}`} (+{region.code})
                            </option>
                          ))}
                        </select>
                        <input
                          type="tel"
                          inputMode="tel"
                          value={hongguoSmsPhone}
                          onChange={(event) => setHongguoSmsPhone(event.target.value)}
                          maxLength={20}
                          autoComplete="tel"
                          placeholder="输入手机号"
                        />
                      </div>
                    </label>
                    <label>
                      <span>短信验证码</span>
                      <div className="hongguo-sms-code">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={hongguoSmsCode}
                          onChange={(event) => setHongguoSmsCode(event.target.value)}
                          maxLength={8}
                          autoComplete="one-time-code"
                          placeholder="4–8 位验证码"
                        />
                        <button
                          type="button"
                          className="account-secondary small"
                          disabled={hongguoBusy || hongguoSmsSending || hongguoSmsCooldown > 0 || !hongguoSmsPhone.trim()}
                          onClick={sendHongguoSmsCode}
                        >
                          {hongguoSmsSending ? '发送中…' : hongguoSmsCooldown > 0 ? `${hongguoSmsCooldown} 秒后重试` : '获取验证码'}
                        </button>
                      </div>
                    </label>
                    <p>验证码可用手机号接收，也可在手机红果 App 内获取后填回；短信登录会话仅保存在内存中。</p>
                    <button
                      type="submit"
                      className="account-secondary small"
                      disabled={hongguoBusy || hongguoSmsBusy || !hongguoSmsPhone.trim() || !hongguoSmsCode.trim()}
                    >
                      {hongguoSmsBusy ? '处理中…' : '短信登录'}
                    </button>
                  </form>
                )}
                {!hongguoAccount.signedIn && hongguoLoginMode === 'sms' && hongguoMfa && (
                  <div className="hongguo-sms-mfa">
                    <p>
                      红果要求上行短信验证：请用本机 <strong>{hongguoMfa.destination}</strong> 向红果发送以下内容
                      {hongguoMfa.expiresIn ? `（约 ${hongguoMfa.expiresIn} 秒内有效）` : ''}：
                    </p>
                    <p className="hongguo-sms-mfa-content">{hongguoMfa.content}</p>
                    <button
                      type="button"
                      className="account-secondary small"
                      disabled={hongguoBusy || hongguoSmsBusy}
                      onClick={verifyHongguoSmsMfa}
                    >
                      {hongguoSmsBusy ? '验证中…' : '已完成发送，继续验证'}
                    </button>
                  </div>
                )}
                {hongguoAccount.signedIn && (
                  <div className="hongguo-signed">
                    <p className="hongguo-user">已登录：{hongguoAccount.account?.nickname || '红果用户'}</p>
                    <label className="hongguo-check">
                      <input
                        type="checkbox"
                        checked={!!hongguoAccount.progress?.syncId}
                        disabled={hongguoBusy}
                        onChange={(event) => toggleHongguoProgressSync(event.target.checked)}
                      />
                      <span>同步播放进度到红果账号</span>
                    </label>
                    <p className="hongguo-status">
                      {!hongguoAccount.progress?.syncId
                        ? '开启后自动同步新播放的红果在线剧集；本机已有记录会在登录后自动上传。'
                        : hongguoAccount.progress.uploading
                          ? '正在上传观看进度…'
                          : hongguoAccount.progress.pending
                            ? `还有 ${hongguoAccount.progress.pending} 部待同步，导入记录时会重试。`
                            : hongguoAccount.progress.lastUpload
                              ? `最近上报成功：《${hongguoAccount.progress.lastUpload.title}》第${hongguoAccount.progress.lastUpload.index}集`
                              : '已开启，在线播放时每 4 秒及暂停时上报。'}
                    </p>
                    <button type="button" className="account-secondary" disabled={hongguoBusy} onClick={importHongguoHistory}>
                      {hongguoBusy ? '正在处理…' : '导入红果观看记录'}
                    </button>
                  </div>
                )}
                {hongguoQr && (
                  <div className="hongguo-qr">
                    <img src={hongguoQr.image} alt="红果登录二维码" />
                    <p>请使用红果 App 扫码登录{hongguoQr.expiresIn ? `，二维码约 ${hongguoQr.expiresIn} 秒内有效` : ''}</p>
                    <button type="button" className="account-secondary small" onClick={cancelHongguoLogin}>
                      取消扫码
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {searchOpen && (
        <div className="sheet search-sheet" role="dialog" aria-label="搜索短剧">
          <div className="sheet-head">
            <button type="button" className="icon-btn" onClick={() => setSearchOpen(false)} aria-label="返回">
              <BackIcon />
            </button>
            <form className="search-form" onSubmit={runSearch}>
              <SearchIcon size={20} />
              <input
                autoFocus
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="搜索剧名、题材，或粘贴分享链接"
                aria-label="搜索短剧"
              />
              <button type="submit">搜索</button>
            </form>
          </div>
          <div className="search-body" ref={searchBodyRef} onScroll={handleSearchScroll}>
            {searchLoading && (
              <div className="search-loading"><div className="spinner small" /><span>正在搜索</span></div>
            )}
            {searchError && <p className="search-error">{searchError}</p>}
            {showSearchSuggest && (
              <div className="search-suggest" role="listbox" aria-label="搜索联想">
                {searchSuggestions.map((item, index) => (
                  <button
                    key={`${item.seriesId || 'keyword'}-${item.text}-${index}`}
                    type="button"
                    className="search-suggest-item"
                    role="option"
                    onClick={() => selectSearchSuggestion(item)}
                  >
                    <span className="search-suggest-text">{item.text}</span>
                    {item.subtitle && <span className="search-suggest-sub">{item.subtitle}</span>}
                    {item.seriesId && <span className="search-suggest-badge">剧集</span>}
                  </button>
                ))}
              </div>
            )}
            {!searchLoading && !searchError && !showSearchSuggest && searchResults.length === 0 && !searchKeyword && (
              searchHistory.length > 0 ? (
                <div className="search-history">
                  <div className="search-history-head">
                    <h4>搜索历史</h4>
                    <button type="button" onClick={clearSearchHistory}>清空</button>
                  </div>
                  <div className="search-history-list">
                    {searchHistory.map((keyword) => (
                      <button
                        key={keyword}
                        type="button"
                        className="search-history-chip"
                        onClick={() => {
                          setSearchQuery(keyword);
                          fetchSearchResults(keyword, 1, false);
                        }}
                      >
                        {keyword}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="search-empty">
                  <p>输入剧名，开始刷漫潮短剧</p>
                  <span>例如：少夫人、战神、重生</span>
                </div>
              )
            )}
            {!searchLoading && !searchError && searchResults.length === 0 && searchKeyword && (
              <div className="search-empty">
                <p>{searchHasMore ? '暂时没有匹配结果' : '没有找到相关短剧'}</p>
                {searchHasMore && <span>{searchAutoFillDone ? '可点击下方“加载更多”继续查找' : '正在继续查找…'}</span>}
              </div>
            )}
            <div className="result-grid">
              {searchGroups.map((item) => {
                const metrics = searchMetrics[String(item.sid)] || {};
                const enriched = { ...metrics, ...item };
                const ratingText = formatSearchRating(enriched.rating);
                const heatText = formatSearchHeat(enriched);
                return (
                  <button
                    key={item.family || item.sid}
                    type="button"
                    className="result-card"
                    onClick={() => (item.seasons.length > 1 || item.seasonExplicit ? openCollectionCard(item) : openItemReel(item))}
                  >
                    <div className="result-cover" style={{ backgroundImage: `url("${coverUrl(item.cover)}")` }}>
                      {item.seasons.length > 1
                        ? <span className="result-ep collection">{item.seasons.length}季合集</span>
                        : item.seasonExplicit
                          ? <span className="result-ep collection">查看合集</span>
                          : item.episodes ? <span className="result-ep">{item.episodes}集</span> : null}
                    </div>
                    <p className="result-title">{item.title}</p>
                    {(ratingText || heatText) && (
                      <div className="result-metrics">
                        {ratingText && <span className="metric-badge metric-rating">{ratingText}</span>}
                        {heatText && <span className="metric-badge metric-heat">{heatText}</span>}
                      </div>
                    )}
                    {(item.description || (item.tags || []).length > 0) && (
                      <p className="result-desc">{item.description || (item.tags || []).slice(0, 2).join(' · ')}</p>
                    )}
                  </button>
                );
              })}
            </div>
            {searchLoadingMore && (
              <div className="search-loading"><div className="spinner small" /><span>正在加载更多</span></div>
            )}
            {!searchLoading && searchHasMore && !searchLoadingMore && searchAutoFillDone && (
              <button
                type="button"
                className="search-more"
                onClick={() => fetchSearchResults(searchKeyword, searchPage + 1, true)}
              >
                加载更多
              </button>
            )}
          </div>
        </div>
      )}

      {seriesSheet && (
        <div className="sheet-mask" onClick={() => setSeriesSheet(null)}>
          <div className="sheet series-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="剧集简介">
            <div className="sheet-grip" />
            <button type="button" className="sheet-close" onClick={() => setSeriesSheet(null)} aria-label="关闭">
              <CloseIcon />
            </button>
            {seriesSheet.seasons && seriesSheet.seasons.length > 1 && (
              <div className="season-tabs">
                <span className="season-tabs-label">合集 · 共 {seriesSheet.seasons.length} 季</span>
                <div className="season-tabs-list">
                  {seriesSheet.seasons.map((season) => (
                    <button
                      key={season.sid}
                      type="button"
                      className={String(season.sid) === String(seriesSheet.sid) ? 'active' : ''}
                      onClick={() => {
                        if (String(season.sid) !== String(seriesSheet.sid)) switchSheetSeason(season.sid);
                      }}
                    >
                      第{season.season}季
                    </button>
                  ))}
                </div>
              </div>
            )}
            {seriesSheet.loading ? (
              <div className="series-loading"><div className="spinner" /><span>正在加载剧集</span></div>
            ) : seriesSheet.error ? (
              <div className="series-loading"><p>{seriesSheet.error}</p></div>
            ) : (
              <>
                <div className="series-top">
                  <img className="series-cover" src={coverUrl(seriesSheet.series.cover)} alt="" />
                  <div className="series-meta">
                    <h2>{seriesSheet.series.title}</h2>
                    <p className="series-count">全 {seriesSheet.series.total} 集</p>
                    {seriesSheet.series.restricted && (
                      <p className="series-restricted">
                        官方目前仅公开前 {seriesSheet.series.playableCount ?? seriesSheet.series.total} 集可在线播放，其余分集请在官方 App 观看
                      </p>
                    )}
                    <div className="series-tags">
                      {(activeReel?.sid === seriesSheet.sid ? activeReel?.tags : []).slice(0, 3).map((tag) => (
                        <span key={tag} className="tag">#{tag}</span>
                      ))}
                    </div>
                  </div>
                </div>
                <p className="series-desc">{seriesSheet.series.description || '暂无简介'}</p>
                <h3 className="episodes-title">选集</h3>
                <div className="episode-grid">
                  {seriesSheet.series.episodes.map((episode) => {
                    const playing = activeReel?.sid === seriesSheet.sid && activeReel?.epIndex === episode.index;
                    const locked = episode.webAvailable === false;
                    return (
                      <button
                        key={`${episode.index}_${episode.vid}`}
                        type="button"
                        className={`${playing ? 'playing' : ''}${locked ? ' locked' : ''}`.trim()}
                        disabled={locked}
                        title={locked ? '该集需在官方 App 观看' : ''}
                        onClick={() => openEpisode(seriesSheet.sid, episode.index, {
                          title: seriesSheet.series.title,
                          cover: seriesSheet.series.cover,
                          description: seriesSheet.series.description,
                          total: seriesSheet.series.total,
                        })}
                      >
                        {episode.index}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {commentsSheet && (
        <div className="sheet-mask" onClick={() => setCommentsSheet(null)}>
          <div className="sheet comments-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="评论">
            <div className="sheet-grip" />
            <div className="comments-head">
              <h3>{formatNumber(commentsSheet.total ?? commentsSheet.reel.commentCount ?? currentComments.length)} 条评论</h3>
              <button type="button" className="icon-btn" onClick={() => setCommentsSheet(null)} aria-label="关闭">
                <CloseIcon />
              </button>
            </div>
            {!commentsSheet.loading && commentsSheet.notice && (
              <p className="comments-notice">
                {commentsSheet.total != null && commentsSheet.total > currentComments.length
                  ? `当前展示 ${currentComments.length} 条，共 ${formatNumber(commentsSheet.total)} 条。${commentsSheet.notice}`
                  : commentsSheet.notice}
              </p>
            )}
            <div className="comment-list" ref={commentsListRef} onScroll={handleCommentsScroll}>
              {commentsSheet.loading && currentComments.length === 0 && (
                <div className="comment-empty">
                  <div className="spinner small" />
                  <p>正在加载评论</p>
                </div>
              )}
              {!commentsSheet.loading && currentComments.length === 0 && (
                <div className="comment-empty">
                  <CommentIcon />
                  <p>还没有评论</p>
                  <span>说点什么，抢个沙发</span>
                </div>
              )}
              {currentComments.map((comment) => (
                <div key={comment.id} className="comment-item">
                  <div className="comment-avatar">
                    {comment.avatar ? <img src={comment.avatar} alt="" loading="lazy" /> : (comment.author ? comment.author.slice(0, 1) : '我')}
                  </div>
                  <div>
                    {comment.author && <p className="comment-author">{comment.author}</p>}
                    <p className="comment-text">{renderCommentText(comment.text)}</p>
                    <span className="comment-time">
                      {comment.time}
                      {comment.likes != null ? ` · ${comment.likes} 赞` : ''}
                    </span>
                  </div>
                </div>
              ))}
              {commentsSheet.loadingMore && (
                <div className="comment-more-loading" role="status">
                  <div className="spinner small" />
                  <span>正在加载更多评论</span>
                </div>
              )}
            </div>
            <div className="comment-input">
              <input
                value={commentsSheet.draft}
                onChange={(event) => setCommentsSheet((sheet) => ({ ...sheet, draft: event.target.value }))}
                placeholder="友善评论，理性追剧"
                onKeyDown={(event) => {
                  if (event.key === 'Enter') sendComment();
                }}
              />
              <button type="button" onClick={sendComment} disabled={!commentsSheet.draft.trim()}>发送</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
