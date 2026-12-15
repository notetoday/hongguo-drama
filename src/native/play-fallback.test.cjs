const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const {
  playHostTarget,
  probePlayHost,
  playCandidates,
  playSourceCandidates,
  selectPlayCandidate,
  pickReachable,
} = require('./play-fallback');

function fakeSocket(outcome) {
  const socket = new EventEmitter();
  socket.destroy = () => {};
  setTimeout(() => {
    if (outcome === 'connect') socket.emit('connect');
    else if (outcome === 'error') socket.emit('error', new Error('connection refused'));
  }, 1);
  return socket;
}

test('play fallback host target rejects non-public and unsupported URLs', () => {
  assert.equal(playHostTarget('http://10.0.0.1/video.mp4'), null);
  assert.equal(playHostTarget('http://127.0.0.1/video.mp4'), null);
  assert.equal(playHostTarget('http://localhost/video.mp4'), null);
  assert.equal(playHostTarget('ftp://cdn.example.com/video.mp4'), null);
  assert.equal(playHostTarget('not a url'), null);
  assert.deepEqual(playHostTarget('https://qznovelvod.com/video.mp4'), {
    host: 'qznovelvod.com',
    port: 443,
    key: 'qznovelvod.com:443',
  });
  assert.deepEqual(playHostTarget('http://fqnovelvod.com:8080/video.mp4'), {
    host: 'fqnovelvod.com',
    port: 8080,
    key: 'fqnovelvod.com:8080',
  });
});

test('probePlayHost rejects unsafe URLs without opening a socket', async () => {
  assert.equal(await probePlayHost('http://127.0.0.1/video.mp4'), false);
  assert.equal(await probePlayHost('ftp://qznovelvod.com/video.mp4'), false);
  assert.equal(await probePlayHost('not a url'), false);
});

test('probePlayHost starts the connect timeout only after DNS resolves', async () => {
  const lookup = (hostname, options, callback) => {
    setTimeout(() => callback(null, '93.184.216.34', 4), 40);
  };
  const connect = () => fakeSocket('connect');
  const result = await probePlayHost('https://qznovelvod.com/video.mp4', {
    timeoutMs: 20, dnsTimeoutMs: 500, lookup, connect,
  });
  assert.equal(result, true);
});

test('probePlayHost does not cache failed probes', async () => {
  const lookup = (hostname, options, callback) => callback(null, '93.184.216.34', 4);
  let attempts = 0;
  const connect = () => {
    attempts += 1;
    return fakeSocket(attempts === 1 ? 'error' : 'connect');
  };
  assert.equal(await probePlayHost('https://qznovelvod.com/video.mp4', { lookup, connect, timeoutMs: 200 }), false);
  assert.equal(await probePlayHost('https://qznovelvod.com/video.mp4', { lookup, connect, timeoutMs: 200 }), true);
  assert.equal(attempts, 2);
});

test('probePlayHost times out slow DNS and honors pre-aborted signals', async () => {
  let connected = 0;
  const connect = () => {
    connected += 1;
    return fakeSocket('connect');
  };
  const never = () => {};
  assert.equal(await probePlayHost('https://qznovelvod.com/video.mp4', {
    lookup: never, connect, dnsTimeoutMs: 20,
  }), false);
  const controller = new AbortController();
  controller.abort();
  assert.equal(await probePlayHost('https://qznovelvod.com/video.mp4', {
    lookup: never, connect, signal: controller.signal,
  }), false);
  assert.equal(connected, 0);
});

test('probePlayHost aborts an in-flight connection and destroys the socket', async () => {
  const lookup = (hostname, options, callback) => callback(null, '93.184.216.34', 4);
  const controller = new AbortController();
  let destroyed = false;
  const socket = new EventEmitter();
  socket.destroy = () => { destroyed = true; };
  const pending = probePlayHost('https://qznovelvod.com/video.mp4', {
    lookup, connect: () => socket, signal: controller.signal, timeoutMs: 5000,
  });
  controller.abort();
  assert.equal(await pending, false);
  assert.equal(destroyed, true);
});

test('playCandidates merges variants and custom candidates without duplicate URLs', () => {
  const play = {
    url: 'https://a.example.com/1.mp4',
    variants: [
      { url: 'https://a.example.com/1.mp4' },
      { url: 'https://b.example.com/1.mp4' },
    ],
    candidates: [
      { url: 'https://b.example.com/1.mp4' },
      { url: 'https://c.example.com/1.mp4' },
    ],
  };
  assert.deepEqual(playCandidates(play).map(item => item.url), [
    'https://a.example.com/1.mp4',
    'https://b.example.com/1.mp4',
    'https://c.example.com/1.mp4',
  ]);
});

test('selectPlayCandidate keeps fresh metadata and drops stale decryption keys', () => {
  const base = {
    url: 'https://a.example.com/1.mp4',
    contentKey: 'old-key',
    spadeA: 'old-spade',
    variants: [{ url: 'https://b.example.com/1.mp4' }],
    source: 'app',
  };
  const plain = selectPlayCandidate(base, {
    url: 'https://b.example.com/1.mp4',
    source: 'app',
  });
  assert.equal(plain.url, 'https://b.example.com/1.mp4');
  assert.equal('contentKey' in plain, false);
  assert.equal('spadeA' in plain, false);
  assert.equal(plain.variants.length, 1);

  const keyed = selectPlayCandidate(base, {
    url: 'https://c.example.com/1.mp4',
    contentKey: 'new-key',
    spadeA: null,
  });
  assert.equal(keyed.contentKey, 'new-key');
  assert.equal(keyed.spadeA, null);

  const baseOnly = selectPlayCandidate(base, base);
  assert.equal(baseOnly.contentKey, 'old-key');
  assert.equal(baseOnly.spadeA, 'old-spade');
});

test('pickReachable deduplicates host probes and supports custom candidates', async () => {
  const calls = [];
  const probe = async (url, options) => {
    calls.push({ url, options });
    return url.includes('b.example.com');
  };
  const play = {
    url: 'https://a.example.com/1.mp4',
    variants: [
      { url: 'https://a.example.com/2.mp4' },
      { url: 'https://b.example.com/1.mp4' },
    ],
    candidates: [{ url: 'https://c.example.com/1.mp4' }],
  };
  const signal = new AbortController().signal;
  const chosen = await pickReachable(play, { probe, signal, timeoutMs: 1234 });
  assert.equal(chosen.url, 'https://b.example.com/1.mp4');
  assert.deepEqual(calls.map(call => call.url), [
    'https://a.example.com/1.mp4',
    'https://b.example.com/1.mp4',
    'https://c.example.com/1.mp4',
  ]);
  assert.equal(calls[0].options.timeoutMs, 1234);
  assert.equal(calls[0].options.signal, signal);
});

test('playSourceCandidates tries each host once before same-host alternates', () => {
  const play = {
    url: 'https://a.example.com/1.mp4',
    contentKey: 'k1',
    variants: [
      { url: 'https://a.example.com/2.mp4', contentKey: 'k2' },
      { url: 'https://b.example.com/1.mp4', contentKey: 'k3' },
      { url: 'https://b.example.com/2.mp4', contentKey: 'k4' },
      { url: 'https://c.example.com/1.mp4' },
    ],
  };
  const candidates = playSourceCandidates(play);
  assert.deepEqual(candidates.map(item => item.url), [
    'https://a.example.com/1.mp4',
    'https://b.example.com/1.mp4',
    'https://a.example.com/2.mp4',
    'https://b.example.com/2.mp4',
  ]);
  assert.equal(candidates[0].contentKey, 'k1');
  assert.equal(candidates[2].contentKey, 'k2');
  assert.deepEqual(playSourceCandidates({ url: '' }), []);
});

test('pickReachable handles probe errors and returns null when nothing is reachable', async () => {
  const play = {
    url: 'https://a.example.com/1.mp4',
    candidates: [{ url: 'https://b.example.com/1.mp4' }],
  };
  const result = await pickReachable(play, {
    probe: async (url) => {
      if (url.includes('a.example.com')) throw new Error('probe failed');
      return false;
    },
  });
  assert.equal(result, null);
  assert.equal(await pickReachable({ url: 'http://127.0.0.1/video.mp4' }), null);
});
