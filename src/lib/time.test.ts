import test from 'node:test';
import assert from 'node:assert/strict';
import { formatZonedClock } from './time';

test('Asia/Riyadh stays UTC+3 year-round while Africa/Cairo switches DST between winter and summer', () => {
  const winterUtc = new Date('2026-01-15T12:00:00.000Z');
  const summerUtc = new Date('2026-07-15T12:00:00.000Z');

  const riyadhWinter = formatZonedClock(winterUtc, 'Asia/Riyadh');
  const riyadhSummer = formatZonedClock(summerUtc, 'Asia/Riyadh');
  assert.equal(riyadhWinter.time, '15:00:00');
  assert.equal(riyadhSummer.time, '15:00:00');

  const cairoWinter = formatZonedClock(winterUtc, 'Africa/Cairo');
  const cairoSummer = formatZonedClock(summerUtc, 'Africa/Cairo');
  assert.equal(cairoWinter.time, '14:00:00'); // EET (UTC+2)
  assert.equal(cairoSummer.time, '15:00:00'); // EEST (UTC+3 DST)
});
