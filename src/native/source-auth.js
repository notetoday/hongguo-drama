'use strict';

const ACCOUNT_AUTH_HEADER_NAMES = Object.freeze([
  'Cookie',
  'x-tt-token',
  'x-tt-passport-csrf-token',
]);

function normalizeAccountAuthHeaders(value) {
  if (!value || typeof value !== 'object') return null;
  const headers = {};
  for (const name of ACCOUNT_AUTH_HEADER_NAMES) {
    const header = value[name];
    if (typeof header === 'string' && header.trim()) headers[name] = header.trim();
  }
  return Object.keys(headers).length ? headers : null;
}

function mergeAccountAuthHeaders(headers, authHeaders) {
  const normalized = normalizeAccountAuthHeaders(authHeaders);
  return normalized ? { ...(headers || {}), ...normalized } : { ...(headers || {}) };
}

module.exports = { normalizeAccountAuthHeaders, mergeAccountAuthHeaders };
