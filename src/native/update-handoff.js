const fs = require('node:fs');

function waitForHandoffChild(child, readyFile, {
  timeoutMs = 20000,
  pollMs = 100,
  exists = fs.existsSync,
  readFile = fs.readFileSync,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  const errorFile = `${readyFile}.error`;
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let poll = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeoutFn(timer);
      if (poll) clearIntervalFn(poll);
      resolve(result);
    };
    const readError = () => {
      try {
        const payload = JSON.parse(readFile(errorFile, 'utf8'));
        return String(payload?.code || '');
      } catch {
        return '';
      }
    };
    const check = () => {
      if (exists(readyFile)) {
        finish({ ok: true, code: '' });
        return;
      }
      if (exists(errorFile)) {
        finish({ ok: false, code: readError() });
        return;
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        finish({ ok: false, code: '' });
      }
    };
    child.once('error', () => finish({ ok: false, code: '' }));
    poll = setIntervalFn(check, pollMs);
    timer = setTimeoutFn(() => finish({ ok: false, code: 'TIMEOUT' }), timeoutMs);
    check();
  });
}

function cleanupHandoffFiles(readyFile) {
  for (const file of [readyFile, `${readyFile}.error`]) {
    try { fs.rmSync(file, { force: true }); } catch {}
  }
}

module.exports = { waitForHandoffChild, cleanupHandoffFiles };
