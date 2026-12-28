const crypto = require('node:crypto');

function createSecretBox(key) {
  const keyBytes = Buffer.isBuffer(key) ? key : Buffer.from(key || '');
  if (keyBytes.length !== 32) throw new Error('密钥长度必须为 32 字节');
  return {
    encrypt(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes, iv);
      const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    decrypt(value) {
      try {
        const raw = Buffer.from(String(value || ''), 'base64');
        if (raw.length < 29) return '';
        const iv = raw.subarray(0, 12);
        const tag = raw.subarray(12, 28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        return '';
      }
    },
  };
}

module.exports = { createSecretBox };
