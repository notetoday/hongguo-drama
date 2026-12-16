const assert = require('node:assert/strict');
const { test } = require('node:test');
const { deferred, loadNative } = require('./hongguo-cancellation-fixture.cjs');
const { selectPlayCandidate } = require('./play-fallback');

const dead = 'https://dead.example.com/video.mp4';
const live = 'https://live.example.com/video.mp4';

test('parallel providers start together and first usable source wins', async () => {
    const slow = deferred();
    const signals = {};
    const native = loadNative({
        sourceOrder: ['openhongguo', 'app'],
        openhongguoFetch: async (_vid, options) => {
            signals.openhongguo = options.signal;
            return slow.promise;
        },
        appFetch: async (_vid, options) => {
            signals.app = options.signal;
            return { url: live, source: 'app', vid: '11' };
        },
    });
    const result = await native.fetchPlayUrlSingle('11', '1', { quality: '1080p' });
    assert.equal(result.url, live);
    assert.equal(result.source, 'app');
    assert.ok(signals.openhongguo instanceof AbortSignal);
    assert.equal(signals.openhongguo.aborted, true);
    assert.equal(signals.app.aborted, false);
    slow.resolve(null);
});

test('a provider-local cancellation does not abort other parallel providers', async () => {
    const native = loadNative({
        sourceOrder: ['openhongguo', 'app'],
        openhongguoFetch: async () => {
            throw Object.assign(new Error('已取消 App 片源请求'), { code: 'ERR_CANCELED' });
        },
        appFetch: async () => ({ url: live, source: 'app', vid: '11' }),
    });
    const result = await native.fetchPlayUrlSingle('11', '1', { quality: '1080p' });
    assert.equal(result.url, live);
    assert.equal(result.source, 'app');
});

test('unreachable provider result falls through to the next provider in one call', async () => {
    const providers = [];
    const native = loadNative({
        sourceOrder: ['openhongguo', 'app'],
        openhongguoFetch: async () => ({ url: dead, source: 'openhongguo', vid: '11' }),
        appFetch: async () => ({ url: live, source: 'app', vid: '11', spadeA: 'key' }),
    });
    const result = await native.fetchPlayUrlSingle('11', '1', {
        quality: '1080p',
        selectPlay: async (play, provider) => {
            providers.push(provider);
            return provider === 'app' ? selectPlayCandidate(play, { ...play, url: live }) : null;
        },
    });
    assert.equal(result.url, live);
    assert.equal(result.source, 'app');
    assert.deepEqual(providers, ['openhongguo', 'app']);
});

test('all unreachable providers report SOURCE_UNREACHABLE without caching the failure', async () => {
    let openCalls = 0;
    let appCalls = 0;
    const native = loadNative({
        sourceOrder: ['openhongguo', 'app'],
        openhongguoFetch: async () => { openCalls++; return { url: dead, source: 'openhongguo', vid: '11' }; },
        appFetch: async () => { appCalls++; return { url: dead, source: 'app', vid: '11' }; },
    });
    const options = { quality: '1080p', selectPlay: async () => null };
    const first = await native.fetchPlayUrlSingle('11', '1', options);
    assert.equal(first.url, null);
    assert.equal(first.code, 'SOURCE_UNAVAILABLE');
    assert.deepEqual(first.sources.filter(item => item.code === 'SOURCE_UNREACHABLE').map(item => item.source), ['openhongguo', 'app']);
    const second = await native.fetchPlayUrlSingle('11', '1', options);
    assert.equal(second.code, 'SOURCE_UNAVAILABLE');
    assert.equal(openCalls, 2);
    assert.equal(appCalls, 2);
});

test('cached provider result is re-verified and refetched when its node goes down', async () => {
    let appCalls = 0;
    const urls = ['https://first.example.com/video.mp4', 'https://second.example.com/video.mp4'];
    const native = loadNative({
        sourceOrder: ['app'],
        appFetch: async () => {
            appCalls++;
            return { url: urls[appCalls - 1], source: 'app', vid: '11' };
        },
    });
    const accepted = [];
    const first = await native.fetchPlayUrlSingle('11', '1', {
        quality: '1080p',
        selectPlay: async (play, provider) => { accepted.push(provider); return play; },
    });
    assert.equal(first.url, urls[0]);
    assert.equal(appCalls, 1);
    const decisions = [null, 'accept'];
    const second = await native.fetchPlayUrlSingle('11', '1', {
        quality: '1080p',
        selectPlay: async (play, provider) => {
            accepted.push(provider);
            return decisions.shift() === 'accept' ? play : null;
        },
    });
    assert.equal(second.url, urls[1]);
    assert.equal(appCalls, 2);
    assert.deepEqual(accepted, ['app', 'app', 'app']);
});

test('public fallback results bypass reachability probing', async () => {
    const native = loadNative({
        sourceOrder: ['app'],
        appFetch: async () => ({ url: dead, source: 'app', vid: '11', publicFallback: true }),
    });
    const result = await native.fetchPlayUrlSingle('11', '1', {
        quality: '1080p',
        selectPlay: async () => assert.fail('public fallback must not be probed'),
    });
    assert.equal(result.url, dead);
    assert.equal(result.publicFallback, true);
});


test('excludeWeb removes the web fallback from the configured order', async () => {
    const native = loadNative({ sourceOrder: ['web'] });
    const result = await native.fetchPlayUrlSingle('11', '1', { quality: '720p', excludeWeb: true });
    assert.equal(result.url, null);
    assert.equal(result.code, 'SOURCE_UNAVAILABLE');
});
