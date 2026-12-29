const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  isLockedEpisodeFailure,
  isRetryableSourceFetchFailure,
} = require('./source-failure-policy');

test('transient upstream failures stay retryable instead of locking the episode', () => {
  for (const code of ['EMPTY_RESPONSE', 'BUSINESS_REJECTED', 'NO_PLAYABLE_SOURCE', 'TIMEOUT', 'NETWORK_ERROR']) {
    assert.equal(isLockedEpisodeFailure({ code }), false, code);
    assert.equal(isRetryableSourceFetchFailure({ code }, false), true, code);
  }
  assert.equal(isRetryableSourceFetchFailure({ code: 'SOURCE_UNAVAILABLE', sources: [
    { code: 'EMPTY_RESPONSE' }, { code: 'PUBLIC_ACCESS_LIMITED' },
  ] }, false), true);
});

test('all locked sources stop retries and report a locked episode', () => {
  const failure = {
    code: 'SOURCE_UNAVAILABLE',
    sources: [{ code: 'PUBLIC_ACCESS_LIMITED' }, { code: 'HTTP_404' }],
  };
  assert.equal(isLockedEpisodeFailure(failure), true);
  assert.equal(isRetryableSourceFetchFailure(failure, false), false);
  assert.equal(isLockedEpisodeFailure({ code: 'PREVIEW_ONLY' }), true);
});

test('deterministic key and quality failures do not burn retry rounds', () => {
  for (const code of ['BAD_KEY', 'ERR_CANCELED', 'QUALITY_UNAVAILABLE', 'NO_COMPATIBLE_SOURCE']) {
    assert.equal(isRetryableSourceFetchFailure({ code }, false), false, code);
  }
  assert.equal(isRetryableSourceFetchFailure({ code: 'PUBLIC_ACCESS_LIMITED' }, true), false);
  assert.equal(isRetryableSourceFetchFailure({}, true), true);
});
