import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiUrl, sanitizePublicApiUrl } from './apiUrl';

test('sanitizePublicApiUrl returns empty string for unset or empty values', () => {
  assert.equal(sanitizePublicApiUrl(''), '');
  assert.equal(sanitizePublicApiUrl(undefined), '');
  assert.equal(sanitizePublicApiUrl('   '), '');
});

test('sanitizePublicApiUrl strictly rejects postgres URLs and unsafe schemes', () => {
  assert.equal(sanitizePublicApiUrl('postgres://user:pass@host/db'), '');
  assert.equal(sanitizePublicApiUrl('postgresql://user:pass@host/db'), '');
  assert.equal(sanitizePublicApiUrl('javascript:alert(1)'), '');
});

test('sanitizePublicApiUrl strips trailing slashes and embedded credentials', () => {
  assert.equal(sanitizePublicApiUrl('https://api.topgun.app/'), 'https://api.topgun.app');
  assert.equal(sanitizePublicApiUrl('https://api.topgun.app/api///'), 'https://api.topgun.app/api');
  assert.equal(sanitizePublicApiUrl('https://user:secret@api.topgun.app/api'), 'https://api.topgun.app/api');
  assert.equal(sanitizePublicApiUrl('/api/'), '/api');
});

test('resolveApiUrl uses relative paths when API_URL is empty and avoids double /api/api', () => {
  assert.equal(resolveApiUrl('/api/overview', ''), '/api/overview');
  assert.equal(resolveApiUrl('/api/overview', 'https://backend.example.com'), 'https://backend.example.com/api/overview');
  assert.equal(resolveApiUrl('/api/overview', 'https://backend.example.com/api'), 'https://backend.example.com/api/overview');
  assert.equal(resolveApiUrl('/api/bookings?page=2', 'https://backend.example.com/api/'), 'https://backend.example.com/api/bookings?page=2');
  assert.equal(resolveApiUrl('/api/health/ping', '/api'), '/api/health/ping');
  assert.equal(resolveApiUrl('api/health/ping', ''), '/api/health/ping');
});
