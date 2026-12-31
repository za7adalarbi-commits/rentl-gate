import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking, SystemNotification } from '../types';
import { emitImmediatePendingNotification, reconcileBookingNotifications } from './notifications';
import {
  isBookingEligibleForPendingNotification,
  isBookingEligibleForPickupNotification,
  isBookingEligibleForReturnNotification,
  isNotificationDateEligible,
} from './bookingRules';

const BASE_BOOKING: Booking = {
  id: 'bk-notif-1',
  bookingNumber: 'RG-77001',
  sourceId: 'src-77001',
  customerId: 'cust-1',
  customerName: 'سارة القحطاني',
  customerPhone: '+966551112233',
  bookingStatus: 'confirmed',
  pickupExecutionStatus: 'not_started',
  dropoffExecutionStatus: 'not_started',
  extensionStatus: 'none',
  createdAt: '2026-12-30T07:00:00.000Z',
  pickupAt: '2026-12-30T14:00:00.000Z',
  dropoffAt: '2026-12-31T14:00:00.000Z',
  sourceUpdatedAt: '2026-12-30T07:05:00.000Z',
  dataFingerprint: 'fp_1',
};

test('reconcileBookingNotifications prevents duplicate notifications on repeat runs', () => {
  const nowIso = '2026-12-30T10:00:00.000Z';
  const first = reconcileBookingNotifications([], BASE_BOOKING, nowIso, 5, 'Asia/Riyadh');
  // Confirmed, not yet picked up, pickup today (14:00Z = 17:00 Riyadh), dropoff tomorrow -> only 2 pickup reminders
  assert.equal(first.length, 2);
  assert.ok(first.every((n) => n.eventType === 'pickup_in_5m' || n.eventType === 'pickup_due'));

  const second = reconcileBookingNotifications(first, BASE_BOOKING, nowIso, 5, 'Asia/Riyadh');
  assert.equal(second.length, 2);
});

test('rescheduling cancels old reminders and creates new unique reminders', () => {
  const nowIso = '2026-12-30T10:00:00.000Z';
  const initial: SystemNotification[] = reconcileBookingNotifications([], BASE_BOOKING, nowIso, 5, 'Asia/Riyadh');

  const rescheduled: Booking = {
    ...BASE_BOOKING,
    pickupAt: '2026-12-30T16:00:00.000Z',
  };
  const afterReschedule = reconcileBookingNotifications(initial, rescheduled, nowIso, 5, 'Asia/Riyadh');

  const cancelled = afterReschedule.filter((n) => Boolean(n.cancelledAt));
  const active = afterReschedule.filter((n) => !n.cancelledAt);
  assert.equal(cancelled.length, 2);
  assert.equal(active.length, 2);
});

test('cancelling a booking cancels all future scheduled notifications', () => {
  const nowIso = '2026-12-30T10:00:00.000Z';
  const initial = reconcileBookingNotifications([], BASE_BOOKING, nowIso, 5, 'Asia/Riyadh');
  const cancelledBooking: Booking = { ...BASE_BOOKING, bookingStatus: 'cancelled', rawStatus: 'CANCELLED' };
  const afterCancel = reconcileBookingNotifications(initial, cancelledBooking, nowIso, 5, 'Asia/Riyadh');

  assert.equal(
    afterCancel.filter((n) => !n.cancelledAt).length,
    0,
  );
});

test('CREATED bookings generate zero notifications and cancel any pre-existing scheduled reminders', () => {
  const nowIso = '2026-12-30T10:00:00.000Z';
  const createdByStatus: Booking = {
    ...BASE_BOOKING,
    id: 'bk-created-1',
    bookingStatus: 'created',
    rawStatus: 'CREATED',
  };
  assert.equal(reconcileBookingNotifications([], createdByStatus, nowIso, 5, 'Asia/Riyadh').length, 0);

  const createdByRaw: Booking = {
    ...BASE_BOOKING,
    id: 'bk-created-2',
    bookingStatus: 'pending',
    rawStatus: 'CREATED',
  };
  assert.equal(reconcileBookingNotifications([], createdByRaw, nowIso, 5, 'Asia/Riyadh').length, 0);

  const existing = reconcileBookingNotifications([], BASE_BOOKING, nowIso, 5, 'Asia/Riyadh');
  assert.equal(existing.length, 2);
  const downgradedToCreated = reconcileBookingNotifications(
    existing,
    { ...BASE_BOOKING, bookingStatus: 'created', rawStatus: 'CREATED' },
    nowIso,
    5,
    'Asia/Riyadh',
  );
  assert.equal(downgradedToCreated.filter((n) => !n.cancelledAt).length, 0);
});

test('مسحوبة generates NO pickup notifications and fires return notifications TODAY ONLY (respecting verified extensions)', () => {
  const nowIso = '2026-12-30T10:00:00.000Z'; // 2026-12-30 13:00 Riyadh
  const withdrawnFutureReturn: Booking = {
    ...BASE_BOOKING,
    id: 'bk-withdrawn-1',
    bookingStatus: 'active',
    rawStatus: 'مسحوبة',
    officialStatus: 'مسحوبة',
    operationalClassification: 'PICKED_UP',
    pickupExecutionStatus: 'completed',
    pickupAt: '2026-12-30T14:00:00.000Z',
    dropoffAt: '2026-12-31T14:00:00.000Z', // Tomorrow -> NO return notification
  };
  assert.equal(reconcileBookingNotifications([], withdrawnFutureReturn, nowIso, 5, 'Asia/Riyadh').length, 0);

  const withdrawnReturnToday: Booking = {
    ...withdrawnFutureReturn,
    id: 'bk-withdrawn-2',
    dropoffAt: '2026-12-30T16:00:00.000Z', // Today -> 2 return notifications
  };
  const returnNotifs = reconcileBookingNotifications([], withdrawnReturnToday, nowIso, 5, 'Asia/Riyadh');
  assert.equal(returnNotifs.length, 2);
  assert.ok(returnNotifs.every((n) => n.eventType === 'dropoff_in_5m' || n.eventType === 'dropoff_due'));

  // Verified active extension moves expected return to tomorrow -> cancels old today reminders, 0 active today
  const initialTodayNotifs = reconcileBookingNotifications([], { ...withdrawnReturnToday, id: 'bk-withdrawn-3' }, nowIso, 5, 'Asia/Riyadh');
  const withdrawnExtendedTomorrow: Booking = {
    ...withdrawnReturnToday,
    id: 'bk-withdrawn-3',
    extensionStatus: 'source_extended',
    extensions: [
      {
        id: 'ext-ok',
        source: 'rental_gate',
        status: 'confirmed',
        extendedAt: '2026-12-30T09:00:00.000Z',
        previousDropoffAt: '2026-12-30T16:00:00.000Z',
        newDropoffAt: '2026-12-31T16:00:00.000Z',
        confirmedOfficialDate: '2026-12-31T16:00:00.000Z',
        durationHours: 24,
        recordedAt: '2026-12-30T09:00:00.000Z',
      },
    ],
  };
  const afterExtTomorrow = reconcileBookingNotifications(initialTodayNotifs, withdrawnExtendedTomorrow, nowIso, 5, 'Asia/Riyadh');
  assert.equal(afterExtTomorrow.filter((n) => Boolean(n.cancelledAt)).length, 2);
  assert.equal(afterExtTomorrow.filter((n) => !n.cancelledAt).length, 0);

  // Verified active extension moving return date TO TODAY -> eligible for today's return notifications
  const withdrawnExtendedToToday: Booking = {
    ...withdrawnFutureReturn,
    id: 'bk-withdrawn-ext-today',
    dropoffAt: '2026-12-29T16:00:00.000Z',
    extensionStatus: 'source_extended',
    extensions: [
      {
        id: 'ext-to-today',
        source: 'rental_gate',
        status: 'confirmed',
        extendedAt: '2026-12-30T09:00:00.000Z',
        previousDropoffAt: '2026-12-29T16:00:00.000Z',
        newDropoffAt: '2026-12-30T18:00:00.000Z',
        confirmedOfficialDate: '2026-12-30T18:00:00.000Z',
        durationHours: 26,
        recordedAt: '2026-12-30T09:00:00.000Z',
      },
    ],
  };
  const extToTodayNotifs = reconcileBookingNotifications([], withdrawnExtendedToToday, nowIso, 5, 'Asia/Riyadh');
  assert.equal(extToTodayNotifs.length, 2);
  assert.ok(extToTodayNotifs.some((n) => n.eventType === 'dropoff_due' && n.scheduledFor === '2026-12-30T18:00:00.000Z'));

  // Pending extension MUST be ignored -> return notification still uses original today date
  const withdrawnPendingExt: Booking = {
    ...withdrawnReturnToday,
    id: 'bk-withdrawn-4',
    extensions: [
      {
        id: 'ext-pend',
        source: 'rental_gate',
        status: 'pending',
        extendedAt: '2026-12-30T09:00:00.000Z',
        previousDropoffAt: '2026-12-30T16:00:00.000Z',
        newDropoffAt: '2026-12-31T16:00:00.000Z',
        durationHours: 24,
        recordedAt: '2026-12-30T09:00:00.000Z',
      },
    ],
  };
  const pendingExtNotifs = reconcileBookingNotifications([], withdrawnPendingExt, nowIso, 5, 'Asia/Riyadh');
  assert.equal(pendingExtNotifs.length, 2);
  assert.ok(pendingExtNotifs.some((n) => n.eventType === 'dropoff_due' && n.scheduledFor === '2026-12-30T16:00:00.000Z'));
});

test('previous-day exclusion and month/year/timezone boundaries work strictly across pickup, return, and pending', () => {
  // 2026-12-31 23:30 Riyadh = 2026-12-31T20:30:00.000Z
  const yearBoundaryNow = '2026-12-31T20:30:00.000Z';
  const yesterdayPickup: Booking = {
    ...BASE_BOOKING,
    id: 'bk-prev-day-pickup',
    pickupAt: '2026-12-30T12:00:00.000Z',
    dropoffAt: '2027-01-03T12:00:00.000Z',
  };
  assert.equal(reconcileBookingNotifications([], yesterdayPickup, yearBoundaryNow, 5, 'Asia/Riyadh').length, 0);

  // 2026-12-31T21:30:00.000Z = 2027-01-01 00:30 Riyadh (NEXT year/calendar day!) -> NO pickup notification (TODAY ONLY)
  const nextYearPickup: Booking = {
    ...BASE_BOOKING,
    id: 'bk-next-year',
    pickupAt: '2026-12-31T21:30:00.000Z',
    dropoffAt: '2027-01-04T12:00:00.000Z',
  };
  assert.equal(reconcileBookingNotifications([], nextYearPickup, yearBoundaryNow, 5, 'Asia/Riyadh').length, 0);

  // Pending scheduled for 2027-01-01 00:30 Riyadh (NEXT year/future) -> MUST notify
  const nextYearPending: Booking = {
    ...nextYearPickup,
    id: 'bk-next-year-pending',
    bookingStatus: 'pending',
    rawStatus: 'PENDING',
  };
  assert.equal(reconcileBookingNotifications([], nextYearPending, yearBoundaryNow, 5, 'Asia/Riyadh').length, 1);

  // Timezone boundary: 2026-12-30T21:30Z is 2026-12-31 00:30 Riyadh (TODAY in Riyadh) vs 2026-12-30 (YESTERDAY in UTC)
  const tzEdgeBooking: Booking = {
    ...BASE_BOOKING,
    id: 'bk-tz-edge',
    pickupAt: '2026-12-30T21:30:00.000Z',
  };
  assert.equal(isNotificationDateEligible(tzEdgeBooking.pickupAt, new Date(yearBoundaryNow), 'Asia/Riyadh'), true);
  assert.equal(isNotificationDateEligible(tzEdgeBooking.pickupAt, new Date(yearBoundaryNow), 'UTC'), false);

  // Month/year boundary & invalid inputs
  assert.equal(isNotificationDateEligible('2025-12-31T22:00:00.000Z', new Date(yearBoundaryNow), 'Asia/Riyadh'), false);
  assert.equal(isNotificationDateEligible('2026-11-30T10:00:00.000Z', new Date(yearBoundaryNow), 'Asia/Riyadh'), false);
  assert.equal(isNotificationDateEligible('2027-01-01T10:00:00.000Z', new Date(yearBoundaryNow), 'Asia/Riyadh'), true);
  assert.equal(isNotificationDateEligible(undefined, new Date(yearBoundaryNow), 'Asia/Riyadh'), false);
  assert.equal(isNotificationDateEligible('', new Date(yearBoundaryNow), 'Asia/Riyadh'), false);
  assert.equal(isNotificationDateEligible('not-a-date', new Date(yearBoundaryNow), 'Asia/Riyadh'), false);
  assert.equal(isNotificationDateEligible('2026-12-31T22:00:00.000Z', new Date('invalid'), 'Asia/Riyadh'), false);
  assert.equal(isNotificationDateEligible('2026-12-31T22:00:00.000Z', new Date(yearBoundaryNow), 'Invalid/Timezone'), false);

  const rejectedBooking: Booking = {
    ...BASE_BOOKING,
    id: 'bk-rejected',
    bookingStatus: 'rejected',
    rawStatus: 'DECLINED',
    pickupAt: '2026-12-31T20:45:00.000Z',
  };
  assert.equal(reconcileBookingNotifications([], rejectedBooking, yearBoundaryNow, 5, 'Asia/Riyadh').length, 0);
});

test('final smart notification matrix: pickup/return TODAY ONLY, pending TODAY+FUTURE, immediate pending preserved across refreshes', () => {
  const tz = 'Asia/Riyadh';
  const now = new Date('2026-12-30T10:00:00.000Z'); // 2026-12-30 13:00 Riyadh
  const nowIso = now.toISOString();
  const yesterday = '2026-12-29T12:00:00.000Z';
  const today = '2026-12-30T15:00:00.000Z';
  const tomorrow = '2026-12-31T15:00:00.000Z';
  const nextWeek = '2027-01-06T15:00:00.000Z';

  // 1-2. Pickup: Today -> Notify | Tomorrow/Yesterday -> No notification
  const pickupToday: Booking = { ...BASE_BOOKING, id: 'm-p-today', bookingStatus: 'confirmed', pickupAt: today, dropoffAt: nextWeek };
  const pickupTomorrow: Booking = { ...BASE_BOOKING, id: 'm-p-tom', bookingStatus: 'confirmed', pickupAt: tomorrow, dropoffAt: nextWeek };
  const pickupYesterday: Booking = { ...BASE_BOOKING, id: 'm-p-yest', bookingStatus: 'confirmed', pickupAt: yesterday, dropoffAt: nextWeek };
  assert.equal(isBookingEligibleForPickupNotification(pickupToday, now, tz), true);
  assert.equal(isBookingEligibleForPickupNotification(pickupTomorrow, now, tz), false);
  assert.equal(isBookingEligibleForPickupNotification(pickupYesterday, now, tz), false);
  assert.equal(reconcileBookingNotifications([], pickupToday, nowIso, 5, tz).length, 2);
  assert.equal(reconcileBookingNotifications([], pickupTomorrow, nowIso, 5, tz).length, 0);
  assert.equal(reconcileBookingNotifications([], pickupYesterday, nowIso, 5, tz).length, 0);

  // 3-4. Return: Today -> Notify | Yesterday/Tomorrow -> No notification
  const returnBase: Booking = { ...BASE_BOOKING, bookingStatus: 'active', rawStatus: 'مسحوبة', officialStatus: 'مسحوبة', pickupExecutionStatus: 'completed', pickupAt: yesterday };
  const returnToday: Booking = { ...returnBase, id: 'm-r-today', dropoffAt: today };
  const returnTomorrow: Booking = { ...returnBase, id: 'm-r-tom', dropoffAt: tomorrow };
  const returnYesterday: Booking = { ...returnBase, id: 'm-r-yest', dropoffAt: yesterday };
  assert.equal(isBookingEligibleForReturnNotification(returnToday, now, tz), true);
  assert.equal(isBookingEligibleForReturnNotification(returnTomorrow, now, tz), false);
  assert.equal(isBookingEligibleForReturnNotification(returnYesterday, now, tz), false);
  assert.equal(reconcileBookingNotifications([], returnToday, nowIso, 5, tz).length, 2);
  assert.equal(reconcileBookingNotifications([], returnTomorrow, nowIso, 5, tz).length, 0);
  assert.equal(reconcileBookingNotifications([], returnYesterday, nowIso, 5, tz).length, 0);

  // 5-8. Pending scheduled: Today/Tomorrow/Next week -> Notify | Yesterday -> No scheduled notification
  const pendingBase: Booking = { ...BASE_BOOKING, bookingStatus: 'pending', rawStatus: 'PENDING' };
  const pendingToday: Booking = { ...pendingBase, id: 'm-pend-today', pickupAt: today, dropoffAt: nextWeek };
  const pendingTomorrow: Booking = { ...pendingBase, id: 'm-pend-tom', pickupAt: tomorrow, dropoffAt: nextWeek };
  const pendingNextWeek: Booking = { ...pendingBase, id: 'm-pend-nw', pickupAt: nextWeek, dropoffAt: '2027-01-12T15:00:00.000Z' };
  const pendingYesterday: Booking = { ...pendingBase, id: 'm-pend-yest', pickupAt: yesterday, dropoffAt: nextWeek };
  assert.equal(isBookingEligibleForPendingNotification(pendingToday, now, tz), true);
  assert.equal(isBookingEligibleForPendingNotification(pendingTomorrow, now, tz), true);
  assert.equal(isBookingEligibleForPendingNotification(pendingNextWeek, now, tz), true);
  assert.equal(isBookingEligibleForPendingNotification(pendingYesterday, now, tz), false);
  assert.equal(reconcileBookingNotifications([], pendingToday, nowIso, 5, tz).length, 1);
  assert.equal(reconcileBookingNotifications([], pendingTomorrow, nowIso, 5, tz).length, 1);
  assert.equal(reconcileBookingNotifications([], pendingNextWeek, nowIso, 5, tz).length, 1);
  assert.equal(reconcileBookingNotifications([], pendingYesterday, nowIso, 5, tz).length, 0);

  // Immediate pending notification for past date is preserved (never cancelled) and future date is never duplicated
  const immPast = emitImmediatePendingNotification([], pendingYesterday, { reason: 'new', nowIso, timeZone: tz });
  assert.equal(immPast.created, true);
  const afterReconcilePast = reconcileBookingNotifications(immPast.list, pendingYesterday, nowIso, 5, tz);
  assert.equal(afterReconcilePast.length, 1);
  assert.equal(afterReconcilePast[0].cancelledAt, undefined);

  const immFuture = emitImmediatePendingNotification([], pendingNextWeek, { reason: 'new', nowIso, timeZone: tz });
  assert.equal(immFuture.created, true);
  const afterReconcileFuture = reconcileBookingNotifications(immFuture.list, pendingNextWeek, nowIso, 5, tz);
  assert.equal(afterReconcileFuture.length, 1); // No duplicate scheduled pending notification!

  // Picked up ("مسحوبة") any date -> NO pickup notification
  for (const d of [yesterday, today, tomorrow, nextWeek]) {
    const pickedUp: Booking = { ...BASE_BOOKING, id: `m-pu-${d}`, bookingStatus: 'active', rawStatus: 'مسحوبة', officialStatus: 'مسحوبة', pickupAt: d, dropoffAt: nextWeek };
    assert.equal(isBookingEligibleForPickupNotification(pickedUp, now, tz), false);
  }

  // Completed (FINISHED / FINISHED_BY_DRIVER) any date -> NO return notification
  for (const d of [yesterday, today, tomorrow, nextWeek]) {
    for (const rawStatus of ['FINISHED', 'FINISHED_BY_DRIVER']) {
      const completed: Booking = { ...BASE_BOOKING, id: `m-cmp-${rawStatus}-${d}`, bookingStatus: 'completed', rawStatus, pickupExecutionStatus: 'completed', dropoffExecutionStatus: 'completed', pickupAt: yesterday, dropoffAt: d };
      assert.equal(isBookingEligibleForReturnNotification(completed, now, tz), false);
      assert.equal(reconcileBookingNotifications([], completed, nowIso, 5, tz).length, 0);
    }
  }
});

test('Confirmed reservations (مؤكد): only TODAY triggers pickup notifications; past and future do not; مسحوبة cancels them', () => {
  const tz = 'Asia/Riyadh';
  const nowIso = '2026-12-30T09:00:00.000Z';
  const now = new Date(nowIso);

  const pastConfirmed: Booking = {
    ...BASE_BOOKING,
    id: 'cf-n-past',
    bookingNumber: 'RG-CF-NP',
    bookingStatus: 'confirmed',
    rawStatus: 'مؤكد',
    officialStatus: 'مؤكد',
    pickupAt: '2026-12-29T14:00:00.000Z',
    dropoffAt: '2027-01-02T14:00:00.000Z',
  };
  const todayConfirmed: Booking = {
    ...BASE_BOOKING,
    id: 'cf-n-today',
    bookingNumber: 'RG-CF-NT',
    bookingStatus: 'confirmed',
    rawStatus: 'مؤكد',
    officialStatus: 'مؤكد',
    pickupAt: '2026-12-30T14:00:00.000Z',
    dropoffAt: '2027-01-03T14:00:00.000Z',
  };
  const futureConfirmed: Booking = {
    ...BASE_BOOKING,
    id: 'cf-n-future',
    bookingNumber: 'RG-CF-NF',
    bookingStatus: 'confirmed',
    rawStatus: 'مؤكد',
    officialStatus: 'مؤكد',
    pickupAt: '2026-12-31T14:00:00.000Z',
    dropoffAt: '2027-01-04T14:00:00.000Z',
  };

  assert.equal(isBookingEligibleForPickupNotification(pastConfirmed, now, tz), false);
  assert.equal(isBookingEligibleForPickupNotification(todayConfirmed, now, tz), true);
  assert.equal(isBookingEligibleForPickupNotification(futureConfirmed, now, tz), false);

  assert.equal(reconcileBookingNotifications([], pastConfirmed, nowIso, 5, tz).length, 0);
  const todayNotifs = reconcileBookingNotifications([], todayConfirmed, nowIso, 5, tz);
  assert.equal(todayNotifs.length, 2);
  assert.deepEqual(
    todayNotifs.map((n) => n.eventType).sort(),
    ['pickup_due', 'pickup_in_5m'],
  );
  assert.equal(reconcileBookingNotifications([], futureConfirmed, nowIso, 5, tz).length, 0);

  // Transition todayConfirmed -> مسحوبة must cancel active pickup reminders
  const withdrawn: Booking = {
    ...todayConfirmed,
    rawStatus: 'مسحوبة',
    officialStatus: 'مسحوبة',
  };
  const afterWithdraw = reconcileBookingNotifications(todayNotifs, withdrawn, nowIso, 5, tz);
  assert.equal(
    afterWithdraw.filter((n) => !n.cancelledAt && (n.eventType === 'pickup_due' || n.eventType === 'pickup_in_5m')).length,
    0,
  );
});


