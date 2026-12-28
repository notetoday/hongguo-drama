const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  TRANSCODE_MAXRATE_OPTIONS,
  TRANSCODE_CRF_MIN,
  TRANSCODE_CRF_MAX,
  TRANSCODE_PRESETS,
  transcodeVideoArgs,
  hlsOutputArgs,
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

test('transcodeVideoArgs limits encoder threads when requested', () => {
  const args = transcodeVideoArgs({ maxrateMbps: 3, crf: 24, preset: 'veryfast', threads: 2 });
  const index = args.indexOf('-threads');
  assert.ok(index > 0);
  assert.equal(args[index + 1], '2');
  assert.deepEqual(args.slice(-4), ['-vf', "scale='min(1080,iw)':-2", '-c:a', 'copy']);
  assert.equal(transcodeVideoArgs({ threads: 0 }).includes('-threads'), false);
  assert.equal(transcodeVideoArgs({ threads: -1 }).includes('-threads'), false);
});

test('hlsOutputArgs builds TS event playlist output args', () => {
  const args = hlsOutputArgs('/tmp/hls-out');
  assert.ok(args.includes('hls'));
  assert.ok(args.includes('event'));
  assert.ok(args.includes('mpegts'));
  assert.ok(args.includes('independent_segments+temp_file'));
  assert.ok(args.includes('/tmp/hls-out/seg_%05d.ts'));
  assert.equal(args.includes('init.mp4'), false);
  assert.equal(args[args.length - 1], '/tmp/hls-out/index.m3u8');
  assert.equal(args[args.indexOf('-hls_segment_type') + 1], 'mpegts');
});
