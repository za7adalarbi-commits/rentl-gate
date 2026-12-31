import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking, BookingExtensionRecord, SystemNotification } from '../types';
import {
  classifyReservationCategory,
  computeDashboardMetrics,
  getBookingExtensionEligibility,
  isDriverDeliveredStatus,
  isDropoffOverdue,
  isExcludedFromOverdue,
  isPickupOverdue,
  mergeExtensionRecords,
} from './bookingRules';
import { upsertSingleBookingInCache, readBookingsCache, clearBookingsCache } from './browserCache';
import { emitUniqueNotification, reconcileBookingNotifications } from './notifications';

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: overrides.id ?? 'bk_test_1',
    bookingNumber: overrides.bookingNumber ?? 'RG-10001',
    sourceId: overrides.sourceId ?? '10001',
    customerId: overrides.customerId ?? 'cust_1',
    customerName: overrides.customerName ?? 'أحمد سالم',
    customerPhone: overrides.customerPhone ?? '+966501234567',
    bookingStatus: overrides.bookingStatus ?? 'confirmed',
    rawStatus: overrides.rawStatus ?? 'CONFIRMED',
    pickupExecutionStatus: overrides.pickupExecutionStatus ?? 'not_started',
    dropoffExecutionStatus: overrides.dropoffExecutionStatus ?? 'not_started',
    extensionStatus: overrides.extensionStatus ?? 'none',
    createdAt: overrides.createdAt ?? '2026-12-01T10:00:00.000Z',
    pickupAt: overrides.pickupAt ?? '2026-12-20T10:00:00.000Z',
    dropoffAt: overrides.dropoffAt ?? '2026-12-25T10:00:00.000Z',
    sourceUpdatedAt: overrides.sourceUpdatedAt ?? '2026-12-20T10:00:00.000Z',
    dataFingerprint: overrides.dataFingerprint ?? 'fp_1',
    ...overrides,
  };
}

const NOW = new Date('2026-12-31T12:00:00.000Z');

test('isDriverDeliveredStatus matches verified FINISHED_BY_DRIVER only', () => {
  assert.equal(isDriverDeliveredStatus('FINISHED_BY_DRIVER'), true);
  assert.equal(isDriverDeliveredStatus('finished_by_driver'), true);
  assert.equal(isDriverDeliveredStatus('FINISHED BY DRIVER'), true);
  assert.equal(isDriverDeliveredStatus('FINISHED'), false);
  assert.equal(isDriverDeliveredStatus('COMPLETED'), false);
  assert.equal(isDriverDeliveredStatus('CREATED'), false);
  assert.equal(isDriverDeliveredStatus('DELIVERED_UNKNOWN'), false);
  assert.equal(isDriverDeliveredStatus(undefined), false);
});

test('FINISHED_BY_DRIVER is auto-classified as completed and excluded from overdue and active KPIs while preserving rawStatus', () => {
  const driverDelivered = makeBooking({
    id: 'bk_drv_1',
    bookingStatus: 'active', // even if stale local status was active
    rawStatus: 'FINISHED_BY_DRIVER',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-10T10:00:00.000Z',
    dropoffAt: '2026-12-15T10:00:00.000Z', // far in the past
  });

  assert.equal(driverDelivered.rawStatus, 'FINISHED_BY_DRIVER');
  assert.equal(classifyReservationCategory(driverDelivered, NOW), 'completed');
  assert.equal(isExcludedFromOverdue(driverDelivered), true);
  assert.equal(isPickupOverdue(driverDelivered, NOW), false);
  assert.equal(isDropoffOverdue(driverDelivered, NOW), false);

  const metrics = computeDashboardMetrics([driverDelivered], 0, NOW);
  assert.equal(metrics.completed, 1);
  assert.equal(metrics.active, 0);
  assert.equal(metrics.overdue, 0);
  assert.equal(metrics.overduePickup, 0);
  assert.equal(metrics.overdueDropoff, 0);
  assert.equal(metrics.attention, 0);
});

test('reconcileBookingNotifications cancels existing reminders for FINISHED_BY_DRIVER bookings', () => {
  const driverDelivered = makeBooking({
    id: 'bk_drv_notif',
    bookingStatus: 'completed',
    rawStatus: 'FINISHED_BY_DRIVER',
    pickupAt: '2026-12-31T15:00:00.000Z',
    dropoffAt: '2027-01-02T15:00:00.000Z',
  });
  const existing: SystemNotification[] = [
    {
      id: 'n1',
      uniqueKey: 'bk_drv_notif::dropoff_due::2027-01-02T15:00:00.000Z',
      eventType: 'dropoff_due',
      severity: 'critical',
      title: 'موعد التسليم',
      message: 'test',
      bookingId: 'bk_drv_notif',
      createdAt: NOW.toISOString(),
      deliveries: [],
    },
  ];
  const result = reconcileBookingNotifications(existing, driverDelivered, NOW.toISOString());
  assert.equal(result.length, 1);
  assert.ok(result[0].cancelledAt, 'stale scheduled reminder must be cancelled');
});

test('getBookingExtensionEligibility allows only eligible overdue bookings', () => {
  const overduePickup = makeBooking({
    bookingStatus: 'confirmed',
    rawStatus: 'CONFIRMED',
    pickupExecutionStatus: 'not_started',
    pickupAt: '2026-12-30T10:00:00.000Z',
    dropoffAt: '2027-01-02T10:00:00.000Z',
  });
  const pElig = getBookingExtensionEligibility(overduePickup, NOW);
  assert.equal(pElig.eligible, true);
  assert.equal(pElig.overdueType, 'pickup');
  assert.equal(pElig.targetField, 'pickupAt');

  const overdueReturn = makeBooking({
    bookingStatus: 'active',
    rawStatus: 'STARTED',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'not_started',
    pickupAt: '2026-12-20T10:00:00.000Z',
    dropoffAt: '2026-12-29T10:00:00.000Z',
  });
  const dElig = getBookingExtensionEligibility(overdueReturn, NOW);
  assert.equal(dElig.eligible, true);
  assert.equal(dElig.overdueType, 'dropoff');
  assert.equal(dElig.targetField, 'dropoffAt');

  // Strictly blocked statuses
  for (const blocked of [
    makeBooking({ bookingStatus: 'completed', rawStatus: 'FINISHED' }),
    makeBooking({ bookingStatus: 'completed', rawStatus: 'FINISHED_BY_DRIVER' }),
    makeBooking({ bookingStatus: 'active', rawStatus: 'FINISHED_BY_DRIVER' }),
    makeBooking({ bookingStatus: 'cancelled', rawStatus: 'CANCELLED' }),
    makeBooking({ bookingStatus: 'rejected', rawStatus: 'DECLINED' }),
    makeBooking({
      bookingStatus: 'created',
      rawStatus: 'CREATED',
      pickupAt: '2026-12-01T10:00:00.000Z',
      dropoffAt: '2026-12-05T10:00:00.000Z',
    }),
    makeBooking({
      bookingStatus: 'confirmed',
      rawStatus: 'CONFIRMED',
      pickupAt: '2027-01-05T10:00:00.000Z',
      dropoffAt: '2027-01-10T10:00:00.000Z',
    }),
  ]) {
    assert.equal(
      getBookingExtensionEligibility(blocked, NOW).eligible,
      false,
      `expected ${blocked.rawStatus}/${blocked.bookingStatus} to be ineligible`,
    );
  }
});

test('emitUniqueNotification prevents duplicate notifications on repeated identical events', () => {
  const first = emitUniqueNotification([], {
    uniqueKey: 'bk1::extension_requested::ext1',
    eventType: 'extension_requested',
    severity: 'warning',
    title: 'طلب تمديد',
    message: 'السبب واضح',
    bookingId: 'bk1',
  });
  assert.equal(first.created, true);
  assert.equal(first.list.length, 1);

  const second = emitUniqueNotification(first.list, {
    uniqueKey: 'bk1::extension_requested::ext1',
    eventType: 'extension_requested',
    severity: 'warning',
    title: 'طلب تمديد',
    message: 'السبب واضح',
    bookingId: 'bk1',
  });
  assert.equal(second.created, false);
  assert.equal(second.list.length, 1);
});

test('mergeExtensionRecords preserves full chronological history without overwriting previous extensions', () => {
  const ext1: BookingExtensionRecord = {
    id: 'ext_1',
    extendedAt: '2026-12-28T10:00:00.000Z',
    previousDropoffAt: '2026-12-27T10:00:00.000Z',
    newDropoffAt: '2026-12-27T10:00:00.000Z',
    requestedNewDropoffAt: '2026-12-29T10:00:00.000Z',
    durationHours: 48,
    note: 'طلب العميل الأول',
    status: 'rejected',
    source: 'operator_local',
    recordedAt: '2026-12-28T10:00:00.000Z',
  };
  const ext2: BookingExtensionRecord = {
    id: 'ext_2',
    extendedAt: '2026-12-30T10:00:00.000Z',
    previousDropoffAt: '2026-12-27T10:00:00.000Z',
    newDropoffAt: '2026-12-27T10:00:00.000Z',
    requestedNewDropoffAt: '2027-01-02T10:00:00.000Z',
    durationHours: 144,
    note: 'طلب العميل الثاني',
    status: 'pending',
    source: 'operator_local',
    recordedAt: '2026-12-30T10:00:00.000Z',
  };
  const merged = mergeExtensionRecords([ext1], [ext2, ext1]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'ext_1');
  assert.equal(merged[1].id, 'ext_2');
});

test('upsertSingleBookingInCache updates cached record in place without duplicates', async () => {
  await clearBookingsCache();
  const base = makeBooking({ id: 'bk_cache_1', bookingNumber: 'RG-777', notes: 'initial' });
  await upsertSingleBookingInCache(base);
  const updated = { ...base, notes: 'after_extension' };
  await upsertSingleBookingInCache(updated);
  const read = await readBookingsCache();
  assert.equal(read.bookings.length, 1);
  assert.equal(read.bookings[0].notes, 'after_extension');
  await clearBookingsCache();
});
