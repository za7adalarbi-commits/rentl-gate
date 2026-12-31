import assert from 'node:assert/strict';
import test from 'node:test';
import type { Booking } from '../types';
import {
  computeCacheHitRate,
  mergeDeltaIntoBookings,
  queryCachedBookings,
  validateAndRepairCachedBookings,
} from './browserCache';
import { verifyOrderingIntegrity } from './reservationOrder';

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: overrides.id ?? 'rg_1',
    bookingNumber: overrides.bookingNumber ?? '2001',
    sourceId: overrides.sourceId ?? '2001',
    customerId: 'cust_1',
    customerName: 'فهد الشمري',
    customerPhone: '+966501112233',
    bookingStatus: 'pending',
    rawStatus: 'IN_PROGRESS',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt: '2026-12-30T10:00:00.000Z',
    pickupAt: '2026-12-31T10:00:00.000Z',
    dropoffAt: '2027-01-02T10:00:00.000Z',
    sourceUpdatedAt: '2026-12-30T10:00:00.000Z',
    dataFingerprint: 'fp_1',
    ...overrides,
  };
}

test('validateAndRepairCachedBookings drops corrupted entries, deduplicates keeping newest, and restores official order', () => {
  const raw: unknown[] = [
    null,
    { id: 'bad' }, // missing bookingNumber & createdAt
    makeBooking({ id: 'b_old', bookingNumber: '3001', sourceId: '3001', createdAt: '2026-12-28T10:00:00.000Z' }),
    makeBooking({
      id: 'b_dup_old',
      bookingNumber: '3002',
      sourceId: '3002',
      rawStatus: 'CREATED',
      bookingStatus: 'created',
      sourceUpdatedAt: '2026-12-29T08:00:00.000Z',
      createdAt: '2026-12-29T08:00:00.000Z',
    }),
    makeBooking({
      id: 'b_dup_new',
      bookingNumber: '3002',
      sourceId: '3002',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      sourceUpdatedAt: '2026-12-30T11:00:00.000Z',
      createdAt: '2026-12-29T08:00:00.000Z',
    }),
  ];

  const repaired = validateAndRepairCachedBookings(raw);
  assert.equal(repaired.corruptedRemoved, 2);
  assert.equal(repaired.duplicatesRemoved, 1);
  assert.equal(repaired.validRecords.length, 2);
  assert.equal(repaired.validRecords[0].bookingNumber, '3002');
  assert.equal(repaired.validRecords[0].rawStatus, 'STARTED');
  assert.equal(verifyOrderingIntegrity(repaired.validRecords).isValid, true);
});

test('mergeDeltaIntoBookings inserts new, updates changed status, removes deleted IDs, and keeps official order', () => {
  const cached = [
    makeBooking({ id: '1', bookingNumber: '101', sourceId: '101', createdAt: '2026-12-29T10:00:00.000Z', dataFingerprint: 'fp_101' }),
    makeBooking({ id: '2', bookingNumber: '102', sourceId: '102', createdAt: '2026-12-28T10:00:00.000Z', dataFingerprint: 'fp_102' }),
    makeBooking({ id: '3', bookingNumber: '103', sourceId: '103', createdAt: '2026-12-27T10:00:00.000Z', dataFingerprint: 'fp_103' }),
  ];

  const changed = [
    // New booking positioned at top
    makeBooking({ id: '4', bookingNumber: '104', sourceId: '104', createdAt: '2026-12-30T12:00:00.000Z', dataFingerprint: 'fp_104' }),
    // Updated status on existing booking 102
    makeBooking({
      id: '2',
      bookingNumber: '102',
      sourceId: '102',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      createdAt: '2026-12-28T10:00:00.000Z',
      sourceUpdatedAt: '2026-12-30T12:30:00.000Z',
      dataFingerprint: 'fp_102_v2',
    }),
  ];

  const res = mergeDeltaIntoBookings(cached, changed, ['3']);
  assert.equal(res.added, 1);
  assert.equal(res.updated, 1);
  assert.equal(res.removed, 1);
  assert.deepEqual(
    res.merged.map((b) => b.bookingNumber),
    ['104', '101', '102'],
  );
  assert.equal(res.merged[2].rawStatus, 'STARTED');
  assert.equal(verifyOrderingIntegrity(res.merged).isValid, true);
});

test('queryCachedBookings preserves official relative order across filtering, searching, and pagination', () => {
  const list = [
    makeBooking({ id: 'a', bookingNumber: '501', sourceId: '501', customerName: 'سارة', bookingStatus: 'active', rawStatus: 'STARTED', createdAt: '2026-12-30T15:00:00.000Z' }),
    makeBooking({ id: 'b', bookingNumber: '502', sourceId: '502', customerName: 'فهد', bookingStatus: 'created', rawStatus: 'CREATED', createdAt: '2026-12-30T14:00:00.000Z' }),
    makeBooking({ id: 'c', bookingNumber: '503', sourceId: '503', customerName: 'سارة', bookingStatus: 'completed', rawStatus: 'FINISHED', createdAt: '2026-12-30T13:00:00.000Z' }),
  ];

  const res = queryCachedBookings(list, {
    section: 'all',
    search: 'سارة',
    sortBy: 'official',
    sortDir: 'desc',
    page: 1,
    pageSize: '25',
  });
  assert.equal(res.total, 2);
  assert.deepEqual(res.items.map((b) => b.bookingNumber), ['501', '503']);
  assert.equal(res.sectionCounts.all, 3);
  assert.equal(res.sectionCounts.created, 1);
  assert.equal(computeCacheHitRate(9, 1), 90);
});
