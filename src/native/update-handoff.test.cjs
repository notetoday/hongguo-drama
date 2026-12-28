const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { waitForHandoffChild, cleanupHandoffFiles } = require('./update-handoff');

function fakeChild(extra = {}) {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  Object.assign(child, extra);
  return child;
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mc-handoff-'));
}

test('waitForHandoffChild resolves when ready file appears', async () => {
  const dir = tempDir();
  const readyFile = path.join(dir, 'ready');
  fs.writeFileSync(readyFile, '{}');
  const result = await waitForHandoffChild(fakeChild(), readyFile, { timeoutMs: 100, pollMs: 5 });
  assert.equal(result.ok, true);
});

test('waitForHandoffChild surfaces listener error code', async () => {
  const dir = tempDir();
  const readyFile = path.join(dir, 'ready');
  fs.writeFileSync(`${readyFile}.error`, JSON.stringify({ code: 'EADDRINUSE' }));
  const result = await waitForHandoffChild(fakeChild(), readyFile, { timeoutMs: 100, pollMs: 5 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'EADDRINUSE');
});

test('waitForHandoffChild fails when child exits before ready', async () => {
  const dir = tempDir();
  const readyFile = path.join(dir, 'ready');
  const child = fakeChild({ exitCode: 1 });
  const result = await waitForHandoffChild(child, readyFile, { timeoutMs: 100, pollMs: 5 });
  assert.equal(result.ok, false);
  assert.equal(result.code, '');
});

test('waitForHandoffChild times out when child never signals ready', async () => {
  const dir = tempDir();
  const readyFile = path.join(dir, 'ready');
  const result = await waitForHandoffChild(fakeChild(), readyFile, { timeoutMs: 20, pollMs: 5 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TIMEOUT');
});

test('cleanupHandoffFiles removes ready and error files', () => {
  const dir = tempDir();
  const readyFile = path.join(dir, 'ready');
  fs.writeFileSync(readyFile, '{}');
  fs.writeFileSync(`${readyFile}.error`, '{}');
  cleanupHandoffFiles(readyFile);
  assert.equal(fs.existsSync(readyFile), false);
  assert.equal(fs.existsSync(`${readyFile}.error`), false);
});
