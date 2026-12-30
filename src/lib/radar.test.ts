import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking } from '../types';
import {
  buildLiveActivityStream,
  classifyRadarBlips,
  computeChangedMetricKeys,
  countRadarCategories,
  getRadarRingLabels,
  spreadRadarBlips,
} from './radar';

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: overrides.id ?? 'b1',
    bookingNumber: overrides.bookingNumber ?? 'RG-10001',
    sourceId: overrides.sourceId ?? 's1',
    customerId: 'c1',
    customerName: overrides.customerName ?? 'أحمد سالم',
    customerPhone: '0501234567',
    bookingStatus: overrides.bookingStatus ?? 'confirmed',
    rawStatus: overrides.rawStatus ?? 'confirmed',
    pickupExecutionStatus: overrides.pickupExecutionStatus ?? 'not_started',
    dropoffExecutionStatus: overrides.dropoffExecutionStatus ?? 'not_started',
    extensionStatus: overrides.extensionStatus ?? 'none',
    createdAt: '2026-12-30T10:00:00.000Z',
    pickupAt: overrides.pickupAt ?? '2026-12-30T19:00:00.000Z',
    dropoffAt: overrides.dropoffAt ?? '2026-12-31T19:00:00.000Z',
    sourceUpdatedAt: overrides.sourceUpdatedAt ?? '2026-12-30T15:00:00.000Z',
    dataFingerprint: 'fp_test',
    ...overrides,
  };
}

const NOW = new Date('2026-12-30T16:00:00.000Z');

test('classifyRadarBlips places overdue bookings in inner critical ring and excludes terminal bookings', () => {
  const bookings = [
    makeBooking({
      id: 'overdue',
      bookingNumber: 'RG-100',
      pickupAt: '2026-12-30T14:30:00.000Z',
      bookingStatus: 'confirmed',
    }),
    makeBooking({
      id: 'cancelled',
      bookingNumber: 'RG-101',
      pickupAt: '2026-12-30T14:00:00.000Z',
      bookingStatus: 'cancelled',
    }),
    makeBooking({
      id: 'deadline',
      bookingNumber: 'RG-102',
      pickupAt: '2026-12-30T16:45:00.000Z',
    }),
    makeBooking({
      id: 'upcoming',
      bookingNumber: 'RG-103',
      pickupAt: '2026-12-30T22:00:00.000Z',
    }),
  ];

  const blips = classifyRadarBlips(bookings, NOW, { rangeHours: 24 });
  assert.equal(blips.length, 3);

  const overdue = blips.find((b) => b.id === 'overdue')!;
  const deadline = blips.find((b) => b.id === 'deadline')!;
  const upcoming = blips.find((b) => b.id === 'upcoming')!;

  assert.equal(overdue.category, 'overdue');
  assert.equal(overdue.isCritical, true);
  assert.equal(deadline.category, 'deadline_soon');
  assert.equal(upcoming.category, 'pickup_soon');
  assert.ok(overdue.ringFraction < deadline.ringFraction);
  assert.ok(deadline.ringFraction < upcoming.ringFraction);
});

test('classifyRadarBlips respects category filter and focus mode', () => {
  const bookings = [
    makeBooking({
      id: 'far',
      bookingNumber: 'RG-200',
      pickupAt: '2026-12-31T08:00:00.000Z', // 16h away -> lowPriority
    }),
    makeBooking({
      id: 'near',
      bookingNumber: 'RG-201',
      pickupAt: '2026-12-30T19:00:00.000Z', // 3h away -> normal
    }),
  ];

  const focused = classifyRadarBlips(bookings, NOW, { rangeHours: 24, hideLowPriority: true });
  assert.deepEqual(focused.map((b) => b.id), ['near']);

  const filtered = classifyRadarBlips(bookings, NOW, { rangeHours: 24, category: 'dropoff_soon' });
  assert.equal(filtered.length, 0);
});

test('spreadRadarBlips separates overlapping markers on the same ring', () => {
  const b1 = makeBooking({ id: 'a', bookingNumber: 'RG-1', pickupAt: '2026-12-30T15:00:00.000Z' });
  const b2 = makeBooking({ id: 'b', bookingNumber: 'RG-2', pickupAt: '2026-12-30T15:00:00.000Z' });
  const raw = classifyRadarBlips([b1, b2], NOW, { rangeHours: 24 });
  const forcedOverlap = raw.map((r) => ({ ...r, angleDeg: 40, ringFraction: 0.25 }));

  const spread = spreadRadarBlips(forcedOverlap);
  const diff = Math.abs(spread[0].angleDeg - spread[1].angleDeg);
  assert.ok(diff >= 24, `expected angular separation >= 24, got ${diff}`);
});

test('countRadarCategories and ring labels report exact totals', () => {
  const bookings = [
    makeBooking({ id: '1', bookingNumber: 'RG-10', pickupAt: '2026-12-30T15:00:00.000Z' }),
    makeBooking({
      id: '2',
      bookingNumber: 'RG-11',
      pickupExecutionStatus: 'completed',
      dropoffAt: '2026-12-30T21:00:00.000Z',
    }),
  ];
  const counts = countRadarCategories(classifyRadarBlips(bookings, NOW, { rangeHours: 24 }));
  assert.equal(counts.all, 2);
  assert.equal(counts.overdue, 1);
  assert.equal(counts.dropoff_soon, 1);
  assert.deepEqual(getRadarRingLabels(6), ['متأخر', '30د', '2س', '6س']);
});

test('computeChangedMetricKeys flags only metrics that actually changed', () => {
  const changed = computeChangedMetricKeys(
    { overdue: 2, pending: 4, active: 6 },
    { overdue: 3, pending: 4, active: 6 },
  );
  assert.equal(changed.has('overdue'), true);
  assert.equal(changed.has('pending'), false);
  assert.equal(changed.has('active'), false);
});

test('buildLiveActivityStream prioritizes critical events and sync health accurately', () => {
  const events = buildLiveActivityStream({
    priorityQueue: [
      {
        id: 'ov-1',
        tier: 2,
        tierLabel: 'تسليم متأخر',
        requiredAction: 'متابعة إعادة المركبة',
        booking: makeBooking({ id: 'b9', bookingNumber: 'RG-999' }),
        deltaMs: -1200_000,
        isOverdue: true,
        targetTimestamp: '2026-12-30T15:40:00.000Z',
      },
    ],
    recentExtensions: [
      {
        id: 'e1',
        bookingId: 'b2',
        bookingNumber: 'RG-222',
        customerName: 'سارة',
        summary: 'تمديد 24 ساعة',
        createdAt: '2026-12-30T15:55:00.000Z',
      },
    ],
    systemStatus: {
      api: 'healthy',
      database: 'healthy',
      sync: 'healthy',
      lastSuccessfulSyncAt: '2026-12-30T15:58:00.000Z',
    },
  });

  assert.equal(events[0].kind, 'return_overdue');
  assert.equal(events[0].bookingNumber, 'RG-999');
  assert.ok(events.some((e) => e.kind === 'extension_confirmed'));
  assert.ok(events.some((e) => e.kind === 'sync_recovered'));
});
