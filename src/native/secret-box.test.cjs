const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { createSecretBox } = require('./secret-box');

test('secret box encrypts and decrypts tokens without exposing plaintext', () => {
  const box = createSecretBox(crypto.randomBytes(32));
  const encrypted = box.encrypt('super-secret-token');
  assert.notEqual(encrypted, 'super-secret-token');
  assert.equal(encrypted.includes('super-secret-token'), false);
  assert.equal(box.decrypt(encrypted), 'super-secret-token');
  assert.equal(box.decrypt('not-valid-ciphertext'), '');
  assert.notEqual(box.encrypt('super-secret-token'), encrypted);
});
