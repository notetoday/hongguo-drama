const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fetchPlaySourceStaged } = require('./play-source-flow');

test('staged source flow returns a cached first extraction without extra calls', async () => {
  const calls = [];
  const result = await fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: new AbortController().signal,
    fetchPlayUrlSingle: async (vid, sid, options) => {
      calls.push(options);
      return { url: 'https://live.example.com/1.mp4', source: 'app' };
    },
  });
  assert.equal(result.play.url, 'https://live.example.com/1.mp4');
  assert.equal(result.extractions, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].quality, '720p');
  assert.equal(calls[0].excludeWeb, true);
});

test('staged source flow races auto and forced refresh before falling back to web', async () => {
  const calls = [];
  const pending = [];
  let resolveAuto;
  let resolveForced;
  let resolveWeb;
  const resultPromise = fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: new AbortController().signal,
    fetchPlayUrlSingle: async (vid, sid, options) => {
      calls.push(options);
      if (options.webOnly) {
        return new Promise(resolve => { resolveWeb = resolve; });
      }
      if (options.quality === 'auto') {
        return new Promise(resolve => { resolveAuto = resolve; pending.push(resolve); });
      }
      if (options.quality === '720p' && options.force) {
        return new Promise(resolve => { resolveForced = resolve; pending.push(resolve); });
      }
      return null;
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(call => call.webOnly).length, 0);
  assert.equal(calls[1].force, false);
  assert.equal(calls[2].force, true);
  resolveAuto(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3);
  resolveForced(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 4);
  assert.equal(calls[3].webOnly, true);
  resolveWeb({ url: 'https://web.example.com/1.mp4', source: 'web' });
  const result = await resultPromise;
  assert.equal(result.play.url, 'https://web.example.com/1.mp4');
  assert.equal(result.play.source, 'web');
  assert.equal(result.extractions, 4);
});

test('staged source flow cancels the losing extraction when an App source wins', async () => {
  const calls = [];
  const result = await fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: new AbortController().signal,
    fetchPlayUrlSingle: async (vid, sid, options) => {
      calls.push(options);
      if (options.quality === '720p' && !options.force) return null;
      if (options.quality === 'auto') return { url: 'https://win.example.com/1.mp4', source: 'app' };
      return new Promise(() => {});
    },
  });
  assert.equal(result.play.url, 'https://win.example.com/1.mp4');
  assert.equal(calls.length, 3);
  assert.equal(calls.some(call => call.webOnly), false);
});

test('staged source flow respects its total budget and fails fast', async () => {
  const started = Date.now();
  const result = await fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: new AbortController().signal,
    budgetMs: 40,
    fetchPlayUrlSingle: async () => new Promise(() => {}),
  });
  assert.equal(result.play, null);
  assert.equal(result.timedOut, true);
  assert.ok(result.extractions <= 4);
  assert.ok(Date.now() - started < 500);
});

test('staged source flow starts web fallback before hanging App extractions exhaust the budget', async () => {
  const calls = [];
  const started = Date.now();
  const result = await fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: new AbortController().signal,
    budgetMs: 3200,
    fetchPlayUrlSingle: async (vid, sid, options) => {
      calls.push(options);
      if (options.webOnly) return { url: 'https://web.example.com/fast.mp4', source: 'web' };
      if (options.quality === '720p' && !options.force) return { url: null, code: 'EMPTY_RESPONSE' };
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ERR_CANCELED' })), { once: true });
      });
    },
  });
  assert.equal(result.play.url, 'https://web.example.com/fast.mp4');
  assert.equal(result.play.source, 'web');
  assert.equal(result.timedOut, false);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].webOnly, true);
  assert.ok(Date.now() - started < 1500);
});

test('staged source flow keeps the aggregated failure instead of a trailing web-only failure', async () => {
  const appFailure = {
    url: null,
    code: 'SOURCE_UNAVAILABLE',
    error: 'App 节点失败',
    sources: [{ source: 'app', code: 'EMPTY_RESPONSE', message: '空响应' }],
  };
  const webFailure = {
    url: null,
    code: 'PUBLIC_ACCESS_LIMITED',
    error: '官网公开兜底接口未返回有效片源',
  };
  const result = await fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: new AbortController().signal,
    fetchPlayUrlSingle: async (vid, sid, options) => {
      if (options.webOnly) return webFailure;
      if (options.quality === '720p' && !options.force) return appFailure;
      return appFailure;
    },
  });
  assert.equal(result.play, null);
  assert.equal(result.lastResult, appFailure);
});

test('staged source flow propagates caller cancellation', async () => {
  const controller = new AbortController();
  const pending = fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: controller.signal,
    fetchPlayUrlSingle: async () => new Promise(() => {}),
  });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, error => error.code === 'ERR_CANCELED');
});

test('staged source flow forwards preferH264 to every extraction', async () => {
  const calls = [];
  const result = await fetchPlaySourceStaged({
    vid: '1',
    sid: '2',
    signal: new AbortController().signal,
    preferH264: true,
    fetchPlayUrlSingle: async (vid, sid, options) => {
      calls.push(options);
      if (options.webOnly) return { url: 'https://web.example.com/1.mp4', source: 'web' };
      if (options.quality === '720p' && !options.force) return null;
      return new Promise(() => {});
    },
    budgetMs: 3200,
  });
  assert.equal(result.play.url, 'https://web.example.com/1.mp4');
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.preferH264 === true));
});
