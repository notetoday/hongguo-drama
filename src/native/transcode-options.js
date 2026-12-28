const path = require('node:path');

const HLS_SEGMENT_SECONDS = 3;
const TRANSCODE_MAXRATE_OPTIONS = [2, 3, 4, 6, 8];
const TRANSCODE_CRF_MIN = 18;
const TRANSCODE_CRF_MAX = 28;
const TRANSCODE_PRESETS = ['ultrafast', 'veryfast', 'fast'];
const DEFAULT_TRANSCODE_MAXRATE_MBPS = 3;
const DEFAULT_TRANSCODE_CRF = 24;
const DEFAULT_TRANSCODE_PRESET = 'veryfast';

function transcodeVideoArgs({
  maxrateMbps = DEFAULT_TRANSCODE_MAXRATE_MBPS,
  crf = DEFAULT_TRANSCODE_CRF,
  preset = DEFAULT_TRANSCODE_PRESET,
  keyframe = false,
  threads = 0,
} = {}) {
  const args = [
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', String(crf),
    '-maxrate', `${maxrateMbps * 1000}k`,
    '-bufsize', `${maxrateMbps * 2000}k`,
    '-pix_fmt', 'yuv420p',
  ];
  const threadCount = Math.floor(Number(threads));
  if (Number.isFinite(threadCount) && threadCount >= 1) {
    args.push('-threads', String(threadCount));
  }
  if (keyframe) args.push('-g', '30', '-keyint_min', '30', '-sc_threshold', '0');
  args.push('-vf', "scale='min(1080,iw)':-2", '-c:a', 'copy');
  return args;
}

function hlsOutputArgs(outputDir) {
  const dir = String(outputDir || '');
  if (!dir) throw new Error('outputDir is required');
  return [
    '-f', 'hls',
    '-hls_time', String(HLS_SEGMENT_SECONDS),
    '-hls_init_time', '0',
    '-hls_list_size', '0',
    '-hls_playlist_type', 'event',
    '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', path.join(dir, 'seg_%05d.m4s'),
    '-hls_flags', 'independent_segments+temp_file',
    path.join(dir, 'index.m3u8'),
  ];
}

module.exports = {
  HLS_SEGMENT_SECONDS,
  hlsOutputArgs,
  TRANSCODE_MAXRATE_OPTIONS,
  TRANSCODE_CRF_MIN,
  TRANSCODE_CRF_MAX,
  TRANSCODE_PRESETS,
  DEFAULT_TRANSCODE_MAXRATE_MBPS,
  DEFAULT_TRANSCODE_CRF,
  DEFAULT_TRANSCODE_PRESET,
  transcodeVideoArgs,
};
