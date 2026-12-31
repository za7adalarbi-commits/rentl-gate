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
      // 2026-12-30T20:00:00.000Z = 2026-12-30 23:00 Riyadh (same operating day)
      pickupAt: '2026-12-30T20:00:00.000Z',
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
      // 2026-12-30T19:30:00.000Z = 2026-12-30 22:30 Riyadh (same operating day)
      dropoffAt: '2026-12-30T19:30:00.000Z',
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

test('CREATED bookings are strictly excluded from Radar blips and live activity stream', () => {
  const bookings = [
    makeBooking({
      id: 'created-overdue',
      bookingNumber: 'RG-501',
      bookingStatus: 'created',
      rawStatus: 'CREATED',
      pickupAt: '2026-12-30T12:00:00.000Z', // overdue timestamp
      dataIntegrityIssue: 'بيانات ناقصة',
    }),
    makeBooking({
      id: 'created-upcoming',
      bookingNumber: 'RG-502',
      bookingStatus: 'created',
      rawStatus: 'CREATED',
      pickupAt: '2026-12-30T16:30:00.000Z', // deadline_soon window
    }),
    makeBooking({
      id: 'created-raw-only',
      bookingNumber: 'RG-503',
      bookingStatus: 'pending',
      rawStatus: 'CREATED',
      pickupAt: '2026-12-30T17:00:00.000Z',
    }),
    makeBooking({
      id: 'active-real',
      bookingNumber: 'RG-504',
      bookingStatus: 'confirmed',
      rawStatus: 'IN_PROGRESS',
      pickupAt: '2026-12-30T17:00:00.000Z',
    }),
  ];

  const blips = classifyRadarBlips(bookings, NOW, { rangeHours: 24 });
  assert.deepEqual(blips.map((b) => b.id), ['active-real']);

  const stream = buildLiveActivityStream({
    priorityQueue: [
      {
        id: 'pq-created',
        tier: 5,
        tierLabel: 'حجز جديد',
        requiredAction: 'مراجعة',
        booking: bookings[1],
        deltaMs: 1000,
        isOverdue: false,
        targetTimestamp: bookings[1].pickupAt,
      },
    ],
    recentUpdates: [
      {
        id: 'upd-created',
        bookingNumber: 'RG-502',
        customerName: 'عميل',
        bookingStatus: 'created',
        rawStatus: 'CREATED',
        extensionStatus: 'none',
        sourceUpdatedAt: '2026-12-30T15:59:00.000Z',
      },
      {
        id: 'upd-real',
        bookingNumber: 'RG-504',
        customerName: 'عميل فعلي',
        bookingStatus: 'active',
        rawStatus: 'STARTED',
        extensionStatus: 'none',
        sourceUpdatedAt: '2026-12-30T15:58:00.000Z',
      },
    ],
    systemStatus: {
      api: 'healthy',
      database: 'healthy',
      sync: 'healthy',
      lastSuccessfulSyncAt: '2026-12-30T15:59:00.000Z',
    },
  });
  assert.equal(stream.some((e) => e.bookingNumber === 'RG-502'), false);
  assert.equal(stream.some((e) => e.bookingNumber === 'RG-504'), true);
});

test('Radar excludes previous-day overdue, treats مسحوبة as picked up, and respects verified extension return date', () => {
  const bookings = [
    makeBooking({
      id: 'withdrawn-future',
      bookingNumber: 'RG-W1',
      bookingStatus: 'active',
      rawStatus: 'مسحوبة',
      officialStatus: 'مسحوبة',
      pickupExecutionStatus: 'completed',
      pickupAt: '2026-12-30T14:00:00.000Z',
      dropoffAt: '2026-12-31T14:00:00.000Z',
    }),
    makeBooking({
      id: 'prev-day-pickup',
      bookingNumber: 'RG-PD1',
      bookingStatus: 'confirmed',
      pickupAt: '2026-12-29T10:00:00.000Z', // Yesterday
      dropoffAt: '2026-12-31T10:00:00.000Z',
    }),
    makeBooking({
      id: 'prev-day-return',
      bookingNumber: 'RG-PD2',
      bookingStatus: 'active',
      rawStatus: 'مسحوبة',
      pickupExecutionStatus: 'completed',
      pickupAt: '2026-12-25T10:00:00.000Z',
      dropoffAt: '2026-12-29T10:00:00.000Z', // Yesterday without extension
    }),
    makeBooking({
      id: 'extended-return',
      bookingNumber: 'RG-EX1',
      bookingStatus: 'active',
      rawStatus: 'مسحوبة',
      pickupExecutionStatus: 'completed',
      pickupAt: '2026-12-28T10:00:00.000Z',
      dropoffAt: '2026-12-30T15:00:00.000Z', // Would look overdue today without extension
      extensionStatus: 'source_extended',
      extensions: [
        {
          id: 'ext-1',
          source: 'rental_gate',
          status: 'confirmed',
          extendedAt: '2026-12-30T08:00:00.000Z',
          previousDropoffAt: '2026-12-30T15:00:00.000Z',
          newDropoffAt: '2027-01-02T15:00:00.000Z',
          confirmedOfficialDate: '2027-01-02T15:00:00.000Z',
          durationHours: 72,
          recordedAt: '2026-12-30T08:00:00.000Z',
        },
      ],
    }),
    makeBooking({
      id: 'cancelled-item',
      bookingNumber: 'RG-CN1',
      bookingStatus: 'cancelled',
      rawStatus: 'CANCELLED',
      pickupAt: '2026-12-30T17:00:00.000Z',
    }),
    makeBooking({
      id: 'rejected-item',
      bookingNumber: 'RG-RJ1',
      bookingStatus: 'rejected',
      rawStatus: 'REJECTED',
      pickupAt: '2026-12-30T17:00:00.000Z',
    }),
  ];

  const blips = classifyRadarBlips(bookings, NOW, {
    rangeHours: 24,
    timeZone: 'Asia/Riyadh',
    excludeHistoricalOverdue: true,
  });

  // Previous-day overdue, cancelled, and rejected must NEVER appear in current-day radar
  assert.equal(blips.some((b) => b.id === 'prev-day-pickup'), false);
  assert.equal(blips.some((b) => b.id === 'prev-day-return'), false);
  assert.equal(blips.some((b) => b.id === 'cancelled-item'), false);
  assert.equal(blips.some((b) => b.id === 'rejected-item'), false);

  // Extended return must NOT be flagged overdue on old return date
  const extBlip = blips.find((b) => b.id === 'extended-return');
  assert.equal(extBlip?.category === 'overdue', false);

  // مسحوبة with tomorrow return is NOT eligible for today-only dropoff_soon/pickup_soon; remains passive confirmed (PICKED_UP)
  const wBlip = blips.find((b) => b.id === 'withdrawn-future');
  assert.equal(wBlip?.category, 'confirmed');
  assert.equal(wBlip?.label, 'تم الاستلام (مسحوبة)');
});

test('Radar includes today and future pending bookings, excludes previous-day pending, and handles stale pending+مسحوبة', () => {
  const bookings = [
    makeBooking({
      id: 'pend-yesterday',
      bookingNumber: 'RG-PY1',
      bookingStatus: 'pending',
      rawStatus: 'PENDING',
      pickupAt: '2026-12-29T12:00:00.000Z',
    }),
    makeBooking({
      id: 'pend-today',
      bookingNumber: 'RG-PT1',
      bookingStatus: 'pending',
      rawStatus: 'PENDING',
      pickupAt: '2026-12-30T18:00:00.000Z',
    }),
    makeBooking({
      id: 'pend-future',
      bookingNumber: 'RG-PF1',
      bookingStatus: 'pending',
      rawStatus: 'PENDING',
      pickupAt: '2027-01-10T12:00:00.000Z',
    }),
    makeBooking({
      id: 'stale-pending-withdrawn',
      bookingNumber: 'RG-PW1',
      bookingStatus: 'pending',
      rawStatus: 'مسحوبة',
      officialStatus: 'مسحوبة',
      pickupAt: '2026-12-29T12:00:00.000Z',
      dropoffAt: '2026-12-30T20:00:00.000Z', // Return due in 4h today
    }),
  ];

  const blips = classifyRadarBlips(bookings, NOW, {
    rangeHours: 24,
    timeZone: 'Asia/Riyadh',
    excludeHistoricalOverdue: true,
  });

  assert.equal(blips.some((b) => b.id === 'pend-yesterday'), false);
  assert.equal(blips.find((b) => b.id === 'pend-today')?.category, 'pending');
  assert.equal(blips.find((b) => b.id === 'pend-future')?.category, 'pending');
  assert.equal(blips.find((b) => b.id === 'stale-pending-withdrawn')?.category, 'dropoff_soon');
});


