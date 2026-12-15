const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  playHostTarget,
  probePlayHost,
  playCandidates,
  selectPlayCandidate,
  pickReachable,
} = require('./play-fallback');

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
