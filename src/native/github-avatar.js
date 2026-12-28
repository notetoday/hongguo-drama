const crypto = require('node:crypto');
const axios = require('axios');
const { isPublicMediaUrl } = require('./web-media-guard');

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_MIME_TYPES = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

function avatarError(message, code, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

function avatarMagicMatches(type, buffer) {
  if (type === 'png') {
    return buffer.length >= 8
      && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (type === 'jpeg' || type === 'jpg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (type === 'gif') {
    const header = buffer.toString('ascii', 0, 6);
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (type === 'webp') {
    return buffer.length >= 12
      && buffer.toString('ascii', 0, 4) === 'RIFF'
      && buffer.toString('ascii', 8, 12) === 'WEBP';
  }
  return false;
}

function parseAvatarDataUrl(value) {
  const match = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(value || '').trim());
  if (!match) throw avatarError('头像仅支持 PNG、JPEG、WebP 或 GIF 图片', 'AVATAR_INVALID');
  const type = match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) throw avatarError('头像图片内容无效', 'AVATAR_INVALID');
  if (buffer.length > MAX_AVATAR_BYTES) throw avatarError('头像图片不能超过 2MB', 'AVATAR_TOO_LARGE', 413);
  if (!avatarMagicMatches(type, buffer)) throw avatarError('头像图片格式与内容不匹配', 'AVATAR_INVALID');
  const ext = type === 'jpeg' ? 'jpg' : type;
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  return { buffer, contentType: AVATAR_MIME_TYPES[type], ext, hash };
}

function normalizeRootPath(value) {
  return String(value ?? 'avatars').trim().replace(/^\/+|\/+$/g, '');
}

function createGitHubAvatarStorage({
  token = '',
  repo = '',
  branch = 'main',
  rootPath = 'avatars',
  cdn = '',
  put = (url, data, config) => axios.put(url, data, { ...config, timeout: 30000 }),
} = {}) {
  const authToken = String(token || '').trim();
  const repository = String(repo || '').trim();
  const branchName = String(branch || 'main').trim() || 'main';
  const basePath = normalizeRootPath(rootPath);
  const cdnBase = String(cdn || '').trim().replace(/\/+$/, '');
  const validRepo = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository);
  const validPath = !basePath || !basePath.split('/').some(segment => !segment || segment === '.' || segment === '..');
  const configured = Boolean(authToken && validRepo && validPath);

  async function upload({ accountId, buffer, ext, hash }) {
    if (!configured) throw avatarError('未配置 GitHub 头像图床', 'AVATAR_STORAGE_NOT_CONFIGURED', 503);
    const safeAccountId = String(accountId || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!safeAccountId || !buffer?.length || !ext || !hash) throw avatarError('头像上传参数无效', 'AVATAR_INVALID');
    const relativePath = [basePath, safeAccountId, `${hash}.${ext}`].filter(Boolean).join('/');
    const encodedPath = relativePath.split('/').map(encodeURIComponent).join('/');
    try {
      await put(`https://api.github.com/repos/${repository}/contents/${encodedPath}`, {
        message: `Update avatar ${safeAccountId}`,
        content: buffer.toString('base64'),
        branch: branchName,
      }, {
        headers: {
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'hongguo-reels-web',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
    } catch (error) {
      const status = Number(error?.response?.status) || 0;
      console.warn(`[avatar] GitHub 图床上传失败：${status || error?.code || 'unknown'}`);
      throw avatarError('头像上传到 GitHub 失败，请检查图床配置', 'AVATAR_UPLOAD_FAILED', 502);
    }
    const url = cdnBase
      ? `${cdnBase}/${encodedPath}`
      : `https://raw.githubusercontent.com/${repository}/${encodeURIComponent(branchName)}/${encodedPath}`;
    if (!isPublicMediaUrl(url)) throw avatarError('头像图床地址无效', 'AVATAR_STORAGE_NOT_CONFIGURED', 503);
    return { url, path: relativePath };
  }

  return {
    configured,
    repo: repository,
    branch: branchName,
    path: basePath,
    upload,
  };
}

module.exports = {
  MAX_AVATAR_BYTES,
  parseAvatarDataUrl,
  createGitHubAvatarStorage,
};
