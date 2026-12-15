const net = require('node:net');
const { isPublicMediaUrl, webMediaRequestOptions } = require('./web-media-guard');

const DEFAULT_PROBE_TIMEOUT_MS = 3000;
const DEFAULT_DNS_TIMEOUT_MS = 6000;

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
    let socket = null;
    let timer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (socket) { try { socket.destroy(); } catch {} }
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
      const first = Array.isArray(address) ? address[0] : null;
      const host = first ? first.address : address;
      if (error || !host) return finish(false);
      timer = setTimeout(() => finish(false), connectTimeout);
      try {
        socket = open({ host, port: target.port, family: first?.family ?? family });
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
      } catch {
        finish(false);
      }
    };
    try {
      resolveHost(target.host, {}, onResolved);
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
  playSourceCandidates,
  selectPlayCandidate,
  pickReachable,
};
