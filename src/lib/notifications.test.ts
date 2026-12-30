import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking, SystemNotification } from '../types';
import { reconcileBookingNotifications } from './notifications';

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
  const first = reconcileBookingNotifications([], BASE_BOOKING, nowIso, 5);
  assert.equal(first.length, 4);

  const second = reconcileBookingNotifications(first, BASE_BOOKING, nowIso, 5);
  assert.equal(second.length, 4);
});

test('rescheduling cancels old reminders and creates new unique reminders', () => {
  const nowIso = '2026-12-30T10:00:00.000Z';
  const initial: SystemNotification[] = reconcileBookingNotifications([], BASE_BOOKING, nowIso, 5);

  const rescheduled: Booking = {
    ...BASE_BOOKING,
    pickupAt: '2026-12-30T16:00:00.000Z',
  };
  const afterReschedule = reconcileBookingNotifications(initial, rescheduled, nowIso, 5);

  const cancelled = afterReschedule.filter((n) => Boolean(n.cancelledAt));
  const active = afterReschedule.filter((n) => !n.cancelledAt);
  assert.equal(cancelled.length, 2); // Old pickup_in_5m & pickup_due cancelled
  assert.equal(active.length, 4); // New pickup reminders + unchanged dropoff reminders
});

test('cancelling a booking cancels all future scheduled notifications', () => {
  const nowIso = '2026-12-30T10:00:00.000Z';
  const initial = reconcileBookingNotifications([], BASE_BOOKING, nowIso, 5);
  const cancelledBooking: Booking = { ...BASE_BOOKING, bookingStatus: 'cancelled' };
  const afterCancel = reconcileBookingNotifications(initial, cancelledBooking, nowIso, 5);

  assert.equal(
    afterCancel.filter((n) => !n.cancelledAt).length,
    0,
  );
});
