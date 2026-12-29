const assert = require('node:assert/strict');
const { test } = require('node:test');
const { detectPackageManager, ensureMediaTools } = require('./media-tools');

function memoryLogger() {
  const logs = [];
  const warns = [];
  return { logs, warns, log: message => logs.push(message), warn: message => warns.push(message) };
}

test('detectPackageManager recognizes common Linux package managers only on Linux', () => {
  const apt = detectPackageManager({ platform: 'linux', existsSync: file => file === '/usr/bin/apt-get' });
  assert.equal(apt.id, 'apt-get');
  assert.equal(apt.path, '/usr/bin/apt-get');
  assert.equal(apt.steps.length, 2);

  const apk = detectPackageManager({ platform: 'linux', existsSync: file => file === '/sbin/apk' });
  assert.equal(apk.id, 'apk');
  assert.deepEqual(apk.steps[0].args, ['add', '--no-cache', 'ffmpeg']);

  assert.equal(detectPackageManager({ platform: 'darwin', existsSync: () => true }), null);
  assert.equal(detectPackageManager({ platform: 'linux', existsSync: () => false }), null);
});

test('ensureMediaTools returns immediately when ffmpeg and ffprobe are available', async () => {
  const calls = [];
  const result = await ensureMediaTools({
    probe: async binary => { calls.push(binary); return true; },
    run: async () => { throw new Error('should not install'); },
    logger: memoryLogger(),
  });
  assert.deepEqual(result, { ready: true, installed: false });
  assert.deepEqual(calls.sort(), ['ffmpeg', 'ffprobe']);
});

test('ensureMediaTools installs missing tools via apt-get and rechecks availability', async () => {
  let installed = false;
  const runs = [];
  const logger = memoryLogger();
  const result = await ensureMediaTools({
    probe: async () => installed,
    platform: 'linux',
    existsSync: file => file === '/usr/bin/apt-get',
    isRoot: true,
    run: async (command, args, options) => {
      runs.push({ command, args, env: options.env });
      if (args[0] === 'install') installed = true;
    },
    logger,
  });
  assert.deepEqual(result, { ready: true, installed: true });
  assert.equal(runs.length, 2);
  assert.equal(runs[0].command, '/usr/bin/apt-get');
  assert.deepEqual(runs[0].args, ['update']);
  assert.deepEqual(runs[1].args, ['install', '-y', 'ffmpeg']);
  assert.equal(runs[1].env.DEBIAN_FRONTEND, 'noninteractive');
  assert.match(logger.logs.join('\n'), /正在通过 apt-get 自动安装 ffmpeg/);
  assert.match(logger.logs.join('\n'), /自动安装完成/);
});

test('ensureMediaTools continues when optional package index update fails', async () => {
  let installed = false;
  const runs = [];
  const result = await ensureMediaTools({
    probe: async () => installed,
    platform: 'linux',
    existsSync: file => file === '/usr/bin/apt-get',
    isRoot: true,
    run: async (command, args) => {
      runs.push(args[0]);
      if (args[0] === 'update') throw new Error('index unavailable');
      installed = true;
    },
    logger: memoryLogger(),
  });
  assert.deepEqual(result, { ready: true, installed: true });
  assert.deepEqual(runs, ['update', 'install']);
});

test('ensureMediaTools reports disabled, custom path, non-root and unsupported environments', async () => {
  const missing = async () => false;
  const base = {
    probe: missing,
    platform: 'linux',
    existsSync: file => file === '/usr/bin/apt-get',
    run: async () => { throw new Error('should not install'); },
  };

  const disabled = await ensureMediaTools({ ...base, env: { WEB_AUTO_INSTALL_FFMPEG: '0' }, logger: memoryLogger() });
  assert.equal(disabled.reason, 'disabled');

  const custom = await ensureMediaTools({ ...base, ffmpeg: '/opt/bin/ffmpeg', logger: memoryLogger() });
  assert.equal(custom.reason, 'custom-path');

  const nonRoot = await ensureMediaTools({ ...base, isRoot: false, logger: memoryLogger() });
  assert.equal(nonRoot.reason, 'not-root');

  const unsupported = await ensureMediaTools({ ...base, platform: 'darwin', logger: memoryLogger() });
  assert.equal(unsupported.reason, 'unsupported');
});

test('ensureMediaTools surfaces installation failures and verification failures', async () => {
  const failedLogger = memoryLogger();
  const failed = await ensureMediaTools({
    probe: async () => false,
    platform: 'linux',
    existsSync: file => file === '/usr/bin/dnf',
    isRoot: true,
    run: async () => { throw new Error('network down'); },
    logger: failedLogger,
  });
  assert.equal(failed.ready, false);
  assert.equal(failed.installed, false);
  assert.equal(failed.reason, 'install-failed');
  assert.match(failedLogger.warns.join('\n'), /自动安装 ffmpeg 失败：network down/);

  const verifyLogger = memoryLogger();
  const verified = await ensureMediaTools({
    probe: async () => false,
    platform: 'linux',
    existsSync: file => file === '/usr/bin/dnf',
    isRoot: true,
    run: async () => {},
    logger: verifyLogger,
  });
  assert.equal(verified.ready, false);
  assert.equal(verified.installed, true);
  assert.equal(verified.reason, 'verify-failed');
  assert.match(verifyLogger.warns.join('\n'), /仍未检测到可用的 ffmpeg\/ffprobe/);
});
