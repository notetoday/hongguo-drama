'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

function loadHongguo({ appRace, appSource, axios } = {}) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./hongguo'), 'utf8'), {
    module, Buffer, URL, AbortSignal, AbortController, setTimeout, clearTimeout, console, process: { env: {} },
    require(name) {
      if (name === './app-race-source') return appRace;
      if (name === './app-source') return appSource;
      if (name === 'axios') return axios || (async () => { throw new Error('unexpected axios'); });
      return require(name);
    },
  }, { filename: require.resolve('./hongguo') });
  return module.exports;
}

function accountAuth() {
  return {
    Cookie: 'sessionid=test-session; passport_csrf_token=csrf-from-cookie',
    'x-tt-token': 'tt-token-value',
    'x-tt-passport-csrf-token': 'csrf-header',
    'x-unexpected': 'must-not-forward',
  };
}

test('logged-in account retries App sources with account headers after anonymous empty responses', async () => {
  const calls = [];
  const appSource = {
    async fetchAppPlayUrl(vid, options) {
      calls.push({ provider: 'app', options });
      if (!options.accountHeaders) throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
      return { url: 'https://cdn.example/account-app.mp4', source: 'app', width: 720, height: 1280, quality: '720p' };
    },
  };
  const appRace = {
    async fetchAppRacePlayUrl(vid, options) {
      calls.push({ provider: 'app_race', options });
      if (!options.accountHeaders) throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
      return { url: 'https://cdn.example/account-race.mp4', source: 'app', sourceProvider: 'app_race', width: 720, height: 1280, quality: '720p' };
    },
  };
  const hongguo = loadHongguo({ appRace, appSource });
  hongguo.setAccountAuth(accountAuth());

  const result = await hongguo.fetchPlayUrlSingle('101', '200', {
    quality: '720p', allowLowerQuality: true, sourceOrder: ['app_race', 'app'], excludeWeb: true,
  });
  assert.equal(result.url, 'https://cdn.example/account-race.mp4');
  assert.equal(result.accountFallback, true);
  const anonymous = calls.filter(call => !call.options.accountHeaders);
  const authenticated = calls.filter(call => call.options.accountHeaders);
  assert.equal(anonymous.length, 2);
  assert.ok(authenticated.length >= 1);
  for (const call of authenticated) {
    assert.equal(call.options.accountHeaders.Cookie, accountAuth().Cookie);
    assert.equal(call.options.accountHeaders['x-tt-token'], 'tt-token-value');
    assert.equal(call.options.accountHeaders['x-tt-passport-csrf-token'], 'csrf-header');
    assert.equal(call.options.accountHeaders['x-unexpected'], undefined);
  }
  assert.equal(calls.find(call => call.provider === 'app_race' && call.options.accountHeaders).options.bypassCache, true);
});

test('account fallback failure keeps the original anonymous failure when web is excluded', async () => {
  const calls = [];
  const appSource = {
    async fetchAppPlayUrl(vid, options) {
      calls.push({ provider: 'app', options });
      throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
    },
  };
  const appRace = {
    async fetchAppRacePlayUrl(vid, options) {
      calls.push({ provider: 'app_race', options });
      throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
    },
  };
  const hongguo = loadHongguo({ appRace, appSource });
  hongguo.setAccountAuth(accountAuth());

  const result = await hongguo.fetchPlayUrlSingle('102', '200', {
    quality: '720p', allowLowerQuality: true, sourceOrder: ['app_race', 'app'], excludeWeb: true,
  });
  assert.equal(result.code, 'SOURCE_UNAVAILABLE');
  assert.equal(result.url, null);
  assert.equal(calls.filter(call => call.options.accountHeaders).length, 2);
});

test('logged-out source fetch does not send account headers', async () => {
  const calls = [];
  const appSource = {
    async fetchAppPlayUrl(vid, options) {
      calls.push(options);
      throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
    },
  };
  const appRace = {
    async fetchAppRacePlayUrl(vid, options) {
      calls.push(options);
      throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
    },
  };
  const hongguo = loadHongguo({ appRace, appSource });
  const result = await hongguo.fetchPlayUrlSingle('103', '200', {
    quality: '720p', allowLowerQuality: true, sourceOrder: ['app_race', 'app'], excludeWeb: true,
  });
  assert.equal(result.code, 'SOURCE_UNAVAILABLE');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(options => options.accountHeaders === undefined));
});

test('app-source sends sanitized account headers on signed playback and fallback requests', async () => {
  const vid = '104';
  const calls = [];
  const module = { exports: {} };
  const inline = {
    video_list: { 720: { codec_type: 'h264', quality_desc: '720p', vwidth: 720, vheight: 1280,
      main_url: 'https://qznovelvod.com/account.mp4', encrypt_info: { encrypt: false } } },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./app-source'), 'utf8'), {
    module, Buffer, URL, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      if (name === './playback-device') return {
        registerPlaybackDevice: async () => ({ device_id: '1000000000000001', iid: '1000000000000002', cdid: '00000000-0000-4000-8000-000000000000' }),
      };
      if (name === 'axios') return async config => {
        calls.push(config);
        return { status: 200, headers: {}, data: JSON.stringify({ code: 0, data: { [vid]: { video_model: inline } } }) };
      };
      return require(name);
    },
  }, { filename: require.resolve('./app-source') });

  const result = await module.exports.fetchAppPlayUrl(vid, {
    quality: '720p', contentType: '1004',
    accountHeaders: { ...accountAuth(), 'x-unexpected': 'must-not-forward' },
  });
  assert.equal(result.url, 'https://qznovelvod.com/account.mp4');
  assert.ok(calls.length >= 1);
  for (const call of calls) {
    assert.equal(call.headers.Cookie, accountAuth().Cookie);
    assert.equal(call.headers['x-tt-token'], 'tt-token-value');
    assert.equal(call.headers['x-tt-passport-csrf-token'], 'csrf-header');
    assert.equal(call.headers['x-unexpected'], undefined);
  }
});

test('app-race forwards account headers and bypasses shared model cache', async () => {
  const { createAppRaceSource } = require('./app-race-source');
  const captured = [];
  const model = {
    video_id: '9007199254740993', video_duration: 60,
    video_list: { 720: { codec_type: 'h264', quality_desc: '720p', vwidth: 720, vheight: 1280,
      main_url: 'https://qznovelvod.com/race-account.mp4', encrypt_info: { encrypt: false } } },
  };
  const race = createAppRaceSource({
    routeKinds: ['video_tab'], edgeHosts: ['h1.fqnovel.com'], preloadHosts: ['h2.fqnovel.com'],
    hedgeDelaysMs: [0, 10, 20], registerPacingMs: 0,
    registerDevice: async () => ({ device_id: '1000000000000001', iid: '1000000000000002', cdid: '00000000-0000-4000-8000-000000000000' }),
    buildRaceRequest: (kind, identity, vid, contentType, host) => ({
      url: `https://${host}/race`, method: 'POST', headers: { 'User-Agent': 'fixture' }, body: '{}',
    }),
    requestJson: async (url, options) => {
      captured.push(options);
      return { Code: 0, data: { 1004: { '77001': { video_model: model } } } };
    },
  });
  const result = await race.fetchAppRacePlayUrl('77001', {
    contentType: '1004',
    accountHeaders: accountAuth(),
  });
  assert.equal(result.url, 'https://qznovelvod.com/race-account.mp4');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].headers.Cookie, accountAuth().Cookie);
  assert.equal(captured[0].headers['x-tt-token'], 'tt-token-value');
  assert.equal(captured[0].headers['x-unexpected'], undefined);
});
