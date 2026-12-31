import assert from 'node:assert/strict';
import test from 'node:test';
import type { Booking } from '../types';
import { createEmptyFilterQuery, matchesAdvancedFilter, matchesQuickSearch } from './filters';

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 'bk-f1',
    bookingNumber: 'RG-77001',
    sourceId: '77001',
    customerId: 'cust-f1',
    customerName: 'خالد الدوسري',
    customerPhone: '+966551234567',
    customerEmail: 'khalid@example.com',
    bookingStatus: 'completed',
    rawStatus: 'FINISHED_BY_DRIVER',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'completed',
    extensionStatus: 'none',
    // 2026-12-30T22:30:00Z == 2026-12-31T01:30:00+03:00 in Asia/Riyadh
    createdAt: '2026-12-30T22:30:00.000Z',
    pickupAt: '2026-12-30T22:30:00.000Z',
    dropoffAt: '2026-12-31T20:00:00.000Z',
    pickupLocation: 'مطار الملك خالد',
    returnLocation: 'فرع العليا',
    vehicle: {
      make: 'Toyota',
      model: 'Camry',
      companyName: 'بدجت السعودية',
      branch: 'الرياض',
      plateNumber: 'أ ب ج 1234',
    },
    sourceUpdatedAt: '2026-12-31T01:00:00.000Z',
    dataFingerprint: 'fp_filters',
    ...overrides,
  };
}

test('matchesAdvancedFilter evaluates YYYY-MM-DD date ranges in Asia/Riyadh timezone', () => {
  const b = makeBooking();
  const filterDec31 = createEmptyFilterQuery();
  filterDec31.pickupRange = { from: '2026-12-31', to: '2026-12-31' };
  assert.equal(matchesAdvancedFilter(b, filterDec31, 'Asia/Riyadh'), true);

  const filterDec30 = createEmptyFilterQuery();
  filterDec30.pickupRange = { from: '2026-12-30', to: '2026-12-30' };
  assert.equal(matchesAdvancedFilter(b, filterDec30, 'Asia/Riyadh'), false);
  // In UTC the exact same timestamp falls on Dec 30
  assert.equal(matchesAdvancedFilter(b, filterDec30, 'UTC'), true);
});

test('matchesAdvancedFilter bookingStatus matches both rawStatus and normalized bookingStatus', () => {
  const b = makeBooking({ bookingStatus: 'completed', rawStatus: 'FINISHED_BY_DRIVER' });

  const byRaw = createEmptyFilterQuery();
  byRaw.conditions = [{ id: 'c1', field: 'bookingStatus', operator: 'equals', value: 'FINISHED_BY_DRIVER' }];
  assert.equal(matchesAdvancedFilter(b, byRaw), true);

  const byNorm = createEmptyFilterQuery();
  byNorm.conditions = [{ id: 'c2', field: 'bookingStatus', operator: 'equals', value: 'completed' }];
  assert.equal(matchesAdvancedFilter(b, byNorm), true);

  const notEqRaw = createEmptyFilterQuery();
  notEqRaw.conditions = [{ id: 'c3', field: 'bookingStatus', operator: 'not_equals', value: 'FINISHED_BY_DRIVER' }];
  assert.equal(matchesAdvancedFilter(b, notEqRaw), false);
});

test('matchesQuickSearch matches rawStatus, companyName, pickupLocation, returnLocation, and email', () => {
  const b = makeBooking();
  assert.equal(matchesQuickSearch(b, 'finished_by_driver'), true);
  assert.equal(matchesQuickSearch(b, 'بدجت'), true);
  assert.equal(matchesQuickSearch(b, 'الملك خالد'), true);
  assert.equal(matchesQuickSearch(b, 'العليا'), true);
  assert.equal(matchesQuickSearch(b, 'khalid@example.com'), true);
  assert.equal(matchesQuickSearch(b, 'غير_موجود_XYZ'), false);
});
