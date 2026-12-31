import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking } from '../types';
import {
  buildBookingDraft,
  buildPriorityActionQueue,
  classifyReservationCategory,
  computeAllSectionCounts,
  computeBookingFingerprint,
  computeDashboardMetrics,
  detectBookingAnomalies,
  isBookingAwaitingPickup,
  isBookingOverdue,
  isConfirmedRawStatus,
  isCreatedBooking,
  isDropoffOverdue,
  isPickupOverdue,
  matchesBookingSection,
  mergeExtensionRecords,
  resolveOperationalClassification,
  shouldIncomingOverwriteLocal,
} from './bookingRules';
import { getOperationalStatusLabel } from './bookingCopy';
import { createEmptyFilterQuery, matchesAdvancedFilter, matchesQuickSearch } from './filters';
import { mapRawStatusToBookingStatus } from './createdReservations';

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
  assert.equal(m.upcoming, 2); // Only confirmed bookings genuinely awaiting pickup (excludes pending id: '4')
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

test('Scenario 1 & 2: CREATED reservations past pickup or return deadlines are NEVER overdue and remain newly_created', () => {
  const createdPastPickup = makeBooking({
    id: 'cr-1',
    bookingNumber: 'RG-CR1',
    bookingStatus: 'created',
    rawStatus: 'CREATED',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-28T08:00:00.000Z',
    dropoffAt: '2026-12-31T08:00:00.000Z',
  });
  const createdPastReturn = makeBooking({
    id: 'cr-2',
    bookingNumber: 'RG-CR2',
    bookingStatus: 'created',
    rawStatus: 'CREATED',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-20T08:00:00.000Z',
    dropoffAt: '2026-12-25T08:00:00.000Z',
  });
  const createdViaRawOnly = makeBooking({
    id: 'cr-3',
    bookingNumber: 'RG-CR3',
    bookingStatus: 'confirmed',
    rawStatus: ' created ',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-20T08:00:00.000Z',
    dropoffAt: '2026-12-25T08:00:00.000Z',
  });

  for (const bk of [createdPastPickup, createdPastReturn, createdViaRawOnly]) {
    assert.equal(isCreatedBooking(bk), true);
    assert.equal(isPickupOverdue(bk, NOW), false);
    assert.equal(isDropoffOverdue(bk, NOW), false);
    assert.equal(isBookingOverdue(bk, NOW), false);
    assert.equal(matchesBookingSection(bk, 'overdue', NOW), false);
    assert.equal(matchesBookingSection(bk, 'overdue_pickup', NOW), false);
    assert.equal(matchesBookingSection(bk, 'overdue_dropoff', NOW), false);
    assert.equal(matchesBookingSection(bk, 'created', NOW), true);
    assert.equal(classifyReservationCategory(bk, NOW), 'newly_created');
    assert.equal(getOperationalStatusLabel(bk, NOW).label, 'حجز جديد (تم الإنشاء)');
  }
});

test('Scenario 3 & 4: Confirmed past pickup is overdue_pickup; active verified rental past return is overdue_return', () => {
  const confirmedLatePickup = makeBooking({
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    pickupAt: '2026-12-30T08:00:00.000Z',
    dropoffAt: '2027-01-02T08:00:00.000Z',
  });
  assert.equal(isPickupOverdue(confirmedLatePickup, NOW), true);
  assert.equal(isDropoffOverdue(confirmedLatePickup, NOW), false);
  assert.equal(isBookingOverdue(confirmedLatePickup, NOW), true);
  assert.equal(classifyReservationCategory(confirmedLatePickup, NOW), 'overdue_pickup');

  const activeLateReturn = makeBooking({
    bookingStatus: 'active',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-27T08:00:00.000Z',
    dropoffAt: '2026-12-30T08:00:00.000Z',
  });
  assert.equal(isPickupOverdue(activeLateReturn, NOW), false);
  assert.equal(isDropoffOverdue(activeLateReturn, NOW), true);
  assert.equal(isBookingOverdue(activeLateReturn, NOW), true);
  assert.equal(classifyReservationCategory(activeLateReturn, NOW), 'overdue_return');
});

test('Scenario 5, 6, 7: Completed, cancelled, and rejected bookings are never overdue', () => {
  for (const status of ['completed', 'cancelled', 'rejected'] as const) {
    const bk = makeBooking({
      bookingStatus: status,
      pickupExecutionStatus: status === 'completed' ? 'completed' : 'not_started',
      dropoffExecutionStatus: status === 'completed' ? 'completed' : 'not_started',
      pickupAt: '2026-12-20T08:00:00.000Z',
      dropoffAt: '2026-12-22T08:00:00.000Z',
    });
    assert.equal(isPickupOverdue(bk, NOW), false);
    assert.equal(isDropoffOverdue(bk, NOW), false);
    assert.equal(isBookingOverdue(bk, NOW), false);
    assert.equal(classifyReservationCategory(bk, NOW), status);
  }
});

test('Scenario 8 & 9: Picked-up bookings are never overdue pickup; unverified pickup is never assumed active or overdue return', () => {
  const alreadyPickedUp = makeBooking({
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-29T08:00:00.000Z',
    dropoffAt: '2027-01-02T08:00:00.000Z',
  });
  assert.equal(isPickupOverdue(alreadyPickedUp, NOW), false);
  assert.equal(isDropoffOverdue(alreadyPickedUp, NOW), false);
  assert.equal(classifyReservationCategory(alreadyPickedUp, NOW), 'rental_active');

  const unverifiedConfirmedPastDropoff = makeBooking({
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-25T08:00:00.000Z',
    dropoffAt: '2026-12-28T08:00:00.000Z',
  });
  assert.equal(isPickupOverdue(unverifiedConfirmedPastDropoff, NOW), true);
  assert.equal(isDropoffOverdue(unverifiedConfirmedPastDropoff, NOW), false);

  const pendingPastBoth = makeBooking({
    bookingStatus: 'pending',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-25T08:00:00.000Z',
    dropoffAt: '2026-12-28T08:00:00.000Z',
  });
  assert.equal(isPickupOverdue(pendingPastBoth, NOW), false);
  assert.equal(isDropoffOverdue(pendingPastBoth, NOW), false);
  assert.equal(classifyReservationCategory(pendingPastBoth, NOW), 'pending_confirmation');
});

test('classifyReservationCategory distinguishes approved, awaiting_pickup, and confirmed accurately', () => {
  const approved = makeBooking({
    bookingStatus: 'confirmed',
    rawStatus: 'APPROVED',
    pickupAt: '2027-01-05T10:00:00.000Z',
  });
  assert.equal(classifyReservationCategory(approved, NOW), 'approved');

  const awaiting = makeBooking({
    bookingStatus: 'confirmed',
    rawStatus: 'CONFIRMED',
    pickupAt: '2026-12-30T15:00:00.000Z',
  });
  assert.equal(classifyReservationCategory(awaiting, NOW), 'awaiting_pickup');

  const confirmedFar = makeBooking({
    bookingStatus: 'confirmed',
    rawStatus: 'CONFIRMED',
    pickupAt: '2027-01-10T10:00:00.000Z',
  });
  assert.equal(classifyReservationCategory(confirmedFar, NOW), 'awaiting_pickup');
  assert.equal(resolveOperationalClassification(confirmedFar), 'AWAITING_PICKUP');
});

test('computeDashboardMetrics & priorityQueue strictly exclude CREATED from overdue, upcoming, and today pickup/dropoff KPIs', () => {
  const createdPast = makeBooking({
    id: 'cp-1',
    bookingNumber: 'RG-CP1',
    bookingStatus: 'created',
    rawStatus: 'CREATED',
    pickupAt: '2026-12-30T08:00:00.000Z',
    dropoffAt: '2026-12-30T09:00:00.000Z',
  });
  const createdSoon = makeBooking({
    id: 'cp-2',
    bookingNumber: 'RG-CP2',
    bookingStatus: 'created',
    rawStatus: 'CREATED',
    pickupAt: '2026-12-30T10:20:00.000Z',
    dropoffAt: '2026-12-31T10:20:00.000Z',
  });

  const m = computeDashboardMetrics([createdPast, createdSoon], 0, NOW, 'Asia/Riyadh');
  assert.equal(m.created, 2);
  assert.equal(m.overdue, 0);
  assert.equal(m.overduePickup, 0);
  assert.equal(m.overdueDropoff, 0);
  assert.equal(m.upcoming, 0);
  assert.equal(m.todayPickups, 0);
  assert.equal(m.todayDropoffs, 0);
  assert.equal(m.attention, 0);

  const queue = buildPriorityActionQueue([createdPast, createdSoon], NOW);
  assert.deepEqual(
    queue.map((q) => q.tier),
    [5, 5],
  );
  assert.equal(queue.every((q) => q.isOverdue === false), true);
  assert.equal(getOperationalStatusLabel(createdSoon, NOW).label, 'حجز جديد (تم الإنشاء)');
});

test('computeAllSectionCounts single-pass matches matchesBookingSection across all 11 sections', () => {
  const sample: Booking[] = [
    makeBooking({ id: 'c1', bookingNumber: '1', bookingStatus: 'created', rawStatus: 'CREATED' }),
    makeBooking({ id: 'p1', bookingNumber: '2', bookingStatus: 'pending', rawStatus: 'IN_PROGRESS', pickupAt: '2026-12-28T08:00:00.000Z' }),
    makeBooking({ id: 'h1', bookingNumber: '3', bookingStatus: 'active', rawStatus: 'STARTED', pickupAt: '2026-11-10T08:00:00.000Z', dropoffAt: '2026-11-15T08:00:00.000Z' }),
    makeBooking({ id: 'e1', bookingNumber: '4', bookingStatus: 'active', rawStatus: 'EXTENDED', extensionStatus: 'source_extended', dropoffAt: '2027-01-05T08:00:00.000Z' }),
    makeBooking({ id: 'x1', bookingNumber: '5', bookingStatus: 'cancelled', rawStatus: 'CANCELLED' }),
    makeBooking({ id: 'r1', bookingNumber: '6', bookingStatus: 'rejected', rawStatus: 'DECLINED' }),
  ];
  const singlePass = computeAllSectionCounts(sample, NOW, 'Asia/Riyadh', 0);
  const sections = [
    'all',
    'created',
    'pending',
    'awaiting_pickup',
    'overdue',
    'overdue_current',
    'overdue_historical',
    'overdue_pickup',
    'overdue_dropoff',
    'auto_extended',
    'cancelled',
    'rejected',
  ] as const;
  for (const s of sections) {
    const expected = sample.filter((b) => matchesBookingSection(b, s, NOW, 'Asia/Riyadh', 0)).length;
    assert.equal(singlePass[s], expected, `mismatch on section ${s}`);
  }
});

test('مسحوبة maps to PICKED_UP while preserving verbatim officialStatus and is excluded from awaiting/overdue pickup', () => {
  const withdrawn = makeBooking({
    id: 'w-1',
    bookingNumber: 'RG-W-100',
    bookingStatus: 'active',
    rawStatus: 'مسحوبة',
    officialStatus: 'مسحوبة',
    pickupExecutionStatus: 'not_started', // Even if execution field lagged behind official status
    pickupAt: '2026-12-29T08:00:00.000Z',
    dropoffAt: '2027-01-02T08:00:00.000Z',
  });
  const m = computeDashboardMetrics([withdrawn], 0, NOW, 'Asia/Riyadh');
  assert.equal(m.active, 1);
  assert.equal(m.upcoming, 0);
  assert.equal(m.overduePickup, 0);
  assert.equal(m.todayPickups, 0);
  assert.equal(withdrawn.rawStatus, 'مسحوبة');
  assert.equal(withdrawn.officialStatus, 'مسحوبة');
  assert.equal(getOperationalStatusLabel(withdrawn, NOW).label, 'تم الاستلام (PICKED_UP)');

  const queue = buildPriorityActionQueue([withdrawn], NOW, [], 60, 'Asia/Riyadh');
  assert.equal(queue.some((q) => q.tier === 1), false);
});

test('cancelled and rejected records are excluded from active counters and priority action queue', () => {
  const cancelled = makeBooking({
    id: 'x-1',
    bookingNumber: 'RG-X1',
    bookingStatus: 'cancelled',
    rawStatus: 'CANCELLED',
    pickupAt: '2026-12-30T11:00:00.000Z',
  });
  const rejected = makeBooking({
    id: 'r-1',
    bookingNumber: 'RG-R1',
    bookingStatus: 'rejected',
    rawStatus: 'DECLINED',
    pickupAt: '2026-12-30T11:00:00.000Z',
  });
  const active = makeBooking({
    id: 'a-1',
    bookingNumber: 'RG-A1',
    bookingStatus: 'confirmed',
    rawStatus: 'CONFIRMED',
    pickupAt: '2026-12-30T15:00:00.000Z',
  });
  const m = computeDashboardMetrics([cancelled, rejected, active], 0, NOW, 'Asia/Riyadh');
  assert.equal(m.total, 1);
  assert.equal(m.cancelled, 0);
  assert.equal(m.rejected, 0);
  const counts = computeAllSectionCounts([cancelled, rejected, active], NOW, 'Asia/Riyadh', 0);
  assert.equal(counts.all, 1);
  assert.equal(counts.cancelled, 1); // Preserved for historical awareness only
  assert.equal(counts.rejected, 1);
  const queue = buildPriorityActionQueue([cancelled, rejected, active], NOW, [], 60, 'Asia/Riyadh');
  assert.equal(queue.some((q) => q.booking?.id === 'x-1' || q.booking?.id === 'r-1'), false);
});

test('Confirmed reservations (مؤكد/CONFIRMED) classify as AWAITING_PICKUP across past, today, and future dates while preserving official status', () => {
  assert.equal(isConfirmedRawStatus('مؤكد'), true);
  assert.equal(isConfirmedRawStatus('مؤكدة'), true);
  assert.equal(isConfirmedRawStatus('CONFIRMED'), true);
  assert.equal(isConfirmedRawStatus('مسحوبة'), false);
  assert.equal(mapRawStatusToBookingStatus('مؤكد'), 'confirmed');

  const pastConfirmed = makeBooking({
    id: 'cf-past',
    bookingNumber: 'RG-CF-PAST',
    bookingStatus: 'confirmed',
    rawStatus: 'مؤكد',
    officialStatus: 'مؤكد',
    operationalClassification: resolveOperationalClassification({
      bookingStatus: 'confirmed',
      rawStatus: 'مؤكد',
      officialStatus: 'مؤكد',
      pickupExecutionStatus: 'not_started',
    }),
    pickupAt: '2026-12-28T09:00:00.000Z', // Past
    dropoffAt: '2027-01-02T09:00:00.000Z',
  });
  const todayConfirmed = makeBooking({
    id: 'cf-today',
    bookingNumber: 'RG-CF-TODAY',
    bookingStatus: 'confirmed',
    rawStatus: 'مؤكد',
    officialStatus: 'مؤكد',
    operationalClassification: resolveOperationalClassification({
      bookingStatus: 'confirmed',
      rawStatus: 'مؤكد',
      officialStatus: 'مؤكد',
      pickupExecutionStatus: 'not_started',
    }),
    pickupAt: '2026-12-30T14:00:00.000Z', // Today
    dropoffAt: '2027-01-03T14:00:00.000Z',
  });
  const futureConfirmed = makeBooking({
    id: 'cf-future',
    bookingNumber: 'RG-CF-FUTURE',
    bookingStatus: 'confirmed',
    rawStatus: 'مؤكد',
    officialStatus: 'مؤكد',
    operationalClassification: resolveOperationalClassification({
      bookingStatus: 'confirmed',
      rawStatus: 'مؤكد',
      officialStatus: 'مؤكد',
      pickupExecutionStatus: 'not_started',
    }),
    pickupAt: '2027-01-20T10:00:00.000Z', // Future
    dropoffAt: '2027-01-25T10:00:00.000Z',
  });
  // Even if bookingStatus lagged as 'pending', raw official status 'مؤكد' must still classify as AWAITING_PICKUP
  const stalePendingConfirmed = makeBooking({
    id: 'cf-stale',
    bookingNumber: 'RG-CF-STALE',
    bookingStatus: 'pending',
    rawStatus: 'مؤكد',
    officialStatus: 'مؤكد',
    pickupAt: '2027-02-01T10:00:00.000Z',
  });
  // Withdrawn (مسحوبة) must NOT be awaiting pickup
  const withdrawn = makeBooking({
    id: 'cf-withdrawn',
    bookingNumber: 'RG-CF-W',
    bookingStatus: 'confirmed',
    rawStatus: 'مسحوبة',
    officialStatus: 'مسحوبة',
    pickupAt: '2026-12-30T14:00:00.000Z',
  });
  // Cancelled & rejected with stale confirmed status must NOT be awaiting pickup
  const cancelledStale = makeBooking({
    id: 'cf-cancel',
    bookingNumber: 'RG-CF-X',
    bookingStatus: 'confirmed',
    rawStatus: 'ملغي',
    officialStatus: 'ملغي',
    pickupAt: '2026-12-30T14:00:00.000Z',
  });
  const rejectedStale = makeBooking({
    id: 'cf-reject',
    bookingNumber: 'RG-CF-R',
    bookingStatus: 'confirmed',
    rawStatus: 'مرفوض',
    officialStatus: 'مرفوض',
    pickupAt: '2026-12-30T14:00:00.000Z',
  });

  const all = [pastConfirmed, todayConfirmed, futureConfirmed, stalePendingConfirmed, withdrawn, cancelledStale, rejectedStale];

  for (const b of [pastConfirmed, todayConfirmed, futureConfirmed, stalePendingConfirmed]) {
    assert.equal(resolveOperationalClassification(b), 'AWAITING_PICKUP');
    assert.equal(isBookingAwaitingPickup(b), true);
    assert.equal(matchesBookingSection(b, 'awaiting_pickup', NOW, 'Asia/Riyadh'), true);
    assert.equal(matchesBookingSection(b, 'pending', NOW, 'Asia/Riyadh'), false);
    assert.equal(b.rawStatus, 'مؤكد');
    assert.equal(b.officialStatus, 'مؤكد');
  }

  for (const b of [withdrawn, cancelledStale, rejectedStale]) {
    assert.equal(isBookingAwaitingPickup(b), false);
    assert.equal(matchesBookingSection(b, 'awaiting_pickup', NOW, 'Asia/Riyadh'), false);
    assert.notEqual(resolveOperationalClassification(b), 'AWAITING_PICKUP');
  }
  assert.equal(resolveOperationalClassification(withdrawn), 'PICKED_UP');
  assert.equal(resolveOperationalClassification(cancelledStale), 'CANCELLED');
  assert.equal(resolveOperationalClassification(rejectedStale), 'REJECTED');

  const counts = computeAllSectionCounts(all, NOW, 'Asia/Riyadh', 0);
  assert.equal(counts.awaiting_pickup, 4);
  assert.equal(counts.pending, 0);

  const m = computeDashboardMetrics(all, 0, NOW, 'Asia/Riyadh');
  assert.equal(m.awaitingPickup, 4);
  assert.equal(m.todayPickups, 1); // ONLY today's confirmed pickup
  assert.equal(m.pending, 0);
  assert.equal(m.active, 1);

  // Search and advanced filter recognize both official Arabic status and AWAITING_PICKUP
  assert.equal(matchesQuickSearch(pastConfirmed, 'مؤكد'), true);
  assert.equal(matchesQuickSearch(pastConfirmed, 'AWAITING_PICKUP'), true);
  const filter = createEmptyFilterQuery();
  filter.conditions.push({
    id: 'c1',
    field: 'bookingStatus',
    operator: 'equals',
    value: 'AWAITING_PICKUP',
  });
  assert.equal(matchesAdvancedFilter(futureConfirmed, filter, 'Asia/Riyadh'), true);
  assert.equal(matchesAdvancedFilter(withdrawn, filter, 'Asia/Riyadh'), false);
});


