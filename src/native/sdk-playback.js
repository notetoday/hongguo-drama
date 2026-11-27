// SPDX-License-Identifier: GPL-3.0-only
// Server bridge for the official-SDK playback resolver (upstream 8.1 path).
// The resolver is a POSIX Python program: it emulates the official Android
// arm64 SDK digest core with unicorn, exchanges an SDI token and requests the
// v5 playback model that anonymous HTTP routes no longer return.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_OUTPUT = 512 * 1024;
const DEFAULT_TIMEOUT = Number(process.env.HONGGUO_SDK_TIMEOUT_MS) || 90000;
const MAX_CONCURRENT_HELPERS = Number(process.env.HONGGUO_SDK_CONCURRENCY) || 2;
let activeHelpers = 0;
const helperWaiters = [];

function scriptPath() {
    return process.env.HONGGUO_SDK_SCRIPT
        || path.join(__dirname, '..', '..', 'scripts', 'sdk-playback', 'resolve_cli.py');
}

function pythonPath() {
    return process.env.HONGGUO_SDK_PYTHON || 'python3';
}

function cachePath() {
    return process.env.HONGGUO_SDK_CACHE
        || path.join(__dirname, '..', '..', 'web', '.cache', 'sdk-playback');
}

function runHelper(command, args, signal, timeoutMs) {
    return new Promise(resolve => {
        let settled = false;
        let stdout = '';
        let stderr = '';
        const child = spawn(command, args, {
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
        });
        const finish = value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            resolve(value);
        };
        const cancel = () => {
            if (!child.killed) child.kill();
            finish(null);
        };
        const timer = setTimeout(() => {
            if (!child.killed) child.kill();
            finish(null);
        }, timeoutMs);
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
        child.stdout.on('data', chunk => {
            stdout += chunk.toString('utf8');
            if (stdout.length > MAX_OUTPUT) cancel();
        });
        child.stderr.on('data', chunk => {
            stderr = (stderr + chunk.toString('utf8')).slice(-4096);
        });
        child.on('error', () => finish(null));
        child.on('close', code => {
            if (settled) return;
            if (code !== 0) {
                if (stderr) console.warn('[SDK playback] helper failed:', stderr.replace(/\s+/g, ' ').slice(0, 240));
                finish(null);
                return;
            }
            try {
                const payload = JSON.parse(stdout);
                if (payload?.ok !== true || !payload.model || typeof payload.model !== 'object' ||
                    Array.isArray(payload.model) || typeof payload.userAgent !== 'string' || !payload.userAgent.trim()) {
                    finish(null);
                    return;
                }
                finish({ model: payload.model, userAgent: payload.userAgent.slice(0, 512) });
            } catch {
                finish(null);
            }
        });
    });
}

function acquireHelper(signal) {
    if (signal?.aborted) return Promise.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
    if (activeHelpers < MAX_CONCURRENT_HELPERS) {
        activeHelpers++;
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const waiter = { resolve, reject, signal };
        waiter.abort = () => {
            const index = helperWaiters.indexOf(waiter);
            if (index >= 0) helperWaiters.splice(index, 1);
            reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
        };
        signal?.addEventListener('abort', waiter.abort, { once: true });
        helperWaiters.push(waiter);
        if (signal?.aborted) waiter.abort();
    });
}

function releaseHelper() {
    const waiter = helperWaiters.shift();
    if (!waiter) {
        activeHelpers--;
        return;
    }
    waiter.signal?.removeEventListener('abort', waiter.abort);
    waiter.resolve();
}

async function resolveSdkPlayback(vid, options = {}) {
    if (!/^\d{1,30}$/.test(String(vid))) return null;
    const script = scriptPath();
    try {
        if (!fs.statSync(script).isFile()) return null;
        const cache = cachePath();
        fs.mkdirSync(cache, { recursive: true });
        const cacheDir = fs.realpathSync(cache);
        await acquireHelper(options.signal);
        try {
            return await runHelper(pythonPath(), [script, '--video', String(vid), '--cache', cacheDir],
                options.signal, Number(options.timeoutMs) || DEFAULT_TIMEOUT);
        } finally {
            releaseHelper();
        }
    } catch {
        return null;
    }
}

module.exports = { resolveSdkPlayback };
