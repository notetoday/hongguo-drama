const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  TRANSCODE_MAXRATE_OPTIONS,
  TRANSCODE_CRF_MIN,
  TRANSCODE_CRF_MAX,
  TRANSCODE_PRESETS,
  transcodeVideoArgs,
} = require('./transcode-options');

test('transcode options expose supported maxrate, crf and presets', () => {
  assert.deepEqual(TRANSCODE_MAXRATE_OPTIONS, [2, 3, 4, 6, 8]);
  assert.equal(TRANSCODE_CRF_MIN, 18);
  assert.equal(TRANSCODE_CRF_MAX, 28);
  assert.deepEqual(TRANSCODE_PRESETS, ['ultrafast', 'veryfast', 'fast']);
});

test('transcodeVideoArgs maps configured quality settings to ffmpeg flags', () => {
  const args = transcodeVideoArgs({ maxrateMbps: 4, crf: 24, preset: 'fast' });
  assert.deepEqual(args.slice(0, 12), [
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '24',
    '-maxrate', '4000k', '-bufsize', '8000k', '-pix_fmt', 'yuv420p',
  ]);
  assert.equal(args.includes('-g'), false);
  assert.deepEqual(args.slice(-4), ['-vf', "scale='min(1080,iw)':-2", '-c:a', 'copy']);
});

test('transcodeVideoArgs adds streaming keyframe flags when requested', () => {
  const args = transcodeVideoArgs({ maxrateMbps: 8, crf: 20, preset: 'ultrafast', keyframe: true });
  const index = args.indexOf('-g');
  assert.ok(index > 0);
  assert.deepEqual(args.slice(index, index + 6), ['-g', '30', '-keyint_min', '30', '-sc_threshold', '0']);
  assert.equal(args.includes('-maxrate'), true);
  assert.equal(args[args.indexOf('-maxrate') + 1], '8000k');
});
