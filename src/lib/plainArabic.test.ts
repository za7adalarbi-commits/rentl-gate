import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalendarMonthDays,
  buildCalendarWeekDays,
  getArabicGreeting,
  humanizeSystemError,
  toZonedDateKey,
} from './plainArabic';

test('humanizeSystemError translates technical 401/auth strings into plain Arabic', () => {
  const res = humanizeSystemError('401 Unauthorized — token expired');
  assert.match(res.title, /بيانات الدخول تحتاج إلى تحديث/);
  assert.equal(res.technical, '401 Unauthorized — token expired');
});

test('getArabicGreeting selects morning, afternoon, and evening greetings in Riyadh timezone', () => {
  assert.equal(getArabicGreeting(new Date('2026-12-30T05:00:00Z'), 'Asia/Riyadh'), 'صباح الخير'); // 08:00
  assert.equal(getArabicGreeting(new Date('2026-12-30T11:00:00Z'), 'Asia/Riyadh'), 'مساء الخير'); // 14:00
  assert.equal(getArabicGreeting(new Date('2026-12-30T18:00:00Z'), 'Asia/Riyadh'), 'أهلاً بك'); // 21:00
});

test('buildCalendarMonthDays returns 42 aligned grid cells and toZonedDateKey respects timezone', () => {
  const grid = buildCalendarMonthDays(2026, 11, 0); // December 2026, Sunday start
  assert.equal(grid.length, 42);
  assert.equal(grid.filter((g) => g.inMonth).length, 31);

  const week = buildCalendarWeekDays('2026-12-30', 0);
  assert.equal(week.length, 7);
  assert.equal(week[0].dateKey, '2026-12-27'); // Sunday

  // Late night UTC is already next day in Riyadh
  const key = toZonedDateKey(new Date('2026-12-30T22:30:00Z'), 'Asia/Riyadh');
  assert.equal(key, '2026-12-31');
});
