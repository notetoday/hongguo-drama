const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  cacheBaseOf,
  parseCacheBase,
  isValidCacheIdentity,
} = require('./cache-files');

test('cacheBaseOf recognizes cache artifacts and ignores dot files', () => {
  assert.equal(cacheBaseOf('123_456_direct.mp4'), '123_456_direct');
  assert.equal(cacheBaseOf('123_456_hq1080u24m3veryfast.dec.mp4'), '123_456_hq1080u24m3veryfast');
  assert.equal(cacheBaseOf('123_456_hq1080u24m3veryfast.part.mp4'), '123_456_hq1080u24m3veryfast');
  assert.equal(cacheBaseOf('123_456_hq1080u24m3veryfast.hls'), '123_456_hq1080u24m3veryfast');
  assert.equal(cacheBaseOf('123_456_hq1080u24m3veryfast.part.hls'), '123_456_hq1080u24m3veryfast');
  assert.equal(cacheBaseOf('.active-server-5173.json'), '');
  assert.equal(cacheBaseOf('update-restart.log'), '');
});

test('parseCacheBase validates sid, vid and tag segments', () => {
  assert.deepEqual(parseCacheBase('123_456_hq1080u24m3veryfast'), {
    sid: '123',
    vid: '456',
    tag: 'hq1080u24m3veryfast',
  });
  assert.deepEqual(parseCacheBase('123_ep-1_v2_direct'), {
    sid: '123',
    vid: 'ep-1_v2',
    tag: 'direct',
  });
  assert.equal(parseCacheBase('.active-server-5173'), null);
  assert.equal(parseCacheBase('123_456'), null);
  assert.equal(parseCacheBase('abc_456_direct'), null);
  assert.equal(parseCacheBase('123__direct'), null);
  assert.equal(parseCacheBase('123_456_'), null);
  assert.equal(parseCacheBase('123_456_bad-tag'), null);
  assert.equal(parseCacheBase('../123_456_direct'), null);
});

test('isValidCacheIdentity rejects empty and malformed identities', () => {
  assert.equal(isValidCacheIdentity('123', '456', 'direct'), true);
  assert.equal(isValidCacheIdentity('', '', ''), false);
  assert.equal(isValidCacheIdentity('123', '', 'direct'), false);
  assert.equal(isValidCacheIdentity('123', '456', ''), false);
  assert.equal(isValidCacheIdentity('123', '456', '../x'), false);
});
