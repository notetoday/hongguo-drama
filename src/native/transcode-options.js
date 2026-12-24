const TRANSCODE_MAXRATE_OPTIONS = [2, 3, 4, 6, 8];
const TRANSCODE_CRF_MIN = 18;
const TRANSCODE_CRF_MAX = 28;
const TRANSCODE_PRESETS = ['ultrafast', 'veryfast', 'fast'];
const DEFAULT_TRANSCODE_MAXRATE_MBPS = 8;
const DEFAULT_TRANSCODE_CRF = 20;
const DEFAULT_TRANSCODE_PRESET = 'ultrafast';

function transcodeVideoArgs({
  maxrateMbps = DEFAULT_TRANSCODE_MAXRATE_MBPS,
  crf = DEFAULT_TRANSCODE_CRF,
  preset = DEFAULT_TRANSCODE_PRESET,
  keyframe = false,
} = {}) {
  const args = [
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', String(crf),
    '-maxrate', `${maxrateMbps * 1000}k`,
    '-bufsize', `${maxrateMbps * 2000}k`,
    '-pix_fmt', 'yuv420p',
  ];
  if (keyframe) args.push('-g', '30', '-keyint_min', '30', '-sc_threshold', '0');
  args.push('-vf', "scale='min(1080,iw)':-2", '-c:a', 'copy');
  return args;
}

module.exports = {
  TRANSCODE_MAXRATE_OPTIONS,
  TRANSCODE_CRF_MIN,
  TRANSCODE_CRF_MAX,
  TRANSCODE_PRESETS,
  DEFAULT_TRANSCODE_MAXRATE_MBPS,
  DEFAULT_TRANSCODE_CRF,
  DEFAULT_TRANSCODE_PRESET,
  transcodeVideoArgs,
};
