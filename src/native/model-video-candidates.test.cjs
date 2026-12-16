const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadNative } = require('./hongguo-cancellation-fixture.cjs');

const vid = '7711686111189290009';

function apiFixture(videoModel, { preferH264 } = {}) {
    const calls = [];
    const native = loadNative({
        sourceOrder: ['app'],
        appFetch: async () => { throw Object.assign(new Error('app down'), { code: 'NO_PLAYABLE_SOURCE' }); },
        axios: {
            post: async (url, body) => {
                calls.push({ url, body });
                return {
                    status: 200,
                    headers: {},
                    data: Buffer.from(JSON.stringify({ code: 0, data: { [vid]: { video_model: videoModel } } })),
                };
            },
        },
    });
    return {
        calls,
        fetch: options => native.fetchPlayUrlSingle(vid, '1', {
            quality: 'auto', preferH264, ...options,
        }),
    };
}

test('备用 API 收集主地址与全部备用 CDN 候选并按原顺序去重', async () => {
    const f = apiFixture({
        video_list: {
            hd: {
                codec_type: 'h264', vwidth: 1080, vheight: 1920, quality_desc: '1080p',
                main_url: 'https://qznovelvod.com/main.mp4',
                backup_url: 'https://fqnovelvod.com/backup.mp4',
                backup_url_1: 'https://douyinvod.com/backup1.mp4',
                backup_url_list: [
                    'https://qznovelvod.com/main.mp4',
                    'https://fqnovelvod.com/backup.mp4',
                    'https://fqnovelvod.com/list.mp4',
                ],
                encrypt_info: { spade_a: 'SPADE' },
            },
        },
    });
    const result = await f.fetch();
    assert.equal(f.calls.length, 1);
    assert.equal(new URL(f.calls[0].url).pathname, '/novel/player/multi_video_model/preload/v1');
    assert.equal(result.source, 'api');
    assert.equal(result.url, 'https://qznovelvod.com/main.mp4');
    assert.equal(result.spadeA, 'SPADE');
    assert.equal(result.codec, 'h264');
    assert.equal(result.quality, '1080p');
    assert.equal(result.width, 1080);
    assert.equal(result.height, 1920);
    assert.deepEqual(result.variants.map(item => item.url), [
        'https://qznovelvod.com/main.mp4',
        'https://fqnovelvod.com/backup.mp4',
        'https://douyinvod.com/backup1.mp4',
        'https://fqnovelvod.com/list.mp4',
    ]);
});

test('备用 API 过滤非白名单域名、端口、凭据与非 http(s) 地址', async () => {
    const f = apiFixture({
        video_list: {
            hd: {
                codec_type: 'h264', vwidth: 1080, vheight: 1920,
                main_url: 'https://evil.example.com/x.mp4',
                backup_url: 'https://qznovelvod.com:8443/port.mp4',
                backup_url_1: 'https://user:pass@qznovelvod.com/creds.mp4',
                backup_url_list: [
                    'ftp://qznovelvod.com/ftp.mp4',
                    'javascript:alert(1)',
                    '/relative.mp4',
                    'https://fqnovelvod.com/ok.mp4',
                ],
            },
        },
    });
    const result = await f.fetch();
    assert.equal(result.url, 'https://fqnovelvod.com/ok.mp4');
    assert.deepEqual(result.variants.map(item => item.url), ['https://fqnovelvod.com/ok.mp4']);
});

test('备用 API 拒绝所有候选不可用时记录 api 失败且不回传地址', async () => {
    const f = apiFixture({
        video_list: {
            hd: { codec_type: 'h264', main_url: 'https://evil.example.com/x.mp4' },
        },
    });
    const result = await f.fetch();
    assert.equal(result.url, null);
    assert.equal(result.code, 'SOURCE_UNAVAILABLE');
    assert.ok(result.sources.some(item => item.source === 'api'));
});

test('备用 API 同清晰度层保留全部编码与 CDN 候选，主选兼容 H.264', async () => {
    const f = apiFixture({
        video_list: {
            hevc: {
                codec_type: 'hevc', vwidth: 1080, vheight: 1920, quality_desc: '1080p',
                main_url: 'https://qznovelvod.com/hevc.mp4', encrypt_info: { spade_a: 'HEVCKEY' },
            },
            h264: {
                codec_type: 'h264', vwidth: 1080, vheight: 1920, quality_desc: '1080p',
                main_url: 'https://fqnovelvod.com/h264.mp4',
                backup_url: 'https://douyinvod.com/h264-backup.mp4', encrypt_info: { spade_a: 'H264KEY' },
            },
            sd: {
                codec_type: 'h264', vwidth: 720, vheight: 1280, quality_desc: '720p',
                main_url: 'https://qznovelvod.com/sd.mp4',
            },
        },
    });
    const result = await f.fetch();
    assert.equal(result.codec, 'h264');
    assert.equal(result.url, 'https://fqnovelvod.com/h264.mp4');
    assert.equal(result.spadeA, 'H264KEY');
    assert.deepEqual(result.variants.map(item => [item.codec, item.url]), [
        ['h264', 'https://fqnovelvod.com/h264.mp4'],
        ['h264', 'https://douyinvod.com/h264-backup.mp4'],
        ['hevc', 'https://qznovelvod.com/hevc.mp4'],
    ]);
    assert.ok(result.variants.every(item => item.quality === '1080p'));
    assert.ok(result.variants.every(item => item.width === 1080 && item.height === 1920));
});

test('备用 API preferH264 先比较编码兼容性', async () => {
    const model = {
        video_list: {
            hevc: {
                codec_type: 'hevc', vwidth: 1080, vheight: 1920, quality_desc: '1080p',
                main_url: 'https://qznovelvod.com/hevc.mp4',
            },
            h264: {
                codec_type: 'h264', vwidth: 720, vheight: 1280, quality_desc: '720p',
                main_url: 'https://fqnovelvod.com/h264.mp4',
            },
        },
    };
    const preferred = await apiFixture(model, { preferH264: true }).fetch();
    assert.equal(preferred.url, 'https://fqnovelvod.com/h264.mp4');
    assert.equal(preferred.codec, 'h264');
    assert.equal(preferred.quality, '720p');
    assert.equal(preferred.width, 720);
    assert.equal(preferred.height, 1280);
    const normal = await apiFixture(model, { preferH264: false }).fetch();
    assert.equal(normal.url, 'https://qznovelvod.com/hevc.mp4');
    assert.equal(normal.codec, 'hevc');
});

test('备用 API 接受对象形式的 video_model 并兼容 quality_desc 与条目级尺寸', async () => {
    const f = apiFixture({
        video_list: {
            fhd: {
                codec_type: 'h264', width: 1080, height: 1920, quality_desc: 'FHD',
                main_url: 'https://qznovelvod.com/object.mp4',
            },
        },
    });
    const result = await f.fetch();
    assert.equal(result.url, 'https://qznovelvod.com/object.mp4');
    assert.equal(result.quality, 'FHD');
    assert.equal(result.width, 1080);
    assert.equal(result.height, 1920);
    assert.equal(result.variants.length, 1);
});

test('备用 API 在 allowLowerQuality 下返回最佳候选并保留 variants', async () => {
    const f = apiFixture({
        video_list: {
            1080: {
                codec_type: 'h264', vwidth: 1080, vheight: 1920,
                main_url: 'https://qznovelvod.com/a.mp4',
                backup_url_1: 'https://fqnovelvod.com/b.mp4',
            },
        },
    });
    const result = await f.fetch({ quality: '720p', allowLowerQuality: true });
    assert.equal(result.url, 'https://qznovelvod.com/a.mp4');
    assert.deepEqual(result.variants.map(item => item.url), [
        'https://qznovelvod.com/a.mp4',
        'https://fqnovelvod.com/b.mp4',
    ]);
});

test('App 取源成功时不会请求备用 API', async () => {
    const posts = [];
    const native = loadNative({
        sourceOrder: ['app'],
        appFetch: async () => ({ url: 'https://qznovelvod.com/app.mp4', source: 'app', vid }),
        axios: { post: async (...args) => { posts.push(args); return { status: 200, headers: {}, data: '' }; } },
    });
    const result = await native.fetchPlayUrlSingle(vid, '1', { quality: 'auto' });
    assert.equal(result.url, 'https://qznovelvod.com/app.mp4');
    assert.equal(posts.length, 0);
});
