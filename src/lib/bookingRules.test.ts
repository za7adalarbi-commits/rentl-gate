import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking } from '../types';
import {
  buildBookingDraft,
  buildPriorityActionQueue,
  computeBookingFingerprint,
  computeDashboardMetrics,
  detectBookingAnomalies,
  isDropoffOverdue,
  isPickupOverdue,
  matchesBookingSection,
  mergeExtensionRecords,
  shouldIncomingOverwriteLocal,
} from './bookingRules';

const NOW = new Date('2026-12-30T10:00:00.000Z');

function makeBooking(overrides: Partial<Booking>): Booking {
  return {
    id: 'bk-1',
    bookingNumber: 'RG-10001',
    sourceId: 'src-10001',
    customerId: 'cust-1',
    customerName: 'فهد العتيبي',
    customerPhone: '+966501234567',
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt: '2026-12-29T08:00:00.000Z',
    pickupAt: '2026-12-30T12:00:00.000Z',
    dropoffAt: '2026-12-31T12:00:00.000Z',
    sourceUpdatedAt: '2026-12-29T08:05:00.000Z',
    dataFingerprint: 'fp_test',
    ...overrides,
  };
}

test('cancelled and rejected bookings are strictly excluded from overdue buckets', () => {
  const cancelledPast = makeBooking({
    bookingStatus: 'cancelled',
    pickupAt: '2026-12-28T09:00:00.000Z',
    dropoffAt: '2026-12-29T09:00:00.000Z',
  });
  const rejectedPast = makeBooking({
    bookingStatus: 'rejected',
    pickupAt: '2026-12-28T09:00:00.000Z',
    dropoffAt: '2026-12-29T09:00:00.000Z',
  });
  assert.equal(isPickupOverdue(cancelledPast, NOW), false);
  assert.equal(isDropoffOverdue(cancelledPast, NOW), false);
  assert.equal(matchesBookingSection(cancelledPast, 'overdue', NOW), false);
  assert.equal(matchesBookingSection(rejectedPast, 'overdue', NOW), false);
});

test('past pickup is NOT overdue if pickup execution is already completed', () => {
  const pickedUp = makeBooking({
    bookingStatus: 'active',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-29T10:00:00.000Z',
    dropoffAt: '2026-12-31T10:00:00.000Z',
  });
  assert.equal(isPickupOverdue(pickedUp, NOW), false);
  assert.equal(isDropoffOverdue(pickedUp, NOW), false);
  assert.equal(matchesBookingSection(pickedUp, 'overdue', NOW), false);
});

test('priority queue orders strictly: overdue pickup -> overdue dropoff -> upcoming -> pending -> created -> data error -> integration', () => {
  const bookings: Booking[] = [
    makeBooking({ id: 'b-created', bookingNumber: 'RG-5', bookingStatus: 'created', pickupAt: '2026-12-30T15:00:00.000Z' }),
    makeBooking({ id: 'b-pending', bookingNumber: 'RG-4', bookingStatus: 'pending', pickupAt: '2026-12-30T14:00:00.000Z' }),
    makeBooking({ id: 'b-upcoming', bookingNumber: 'RG-3', bookingStatus: 'confirmed', pickupAt: '2026-12-30T10:20:00.000Z' }),
    makeBooking({
      id: 'b-overdue-drop',
      bookingNumber: 'RG-2',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      pickupAt: '2026-12-28T10:00:00.000Z',
      dropoffAt: '2026-12-30T08:00:00.000Z',
    }),
    makeBooking({
      id: 'b-overdue-pick',
      bookingNumber: 'RG-1',
      bookingStatus: 'confirmed',
      pickupExecutionStatus: 'not_started',
      pickupAt: '2026-12-30T08:30:00.000Z',
    }),
  ];

  const queue = buildPriorityActionQueue(bookings, NOW, [
    { id: 'int-1', title: 'انتهاء التوكن', detail: '401 Unauthorized', timestamp: NOW.toISOString() },
  ]);

  assert.deepEqual(
    queue.map((q) => q.tier),
    [1, 2, 3, 4, 5, 7],
  );
  assert.equal(queue[0].booking?.bookingNumber, 'RG-1');
  assert.equal(queue[1].booking?.bookingNumber, 'RG-2');
});

test('draft generator produces Arabic summary including transformed Saudi call number', () => {
  const draft = buildBookingDraft(makeBooking({}), 'Asia/Riyadh', undefined, NOW);
  assert.match(draft, /RG-10001/);
  assert.match(draft, /90501234567/);
});

test('computeDashboardMetrics computes active, upcoming, completed, and attention counts accurately', () => {
  const bookings: Booking[] = [
    makeBooking({ id: '1', bookingStatus: 'active', pickupExecutionStatus: 'completed', pickupAt: '2026-12-29T10:00:00.000Z', dropoffAt: '2026-12-31T10:00:00.000Z' }),
    makeBooking({ id: '2', bookingStatus: 'confirmed', pickupAt: '2026-12-30T14:00:00.000Z' }),
    makeBooking({ id: '3', bookingStatus: 'completed', pickupExecutionStatus: 'completed', dropoffExecutionStatus: 'completed', pickupAt: '2026-12-25T10:00:00.000Z', dropoffAt: '2026-12-27T10:00:00.000Z' }),
    makeBooking({ id: '4', bookingStatus: 'pending', pickupAt: '2026-12-30T16:00:00.000Z' }),
    makeBooking({ id: '5', bookingStatus: 'confirmed', pickupAt: '2026-12-30T08:00:00.000Z' }), // overdue pickup -> attention
    makeBooking({
      id: '6',
      bookingStatus: 'confirmed',
      pickupAt: '2026-12-31T10:00:00.000Z',
      extensions: [
        {
          id: 'ext-pending',
          source: 'rental_gate',
          status: 'pending',
          extendedAt: '2026-12-30T09:00:00.000Z',
          previousDropoffAt: '2027-01-01T10:00:00.000Z',
          newDropoffAt: '2027-01-02T10:00:00.000Z',
          durationHours: 24,
          recordedAt: '2026-12-30T09:01:00.000Z',
        },
      ],
    }),
  ];
  const m = computeDashboardMetrics(bookings, 3, NOW, 'Asia/Riyadh');
  assert.equal(m.total, 6);
  assert.equal(m.active, 1);
  assert.equal(m.upcoming, 3);
  assert.equal(m.completed, 1);
  assert.equal(m.pending, 1);
  assert.equal(m.overduePickup, 1);
  assert.equal(m.attention, 3); // pending + overdue + pending extension
  assert.equal(m.unreadNotifications, 3);
});

test('computeBookingFingerprint detects changes in rawStatus, extensions, discounts, originalDropoffAt, and integrity flags', () => {
  const base = makeBooking({ rawStatus: 'confirmed' });
  const baseFp = computeBookingFingerprint(base);
  assert.equal(computeBookingFingerprint({ ...base }), baseFp);
  assert.notEqual(computeBookingFingerprint({ ...base, rawStatus: 'approved_by_ops' }), baseFp);
  assert.notEqual(computeBookingFingerprint({ ...base, originalDropoffAt: '2026-12-31T08:00:00.000Z' }), baseFp);
  assert.notEqual(computeBookingFingerprint({ ...base, dataIntegrityIssue: 'missing_plate' }), baseFp);
  assert.notEqual(computeBookingFingerprint({ ...base, discounts: { couponCode: 'SAVE5' } }), baseFp);
  assert.notEqual(
    computeBookingFingerprint({
      ...base,
      extensions: [
        {
          id: 'e1',
          source: 'rental_gate',
          status: 'confirmed',
          extendedAt: '2026-12-30T08:00:00.000Z',
          previousDropoffAt: '2026-12-31T12:00:00.000Z',
          newDropoffAt: '2027-01-01T12:00:00.000Z',
          durationHours: 24,
          recordedAt: '2026-12-30T08:01:00.000Z',
        },
      ],
    }),
    baseFp,
  );
});

test('mergeExtensionRecords deduplicates by apiReference/id and keeps newer recordedAt in chronological order', () => {
  const existing: NonNullable<Booking['extensions']> = [
    {
      id: 'ext-a',
      apiReference: 'REF-1',
      source: 'rental_gate',
      status: 'pending',
      extendedAt: '2026-12-30T09:00:00.000Z',
      previousDropoffAt: '2026-12-31T12:00:00.000Z',
      newDropoffAt: '2027-01-01T12:00:00.000Z',
      durationHours: 24,
      recordedAt: '2026-12-30T09:00:00.000Z',
    },
    {
      id: 'ext-early',
      source: 'operator_local',
      status: 'local_recorded',
      extendedAt: '2026-12-29T10:00:00.000Z',
      previousDropoffAt: '2026-12-30T12:00:00.000Z',
      newDropoffAt: '2026-12-31T12:00:00.000Z',
      durationHours: 24,
      recordedAt: '2026-12-29T10:00:00.000Z',
    },
  ];
  const incoming: NonNullable<Booking['extensions']> = [
    {
      id: 'ext-a-confirmed',
      apiReference: 'REF-1',
      source: 'rental_gate',
      status: 'confirmed',
      extendedAt: '2026-12-30T09:00:00.000Z',
      previousDropoffAt: '2026-12-31T12:00:00.000Z',
      newDropoffAt: '2027-01-01T12:00:00.000Z',
      durationHours: 24,
      recordedAt: '2026-12-30T10:00:00.000Z',
    },
  ];
  const merged = mergeExtensionRecords(existing, incoming);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'ext-early');
  assert.equal(merged[1].status, 'confirmed');
});

test('shouldIncomingOverwriteLocal prevents older source timestamps from overwriting newer records', () => {
  assert.equal(
    shouldIncomingOverwriteLocal('2026-12-30T10:00:00.000Z', '2026-12-30T09:59:59.000Z'),
    false,
  );
  assert.equal(
    shouldIncomingOverwriteLocal('2026-12-30T10:00:00.000Z', '2026-12-30T10:00:00.000Z'),
    true,
  );
  assert.equal(
    shouldIncomingOverwriteLocal('2026-12-30T10:00:00.000Z', '2026-12-30T10:05:00.000Z'),
    true,
  );
});

test('detectBookingAnomalies identifies duplicate numbers, invalid date order, extension mismatch, and missing records', () => {
  const bookings: Booking[] = [
    makeBooking({ id: 'a', bookingNumber: 'RG-DUP' }),
    makeBooking({ id: 'b', bookingNumber: 'rg-dup', pickupAt: '2026-12-31T12:00:00.000Z', dropoffAt: '2026-12-30T12:00:00.000Z' }),
    makeBooking({ id: 'c', bookingNumber: 'RG-EXT-BAD', extensionStatus: 'source_extended', originalDropoffAt: undefined, extensions: [] }),
    makeBooking({ id: 'd', bookingNumber: 'RG-GONE', missingFromSourceAt: '2026-12-30T09:00:00.000Z' }),
  ];
  const anomalies = detectBookingAnomalies(bookings);
  assert.deepEqual(anomalies.duplicateBookingNumbers, ['RG-DUP']);
  assert.deepEqual(anomalies.invalidDateOrderBookingNumbers, ['rg-dup']);
  assert.deepEqual(anomalies.extensionMismatchBookingNumbers, ['RG-EXT-BAD']);
  assert.deepEqual(anomalies.missingFromSourceBookingNumbers, ['RG-GONE']);
});
