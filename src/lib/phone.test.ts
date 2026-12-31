import test from 'node:test';
import assert from 'node:assert/strict';
import { convertArabicDigits, formatCallNumber, normalizePhoneForDedup } from './phone';

test('converts +966501234567 strictly to 90501234567 and tel:90501234567', () => {
  const res = formatCallNumber('+966501234567');
  assert.equal(res.dialString, '90501234567');
  assert.equal(res.telHref, 'tel:90501234567');
  assert.equal(res.isSaudi, true);
  assert.equal(res.normalized, '+966501234567');
});

test('handles all Saudi phone variants (+966, 00966, 966, 05, 5, spaces, Arabic digits)', () => {
  const variants = [
    '+966 50 123 4567',
    '00966-50-123-4567',
    '966501234567',
    '0501234567',
    '501234567',
    '٠٥٠١٢٣٤٥٦٧',
    '+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧',
  ];
  for (const v of variants) {
    const res = formatCallNumber(v);
    assert.equal(res.dialString, '90501234567', `Failed for variant: ${v}`);
    assert.equal(normalizePhoneForDedup(v), '+966501234567', `Dedup failed for: ${v}`);
  }
});

test('formats non-Saudi international numbers with dialPrefix + 00 + countryCode', () => {
  const eg = formatCallNumber('+20 101 234 5678');
  assert.equal(eg.dialString, '900201012345678');
  assert.equal(eg.telHref, 'tel:900201012345678');
  assert.equal(eg.isSaudi, false);

  const uae = formatCallNumber('00971 50 987 6543');
  assert.equal(uae.dialString, '900971509876543');
});

test('supports customizable call prefix from settings', () => {
  const custom = formatCallNumber('+966501234567', {
    dialPrefix: '8',
    saudiLocalPrefix: '0',
    internationalPrefix: '00',
    supportedCountries: ['SA'],
  });
  assert.equal(custom.dialString, '80501234567');
  assert.equal(convertArabicDigits('RG-٨٨٤٢١'), 'RG-88421');
});
