import Hls from 'hls.js';

const HLS_URL_RE = /\.m3u8(?:$|[?#])/i;
const STATES = new WeakMap();
let nativeHlsSupported = null;

export function isHlsUrl(url) {
  return typeof url === 'string' && HLS_URL_RE.test(url);
}

export function supportsNativeHls() {
  if (nativeHlsSupported !== null) return nativeHlsSupported;
  try {
    nativeHlsSupported = document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '';
  } catch {
    nativeHlsSupported = false;
  }
  return nativeHlsSupported;
}

export function usesHlsJs(url) {
  if (!isHlsUrl(url) || supportsNativeHls()) return false;
  try {
    return Hls.isSupported();
  } catch {
    return false;
  }
}

function disposeState(state) {
  if (!state) return;
  state.active = false;
  const hls = state.hls;
  state.hls = null;
  if (hls) {
    try { hls.destroy(); } catch {}
  }
}

export function detachVideoSource(video) {
  if (!video) return;
  const state = STATES.get(video);
  if (!state) return;
  STATES.delete(video);
  disposeState(state);
}

export function clearVideoSource(video) {
  if (!video) return;
  detachVideoSource(video);
  try { video.removeAttribute('src'); } catch {}
  try { video.load(); } catch {}
}

export function hasVideoSource(video) {
  if (!video) return false;
  return STATES.has(video) || video.hasAttribute('src');
}

export function attachVideoSource(video, src, options = {}) {
  if (!video || !src) return null;
  const onFatalError = options.onFatalError || null;
  const previous = STATES.get(video);
  if (previous && previous.src === src && previous.active) {
    previous.onFatalError = onFatalError;
    return previous;
  }
  detachVideoSource(video);
  const state = {
    src,
    active: true,
    hls: null,
    onFatalError,
  };
  STATES.set(video, state);
  if (usesHlsJs(src)) {
    const hls = new Hls({
      enableWorker: false,
      lowLatencyMode: false,
      backBufferLength: 90,
      maxBufferLength: 30,
      maxMaxBufferLength: 60,
      liveSyncDurationCount: 2,
      manifestLoadingMaxRetry: 6,
      manifestLoadingRetryDelay: 500,
      manifestLoadingMaxRetryTimeout: 4000,
    });
    state.hls = hls;
    const fail = (detail) => {
      if (state.hls !== hls) return;
      disposeState(state);
      state.onFatalError?.(detail);
    };
    hls.on(Hls.Events.ERROR, (event, data) => {
      if (data?.fatal) fail(data);
    });
    hls.on(Hls.Events.MEDIA_ATTACHED, () => {
      if (state.hls !== hls) return;
      try {
        hls.loadSource(src);
      } catch (error) {
        fail(error);
      }
    });
    try {
      hls.attachMedia(video);
    } catch (error) {
      fail(error);
    }
    return state;
  }
  try {
    video.src = src;
  } catch {
    disposeState(state);
    STATES.delete(video);
    return null;
  }
  return state;
}

export function restartVideoSource(video, src, options = {}) {
  detachVideoSource(video);
  return attachVideoSource(video, src, options);
}
