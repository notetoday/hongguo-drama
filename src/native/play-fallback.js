const net = require('node:net');
const { isPublicMediaUrl, webMediaRequestOptions } = require('./web-media-guard');

const DEFAULT_PROBE_TIMEOUT_MS = 3000;
const PROBE_CACHE_TTL_MS = 15000;
const PROBE_CACHE_LIMIT = 256;
const probeCache = new Map();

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

function probePlayHost(rawUrl, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, signal } = {}) {
  const target = playHostTarget(rawUrl);
  if (!target) return Promise.resolve(false);
  const cached = probeCache.get(target.key);
  if (cached && cached.expires > Date.now()) return Promise.resolve(cached.ok);
  if (signal?.aborted) return Promise.resolve(false);
  let lookup;
  try { lookup = webMediaRequestOptions(rawUrl).lookup; } catch { return Promise.resolve(false); }
  return new Promise((resolve) => {
    let settled = false;
    let socket = null;
    let timer = null;
    const finish = (ok, cacheable = true) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (socket) { try { socket.destroy(); } catch {} }
      signal?.removeEventListener('abort', onAbort);
      if (cacheable) {
        probeCache.delete(target.key);
        probeCache.set(target.key, { ok, expires: Date.now() + PROBE_CACHE_TTL_MS });
        if (probeCache.size > PROBE_CACHE_LIMIT) probeCache.delete(probeCache.keys().next().value);
      }
      resolve(ok);
    };
    const onAbort = () => finish(false, false);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return finish(false, false);
    timer = setTimeout(() => finish(false), Math.max(1, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS));
    try {
      socket = net.connect({ host: target.host, port: target.port, lookup });
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    } catch {
      finish(false);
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

function selectPlayCandidate(base, candidate) {
  const next = { ...base, ...candidate };
  if (!Object.hasOwn(candidate, 'contentKey')) delete next.contentKey;
  if (!Object.hasOwn(candidate, 'spadeA')) delete next.spadeA;
  return next;
}

async function pickReachable(play, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, signal, probe = probePlayHost } = {}) {
  const unique = [];
  const seenHosts = new Set();
  for (const candidate of playCandidates(play)) {
    const target = playHostTarget(candidate.url);
    if (!target || seenHosts.has(target.key)) continue;
    seenHosts.add(target.key);
    unique.push(candidate);
  }
  if (!unique.length) return null;
  const results = await Promise.all(unique.map(async (candidate) => {
    try {
      return Boolean(await probe(candidate.url, { timeoutMs, signal }));
    } catch {
      return false;
    }
  }));
  const index = results.findIndex(Boolean);
  return index >= 0 ? unique[index] : null;
}

module.exports = {
  DEFAULT_PROBE_TIMEOUT_MS,
  playHostTarget,
  probePlayHost,
  playCandidates,
  selectPlayCandidate,
  pickReachable,
};
