import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking } from '../types';
import {
  CANCELLATION_REASON_UNAVAILABLE,
  computeDashboardMetrics,
  computeHistoricalOverdueSummary,
  getZonedYearMonthKey,
  isCurrentMonthOverdue,
  isHistoricalOverdue,
  matchesBookingSection,
  REJECTION_REASON_UNAVAILABLE,
} from './bookingRules';
import { normalizeRentalGateAnyReservation } from './createdReservations';
import { planBookingReminders, reconcileBookingNotifications } from './notifications';
import { classifyRadarBlips } from './radar';
import { fetchAllReservationsFromRentalGate } from '../../server/rentalGateClient';
import { store } from '../../server/store';
import { upsertBookingFromSource } from '../../server/syncEngine';

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: overrides.id ?? 'b_test_1',
    bookingNumber: overrides.bookingNumber ?? 'RG-1001',
    sourceId: overrides.sourceId ?? '1001',
    customerId: overrides.customerId ?? 'cust_1',
    customerName: overrides.customerName ?? 'أحمد محمد',
    customerPhone: overrides.customerPhone ?? '0501234567',
    bookingStatus: overrides.bookingStatus ?? 'confirmed',
    rawStatus: overrides.rawStatus ?? 'CONFIRMED',
    pickupExecutionStatus: overrides.pickupExecutionStatus ?? 'not_started',
    dropoffExecutionStatus: overrides.dropoffExecutionStatus ?? 'not_started',
    extensionStatus: overrides.extensionStatus ?? 'none',
    createdAt: overrides.createdAt ?? '2026-10-01T08:00:00.000Z',
    pickupAt: overrides.pickupAt ?? '2026-12-10T10:00:00.000Z',
    dropoffAt: overrides.dropoffAt ?? '2026-12-15T10:00:00.000Z',
    sourceUpdatedAt: overrides.sourceUpdatedAt ?? '2026-12-01T10:00:00.000Z',
    dataFingerprint: overrides.dataFingerprint ?? 'fp_1',
    ...overrides,
  };
}

test('exact Arabic unavailable reason constants match specification', () => {
  assert.equal(REJECTION_REASON_UNAVAILABLE, 'سبب الرفض غير متوفر في البيانات الرسمية');
  assert.equal(CANCELLATION_REASON_UNAVAILABLE, 'سبب الإلغاء غير متوفر في البيانات الرسمية');
});

test('separates previous-month and previous-year overdue from current-month overdue using full YYYY-MM', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const tz = 'Asia/Riyadh';

  assert.equal(getZonedYearMonthKey(now, tz), '2026-12');

  const prevMonth = makeBooking({
    id: 'b_prev_m',
    bookingNumber: 'RG-PM',
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    pickupAt: '2026-11-15T09:00:00.000Z',
    dropoffAt: '2026-11-20T09:00:00.000Z',
  });
  const prevYearSameMonth = makeBooking({
    id: 'b_prev_y',
    bookingNumber: 'RG-PY',
    bookingStatus: 'active',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2025-12-01T09:00:00.000Z',
    dropoffAt: '2025-12-05T09:00:00.000Z',
  });
  const currentMonth = makeBooking({
    id: 'b_cur',
    bookingNumber: 'RG-CUR',
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    pickupAt: '2026-12-05T09:00:00.000Z',
    dropoffAt: '2026-12-10T09:00:00.000Z',
  });

  assert.equal(isHistoricalOverdue(prevMonth, now, tz), true);
  assert.equal(isCurrentMonthOverdue(prevMonth, now, tz), false);
  assert.equal(matchesBookingSection(prevMonth, 'overdue_historical', now, tz), true);
  assert.equal(matchesBookingSection(prevMonth, 'overdue_current', now, tz), false);

  assert.equal(isHistoricalOverdue(prevYearSameMonth, now, tz), true);
  assert.equal(isCurrentMonthOverdue(prevYearSameMonth, now, tz), false);

  assert.equal(isCurrentMonthOverdue(currentMonth, now, tz), true);
  assert.equal(isHistoricalOverdue(currentMonth, now, tz), false);
  assert.equal(matchesBookingSection(currentMonth, 'overdue_current', now, tz), true);
  assert.equal(matchesBookingSection(currentMonth, 'overdue_historical', now, tz), false);
});

test('respects timezone month boundary (2026-11-30T22:30Z is 2026-12-01 in Asia/Riyadh)', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const booking = makeBooking({
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    pickupAt: '2026-11-30T22:30:00.000Z', // 2026-12-01 01:30 Asia/Riyadh
  });
  assert.equal(isCurrentMonthOverdue(booking, now, 'Asia/Riyadh'), true);
  assert.equal(isHistoricalOverdue(booking, now, 'Asia/Riyadh'), false);
  assert.equal(isHistoricalOverdue(booking, now, 'UTC'), true);
});

test('excludes completed, FINISHED_BY_DRIVER, cancelled, rejected, and CREATED from historical overdue', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const pastPickup = '2026-09-01T09:00:00.000Z';
  const pastDropoff = '2026-09-05T09:00:00.000Z';

  const excluded: Booking[] = [
    makeBooking({ bookingStatus: 'completed', rawStatus: 'FINISHED', pickupAt: pastPickup, dropoffAt: pastDropoff }),
    makeBooking({ bookingStatus: 'active', rawStatus: 'FINISHED_BY_DRIVER', pickupExecutionStatus: 'completed', pickupAt: pastPickup, dropoffAt: pastDropoff }),
    makeBooking({ bookingStatus: 'cancelled', rawStatus: 'CANCELLED', pickupAt: pastPickup, dropoffAt: pastDropoff }),
    makeBooking({ bookingStatus: 'rejected', rawStatus: 'DECLINED', pickupAt: pastPickup, dropoffAt: pastDropoff }),
    makeBooking({ bookingStatus: 'created', rawStatus: 'CREATED', pickupAt: pastPickup, dropoffAt: pastDropoff }),
  ];

  for (const b of excluded) {
    assert.equal(isHistoricalOverdue(b, now, 'Asia/Riyadh'), false, `Should exclude ${b.rawStatus}`);
    assert.equal(isCurrentMonthOverdue(b, now, 'Asia/Riyadh'), false, `Should exclude ${b.rawStatus}`);
  }
});

test('computeHistoricalOverdueSummary and computeDashboardMetrics aggregate counts accurately', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const bookings: Booking[] = [
    makeBooking({
      id: 'h1',
      bookingNumber: 'H-OCT-PICKUP',
      bookingStatus: 'confirmed',
      pickupAt: '2026-10-10T09:00:00.000Z',
      dropoffAt: '2026-10-12T09:00:00.000Z',
    }),
    makeBooking({
      id: 'h2',
      bookingNumber: 'H-NOV-DROP',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      pickupAt: '2026-11-01T09:00:00.000Z',
      dropoffAt: '2026-11-05T09:00:00.000Z',
    }),
    makeBooking({
      id: 'h3',
      bookingNumber: 'H-2025-OLDEST',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      pickupAt: '2025-12-01T09:00:00.000Z',
      dropoffAt: '2025-12-02T09:00:00.000Z',
    }),
    makeBooking({
      id: 'c1',
      bookingNumber: 'C-CUR',
      bookingStatus: 'confirmed',
      pickupAt: '2026-12-05T09:00:00.000Z',
      dropoffAt: '2026-12-08T09:00:00.000Z',
    }),
  ];

  const summary = computeHistoricalOverdueSummary(bookings, now, 'Asia/Riyadh');
  assert.equal(summary.total, 3);
  assert.equal(summary.pickupCount, 1);
  assert.equal(summary.dropoffCount, 2);
  assert.equal(summary.oldest?.booking.bookingNumber, 'H-2025-OLDEST');
  assert.deepEqual(
    summary.byYearMonth.map((g) => g.yearMonth),
    ['2025-12', '2026-10', '2026-11'],
  );

  const metrics = computeDashboardMetrics(bookings, 0, now, 'Asia/Riyadh', 0);
  assert.equal(metrics.overdueCurrent, 1);
  assert.equal(metrics.overdueHistorical, 3);
  assert.equal(metrics.overdueHistoricalPickup, 1);
  assert.equal(metrics.overdueHistoricalDropoff, 2);
});

test('Radar excludes historical overdue by default and Notifications never spam current alerts for historical overdue', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const historical = makeBooking({
    id: 'rad_hist',
    bookingNumber: 'HIST-1',
    bookingStatus: 'confirmed',
    pickupAt: '2026-10-01T09:00:00.000Z',
    dropoffAt: '2026-10-05T09:00:00.000Z',
  });
  const current = makeBooking({
    id: 'rad_cur',
    bookingNumber: 'CUR-1',
    bookingStatus: 'confirmed',
    pickupAt: '2026-12-10T09:00:00.000Z',
    dropoffAt: '2026-12-12T09:00:00.000Z',
  });

  const defaultBlips = classifyRadarBlips([historical, current], now, {
    rangeHours: 24,
    timeZone: 'Asia/Riyadh',
  });
  // Both historical (Oct) and previous-day overdue (Dec 10 vs Dec 20) are excluded from current-day radar
  assert.equal(defaultBlips.length, 0);

  const includedBlips = classifyRadarBlips([historical, current], now, {
    rangeHours: 24,
    timeZone: 'Asia/Riyadh',
    excludeHistoricalOverdue: false,
  });
  assert.equal(includedBlips.length, 2);

  assert.equal(planBookingReminders(historical, 5, now, 'Asia/Riyadh').length, 0);
  assert.equal(planBookingReminders(current, 5, now, 'Asia/Riyadh').length, 0);
  const reconciled = reconcileBookingNotifications([], historical, now.toISOString(), 5, 'Asia/Riyadh');
  assert.equal(reconciled.length, 0);
});

test('normalizeRentalGateAnyReservation extracts verbatim cancellation/rejection fields without fabricating missing reasons', () => {
  const cancelledRaw = {
    reservationId: '9001',
    bookingNumber: 'RG-9001',
    status: 'CANCELLED',
    customerName: 'سارة علي',
    customerPhone: '0551112233',
    cancellationReason: 'تغيير خطة السفر',
    cancellationReasonCode: 'CUST_PLAN_CHANGE',
    cancellationNotes: 'تم الإلغاء قبل الموعد بيوم',
    cancellationSource: 'APP',
    cancelledBy: { fullName: 'سارة علي' },
    cancelledAt: '2026-11-10T10:00:00',
    refundAmount: 450,
    refundStatus: 'COMPLETED',
    createdAt: '2026-11-01T10:00:00',
    pickupAt: '2026-11-12T10:00:00',
    dropoffAt: '2026-11-15T10:00:00',
  };
  const cancelled = normalizeRentalGateAnyReservation(cancelledRaw);
  assert.ok(cancelled);
  assert.equal(cancelled.bookingStatus, 'cancelled');
  assert.equal(cancelled.rawStatus, 'CANCELLED');
  assert.equal(cancelled.cancellation?.reason, 'تغيير خطة السفر');
  assert.equal(cancelled.cancellation?.reasonCode, 'CUST_PLAN_CHANGE');
  assert.equal(cancelled.cancellation?.notes, 'تم الإلغاء قبل الموعد بيوم');
  assert.equal(cancelled.cancellation?.source, 'APP');
  assert.equal(cancelled.cancellation?.actor, 'سارة علي');
  assert.equal(cancelled.cancellation?.refundAmount, 450);
  assert.equal(cancelled.cancellation?.refundStatus, 'COMPLETED');

  const rejectedNoReasonRaw = {
    reservationId: '9002',
    bookingNumber: 'RG-9002',
    status: 'DECLINED',
    customerName: 'خالد عمر',
    customerPhone: '0554445566',
    createdAt: '2026-10-01T10:00:00',
    pickupAt: '2026-10-02T10:00:00',
    dropoffAt: '2026-10-05T10:00:00',
  };
  const rejected = normalizeRentalGateAnyReservation(rejectedNoReasonRaw);
  assert.ok(rejected);
  assert.equal(rejected.bookingStatus, 'rejected');
  assert.equal(rejected.rawStatus, 'DECLINED');
  assert.equal(rejected.rejection?.reason, undefined);
});

test('fetchAllReservationsFromRentalGate skips CANCELLED/DECLINED/REJECTED passes and records returned in unfiltered pass', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  globalThis.fetch = (async (input: URL | RequestInfo) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('statuses=CREATED')) {
      return new Response(
        JSON.stringify({
          content: [{ reservationId: '1', bookingNumber: 'RG-CR-1', status: 'CREATED', createdAt: '2026-12-01T10:00:00', pickupAt: '2026-12-02T10:00:00', dropoffAt: '2026-12-03T10:00:00' }],
          totalPages: 1,
          totalElements: 1,
          last: true,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        content: [
          { reservationId: '2', bookingNumber: 'RG-CA-2', status: 'CANCELLED', createdAt: '2025-11-01T10:00:00', updatedAt: '2025-11-01T10:00:00', pickupAt: '2025-11-02T10:00:00', dropoffAt: '2025-11-03T10:00:00' },
          { reservationId: '3', bookingNumber: 'RG-RE-3', status: 'DECLINED', createdAt: '2025-10-01T10:00:00', pickupAt: '2025-10-02T10:00:00', dropoffAt: '2025-10-03T10:00:00' },
          { reservationId: '4', bookingNumber: 'RG-OP-4', status: 'STARTED', createdAt: '2026-12-01T10:00:00', pickupAt: '2026-12-02T10:00:00', dropoffAt: '2026-12-03T10:00:00' },
        ],
        totalPages: 1,
        totalElements: 3,
        last: true,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const res = await fetchAllReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'test-token-value',
    });
    assert.equal(res.ok, true);
    assert.equal(res.reservations.length, 2);
    assert.equal(res.skippedCancelledOrRejected, 2);
    assert.equal(requestedUrls.some((u) => u.includes('CANCELLED') || u.includes('DECLINED') || u.includes('REJECTED')), false);
    const byNum = new Map(res.reservations.map((r) => [r.bookingNumber, r]));
    assert.equal(byNum.get('RG-CA-2'), undefined);
    assert.equal(byNum.get('RG-RE-3'), undefined);
    assert.equal(byNum.get('RG-CR-1')?.bookingStatus, 'created');
    assert.equal(byNum.get('RG-OP-4')?.bookingStatus, 'active');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('upsertBookingFromSource skips cancelled/rejected sync updates without deleting existing DB records and maps مسحوبة to PICKED_UP', () => {
  const savedBookings = [...store.bookings];
  const savedEvents = [...store.bookingEvents];
  const savedNotifs = [...store.notifications];
  try {
    const historicalCancelled = makeBooking({
      id: 'b_hist_cancel',
      bookingNumber: 'RG-HIST-C',
      sourceId: 'HIST-C',
      bookingStatus: 'cancelled',
      rawStatus: 'CANCELLED',
      sourceUpdatedAt: '2026-11-01T10:00:00.000Z',
    });
    store.bookings = [historicalCancelled];
    store.bookingEvents = [];
    store.notifications = [];

    const initial = makeBooking({
      id: 'b_trans_1',
      bookingNumber: 'RG-TRANS-1',
      sourceId: 'TRANS-1',
      bookingStatus: 'confirmed',
      rawStatus: 'CONFIRMED',
      sourceUpdatedAt: '2026-12-01T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(initial), 'added');
    assert.equal(store.bookings.length, 2);

    // Incoming cancelled update MUST be skipped without deleting existing records
    const incomingCancelled = makeBooking({
      id: 'b_trans_incoming',
      bookingNumber: 'RG-TRANS-1',
      sourceId: 'TRANS-1',
      bookingStatus: 'cancelled',
      rawStatus: 'CANCELLED',
      sourceUpdatedAt: '2026-12-02T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(incomingCancelled), 'unchanged');
    assert.equal(store.bookings.some((b) => b.id === 'b_hist_cancel'), true); // Never deleted!

    // Incoming مسحوبة updates in place, maps to PICKED_UP, preserves verbatim officialStatus
    const incomingWithdrawn = makeBooking({
      id: 'b_trans_incoming_2',
      bookingNumber: 'RG-TRANS-1',
      sourceId: 'TRANS-1',
      bookingStatus: 'confirmed',
      rawStatus: 'مسحوبة',
      officialStatus: 'مسحوبة',
      pickupExecutionStatus: 'not_started',
      sourceUpdatedAt: '2026-12-03T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(incomingWithdrawn), 'updated');
    const updated = store.bookings.find((b) => b.id === 'b_trans_1');
    assert.ok(updated);
    assert.equal(updated.rawStatus, 'مسحوبة');
    assert.equal(updated.officialStatus, 'مسحوبة');
    assert.equal(updated.operationalClassification, 'PICKED_UP');
    assert.equal(updated.pickupExecutionStatus, 'completed');
  } finally {
    store.bookings = savedBookings;
    store.bookingEvents = savedEvents;
    store.notifications = savedNotifs;
  }
});
