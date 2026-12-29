const { isPublicMediaUrl } = require('./web-media-guard');

function stripHtml(value) {
  return String(value || '').replace(/<[^>]*>/g, '').trim();
}

function httpsMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && isPublicMediaUrl(url.href) ? url.href : '';
  } catch {
    return '';
  }
}

module.exports = { stripHtml, httpsMediaUrl };
