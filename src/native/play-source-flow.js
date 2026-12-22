// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const { abortError } = require('./request-signal');

const DEFAULT_SOURCE_BUDGET_MS = 15000;
const DEFAULT_MAX_EXTRACTIONS = 4;

function settleWithSignal(promise, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => finish(null);
    signal?.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(value => finish(value), () => finish(null));
  });
}

function failureWeight(result) {
  if (!result || typeof result !== 'object') return 0;
  const sources = Array.isArray(result.sources) ? result.sources.length : 0;
  const code = String(result.code || '');
  return (code === 'SOURCE_UNAVAILABLE' ? 2 : 1) + sources * 2 + (result.error ? 1 : 0);
}

function keepFailure(current, candidate) {
  if (!candidate || typeof candidate !== 'object') return current;
  if (candidate.url) return current;
  if (!current || typeof current !== 'object') return candidate;
  return failureWeight(candidate) >= failureWeight(current) ? candidate : current;
}

async function fetchPlaySourceStaged({
  vid,
  sid,
  signal,
  forceFresh = false,
  budgetMs = DEFAULT_SOURCE_BUDGET_MS,
  maxExtractions = DEFAULT_MAX_EXTRACTIONS,
  fetchPlayUrlSingle,
  selectPlay,
  onFallback = () => {},
  onError = () => {},
}) {
  const budgetController = new AbortController();
  const budgetTimer = setTimeout(() => {
    budgetController.abort(Object.assign(new Error('取源超时'), { code: 'ETIMEDOUT' }));
  }, Math.max(1, Number(budgetMs) || DEFAULT_SOURCE_BUDGET_MS));
  const budgetSignal = signal
    ? AbortSignal.any([signal, budgetController.signal])
    : budgetController.signal;
  let extractions = 0;
  let lastResult = null;
  const extract = async (options, extractSignal = budgetSignal) => {
    if (signal?.aborted) throw abortError(signal);
    if (extractSignal?.aborted || budgetSignal.aborted) return null;
    if (extractions >= maxExtractions) return null;
    extractions += 1;
    let result = null;
    try {
      const request = fetchPlayUrlSingle(vid, sid, {
        quality: options.quality,
        allowLowerQuality: options.allowLowerQuality !== false,
        force: options.force === true,
        signal: extractSignal,
        selectPlay,
        ...(options.web ? { webOnly: true } : { excludeWeb: true }),
      });
      result = await settleWithSignal(request, extractSignal);
    } catch (error) {
      if (signal?.aborted) throw abortError(signal);
      onError(error);
      return null;
    }
    if (signal?.aborted) throw abortError(signal);
    if (result) {
      if (result.url) lastResult = result;
      else lastResult = keepFailure(lastResult, result);
    }
    return result;
  };

  try {
    const first = await extract({ quality: '720p', force: forceFresh });
    if (first?.url) return { play: first, lastResult: first, timedOut: false, extractions };
    if (signal?.aborted) throw abortError(signal);
    if (budgetSignal.aborted) return { play: null, lastResult, timedOut: true, extractions };

    onFallback();
    const stageController = new AbortController();
    const stageSignal = AbortSignal.any([budgetSignal, stageController.signal]);
    let appRemaining = 2;
    let resolveApps;
    const appWinner = new Promise(resolve => { resolveApps = resolve; });
    const runApp = async (quality, force) => {
      let result = null;
      try {
        result = await extract({ quality, force }, stageSignal);
      } catch {
        result = null;
      }
      if (result?.url) {
        resolveApps(result);
        return result;
      }
      appRemaining -= 1;
      if (appRemaining === 0) resolveApps(null);
      return result;
    };

    runApp('auto', false);
    runApp('720p', true);
    const winner = await settleWithSignal(appWinner, budgetSignal);
    if (signal?.aborted) {
      stageController.abort();
      throw abortError(signal);
    }
    if (winner?.url) {
      stageController.abort();
      return { play: winner, lastResult: winner, timedOut: false, extractions };
    }
    if (budgetSignal.aborted) {
      stageController.abort();
      return { play: null, lastResult, timedOut: true, extractions };
    }
    let webResult = null;
    try {
      webResult = await extract({ quality: 'auto', force: false, web: true }, stageSignal);
    } catch {
      if (signal?.aborted) {
        stageController.abort();
        throw abortError(signal);
      }
      webResult = null;
    }
    if (signal?.aborted) {
      stageController.abort();
      throw abortError(signal);
    }
    if (budgetSignal.aborted) return { play: null, lastResult, timedOut: true, extractions };
    if (webResult?.url) return { play: webResult, lastResult: webResult, timedOut: false, extractions };
    return { play: null, lastResult: keepFailure(lastResult, webResult), timedOut: false, extractions };
  } finally {
    clearTimeout(budgetTimer);
  }
}

module.exports = {
  DEFAULT_SOURCE_BUDGET_MS,
  DEFAULT_MAX_EXTRACTIONS,
  fetchPlaySourceStaged,
};
