const net = require('node:net');
const { isPublicMediaUrl, webMediaRequestOptions } = require('./web-media-guard');

const DEFAULT_PROBE_TIMEOUT_MS = 3000;
const DEFAULT_DNS_TIMEOUT_MS = 6000;
const PLAY_HOST_BLACKLIST_TTL_MS = 7 * 60 * 1000;
const PLAY_HOST_BLACKLIST_MAX = 512;
const playHostBlacklist = new Map();

function prunePlayHostBlacklist(now) {
  for (const [key, expiresAt] of playHostBlacklist) {
    if (expiresAt <= now) playHostBlacklist.delete(key);
  }
  while (playHostBlacklist.size > PLAY_HOST_BLACKLIST_MAX) {
    const oldest = playHostBlacklist.keys().next().value;
    if (oldest === undefined) break;
    playHostBlacklist.delete(oldest);
  }
}

function isPlayHostBlacklisted(rawUrl, { now = Date.now } = {}) {
  const target = playHostTarget(rawUrl);
  if (!target) return false;
  const expiresAt = playHostBlacklist.get(target.key);
  if (!expiresAt) return false;
  if (expiresAt <= now()) {
    playHostBlacklist.delete(target.key);
    return false;
  }
  return true;
}

function rememberPlayHostFailure(rawUrl, { now = Date.now } = {}) {
  const target = playHostTarget(rawUrl);
  if (!target) return;
  const current = now();
  playHostBlacklist.delete(target.key);
  playHostBlacklist.set(target.key, current + PLAY_HOST_BLACKLIST_TTL_MS);
  prunePlayHostBlacklist(current);
}

function forgetPlayHostFailure(rawUrl) {
  const target = playHostTarget(rawUrl);
  if (target) playHostBlacklist.delete(target.key);
}

function clearPlayHostBlacklist() {
  playHostBlacklist.clear();
}

function playHostTarget(rawUrl) {
  if (!isPublicMediaUrl(rawUrl)) return null;
  let target;
  try { target = new URL(rawUrl); } catch { return null; }
  if (!['http:', 'https:'].includes(target.protocol)) return null;
  const host = target.hostname.replace(/^\[|\]$/g, '');
  if (!host) return null;
  const port = Number(target.port) || (target.protocol === 'http:' ? 80 : 443);
  return { host, port, key: `${host}:${port}` };
}

function probePlayHost(rawUrl, {
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  dnsTimeoutMs = DEFAULT_DNS_TIMEOUT_MS,
  signal,
  lookup,
  connect,
} = {}) {
  const target = playHostTarget(rawUrl);
  if (!target) return Promise.resolve(false);
  if (signal?.aborted) return Promise.resolve(false);
  let resolveHost = lookup;
  if (typeof resolveHost !== 'function') {
    try { resolveHost = webMediaRequestOptions(rawUrl).lookup; } catch { return Promise.resolve(false); }
  }
  if (typeof resolveHost !== 'function') return Promise.resolve(false);
  const open = typeof connect === 'function' ? connect : options => net.connect(options);
  const connectTimeout = Math.max(1, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS);
  const resolveTimeout = Math.max(1, Number(dnsTimeoutMs) || DEFAULT_DNS_TIMEOUT_MS);
  return new Promise((resolve) => {
    let settled = false;
    const sockets = new Set();
    let timer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      for (const socket of sockets) {
        try { socket.destroy(); } catch {}
      }
      sockets.clear();
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return finish(false);
    timer = setTimeout(() => finish(false), resolveTimeout);
    const onResolved = (error, address, family) => {
      if (settled) return;
      if (timer) { clearTimeout(timer); timer = null; }
      if (error) return finish(false);
      const rawList = Array.isArray(address) ? address : (address ? [{ address, family }] : []);
      const seen = new Set();
      const resolved = [];
      for (const item of rawList) {
        const host = typeof item === 'string' ? item : item?.address;
        const itemFamily = typeof item === 'string' ? family : item?.family;
        if (!host || seen.has(host)) continue;
        seen.add(host);
        resolved.push({ host, family: itemFamily });
      }
      if (!resolved.length) return finish(false);
      resolved.sort((left, right) => Number(left.family === 4 ? 0 : 1) - Number(right.family === 4 ? 0 : 1));
      const targets = resolved.slice(0, 8);
      timer = setTimeout(() => finish(false), connectTimeout);
      let pending = targets.length;
      const onAttemptFailure = (socket) => {
        if (settled) return;
        sockets.delete(socket);
        try { socket.destroy(); } catch {}
        pending -= 1;
        if (pending === 0) finish(false);
      };
      for (const candidate of targets) {
        if (settled) return;
        let socket;
        try {
          socket = open({ host: candidate.host, port: target.port, family: candidate.family });
        } catch {
          pending -= 1;
          continue;
        }
        sockets.add(socket);
        socket.once('connect', () => finish(true));
        socket.once('error', () => onAttemptFailure(socket));
      }
      if (pending === 0) finish(false);
    };
    try {
      resolveHost(target.host, { all: true }, onResolved);
    } catch (error) {
      onResolved(error);
    }
  });
}

function playCandidates(play) {
  const list = [];
  const seen = new Set();
  const add = (candidate) => {
    if (!candidate?.url || seen.has(candidate.url)) return;
    seen.add(candidate.url);
    list.push(candidate);
  };
  add(play);
  if (Array.isArray(play?.variants)) play.variants.forEach(add);
  if (Array.isArray(play?.candidates)) play.candidates.forEach(add);
  return list;
}

function directPlaybackUrl(mode, candidate) {
  if (!candidate?.url || candidate.contentKey || !/^https?:\/\//i.test(candidate.url)) return null;
  if (mode === 'direct') return candidate.url;
  const codec = String(candidate.codec || '').toLowerCase();
  if (!codec || ['h264', 'avc', 'avc1'].includes(codec)) return candidate.url;
  return null;
}

function selectPlayCandidate(base, candidate) {
  const next = { ...base, ...candidate };
  if (!Object.hasOwn(candidate, 'contentKey')) delete next.contentKey;
  if (!Object.hasOwn(candidate, 'spadeA')) delete next.spadeA;
  return next;
}

function playSourceCandidates(play) {
  if (!play?.url) return [];
  const needsKey = Boolean(play.contentKey || play.spadeA);
  const groups = new Map();
  for (const candidate of playCandidates(play)) {
    const next = selectPlayCandidate(play, candidate);
    if (!next.url) continue;
    if (needsKey && !next.contentKey && !next.spadeA) continue;
    const host = playHostTarget(next.url)?.key || next.url;
    if (!groups.has(host)) groups.set(host, []);
    groups.get(host).push(next);
  }
  const ordered = [];
  for (const group of groups.values()) ordered.push(group[0]);
  for (const group of groups.values()) ordered.push(...group.slice(1));
  return ordered;
}

function parseQualityPixels(value) {
  const text = String(value || '').toLowerCase();
  const match = text.match(/(\d{3,4})\s*p/) || text.match(/(\d{3,4})/);
  return match ? Number(match[1]) : 0;
}

function playCandidateScore(candidate) {
  const width = Number(candidate?.width) || 0;
  const height = Number(candidate?.height) || 0;
  const pixels = width && height ? Math.min(width, height) : parseQualityPixels(candidate?.quality);
  const codec = String(candidate?.codec || '').toLowerCase();
  const codecRank = ['h264', 'avc', 'avc1'].includes(codec) ? 0
    : ['hevc', 'h265', 'hvc1', 'hev1', 'bytevc1'].includes(codec) ? 1 : 2;
  return { pixels, codecRank };
}

function comparePlayQuality(a, b) {
  const left = playCandidateScore(a);
  const right = playCandidateScore(b);
  return right.pixels - left.pixels || left.codecRank - right.codecRank;
}

async function pickReachable(play, {
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  signal,
  probe = probePlayHost,
  now = Date.now,
} = {}) {
  const groups = new Map();
  const needsKey = Boolean(play.contentKey || play.spadeA);
  for (const candidate of playCandidates(play)) {
    const target = playHostTarget(candidate.url);
    if (!target) continue;
    const merged = selectPlayCandidate(play, candidate);
    if (needsKey && !merged.contentKey && !merged.spadeA) continue;
    const existing = groups.get(target.key);
    if (!existing || comparePlayQuality(merged, existing) < 0) groups.set(target.key, merged);
  }
  if (!groups.size) return null;
  const current = now();
  const allTargets = [...groups.values()];
  let targets = allTargets.filter(candidate => !isPlayHostBlacklisted(candidate.url, { now: () => current }));
  if (!targets.length) targets = allTargets;
  if (!targets.length) return null;
  const results = await Promise.all(targets.map(async (candidate) => {
    let reachable = false;
    try {
      reachable = Boolean(await probe(candidate.url, { timeoutMs, signal }));
    } catch {
      reachable = false;
    }
    if (signal?.aborted) return { candidate, reachable: false };
    if (reachable) forgetPlayHostFailure(candidate.url);
    else rememberPlayHostFailure(candidate.url, { now: () => current });
    return { candidate, reachable };
  }));
  const reachable = results.filter(item => item.reachable).map(item => item.candidate);
  if (!reachable.length) return null;
  reachable.sort(comparePlayQuality);
  return reachable[0];
}

module.exports = {
  DEFAULT_PROBE_TIMEOUT_MS,
  PLAY_HOST_BLACKLIST_TTL_MS,
  isPlayHostBlacklisted,
  rememberPlayHostFailure,
  forgetPlayHostFailure,
  clearPlayHostBlacklist,
  playHostTarget,
  probePlayHost,
  playCandidates,
  playSourceCandidates,
  directPlaybackUrl,
  selectPlayCandidate,
  pickReachable,
};
