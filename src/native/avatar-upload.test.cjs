const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseAvatarDataUrl, createGitHubAvatarStorage, MAX_AVATAR_BYTES } = require('./github-avatar');

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function pngDataUrl(buffer = PNG_BYTES) {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

test('avatar parser validates image data URL, magic bytes and size', () => {
  const parsed = parseAvatarDataUrl(pngDataUrl());
  assert.equal(parsed.ext, 'png');
  assert.equal(parsed.contentType, 'image/png');
  assert.equal(parsed.hash.length, 16);
  assert.throws(() => parseAvatarDataUrl('data:image/svg+xml;base64,PHN2Zz4='), { code: 'AVATAR_INVALID' });
  assert.throws(() => parseAvatarDataUrl(pngDataUrl(Buffer.from('not-a-png'))), { code: 'AVATAR_INVALID' });
  const huge = Buffer.concat([PNG_BYTES, Buffer.alloc(MAX_AVATAR_BYTES)]);
  assert.throws(() => parseAvatarDataUrl(pngDataUrl(huge)), { code: 'AVATAR_TOO_LARGE', status: 413 });
});

test('github avatar storage uploads content and builds raw url', async () => {
  const calls = [];
  const storage = createGitHubAvatarStorage({
    token: 'secret-token',
    repo: 'owner/images',
    branch: 'main',
    rootPath: 'avatars',
    put: async (url, data, config) => { calls.push({ url, data, config }); return { status: 201 }; },
  });
  const parsed = parseAvatarDataUrl(pngDataUrl());
  const result = await storage.upload({ accountId: 'acct-123', ...parsed });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.github.com/repos/owner/images/contents/avatars/acct-123/${parsed.hash}.png`);
  assert.equal(calls[0].data.branch, 'main');
  assert.equal(calls[0].data.content, PNG_BYTES.toString('base64'));
  assert.equal(calls[0].config.headers.Authorization, 'Bearer secret-token');
  assert.equal(result.url, `https://raw.githubusercontent.com/owner/images/main/avatars/acct-123/${parsed.hash}.png`);
});

test('github avatar storage supports cdn and rejects missing config or upload failure', async () => {
  const parsed = parseAvatarDataUrl(pngDataUrl());
  const unconfigured = createGitHubAvatarStorage({ repo: 'owner/images' });
  await assert.rejects(unconfigured.upload({ accountId: 'acct-123', ...parsed }), { code: 'AVATAR_STORAGE_NOT_CONFIGURED' });

  const storage = createGitHubAvatarStorage({
    token: 'token',
    repo: 'owner/images',
    cdn: 'https://cdn.example.com/images/',
    put: async () => ({ status: 201 }),
  });
  const uploaded = await storage.upload({ accountId: 'acct-123', ...parsed });
  assert.equal(uploaded.url, `https://cdn.example.com/images/avatars/acct-123/${parsed.hash}.png`);

  const failing = createGitHubAvatarStorage({
    token: 'token',
    repo: 'owner/images',
    put: async () => { throw Object.assign(new Error('nope'), { response: { status: 401 } }); },
  });
  await assert.rejects(failing.upload({ accountId: 'acct-123', ...parsed }), { code: 'AVATAR_UPLOAD_FAILED', status: 502 });
});
