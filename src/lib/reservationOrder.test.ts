import assert from 'node:assert/strict';
import test from 'node:test';
import type { Booking } from '../types';
import {
  compareBookings,
  compareOfficialReservationOrder,
  computeBookingsRevision,
  sortBookings,
  stripRawPayloadForCache,
  verifyOrderingIntegrity,
} from './reservationOrder';

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: overrides.id ?? 'rg_1',
    bookingNumber: overrides.bookingNumber ?? '100',
    sourceId: overrides.sourceId ?? '100',
    customerId: 'cust_1',
    customerName: 'عميل اختبار',
    customerPhone: '+966501234567',
    bookingStatus: 'pending',
    rawStatus: 'IN_PROGRESS',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt: '2026-12-30T10:00:00.000Z',
    pickupAt: '2026-12-31T10:00:00.000Z',
    dropoffAt: '2027-01-02T10:00:00.000Z',
    sourceUpdatedAt: '2026-12-30T10:05:00.000Z',
    dataFingerprint: 'fp_1',
    ...overrides,
  };
}

test('compareOfficialReservationOrder orders by createdAt DESC and never confuses ID order with creation order', () => {
  const olderHighId = makeBooking({
    id: 'a',
    bookingNumber: '9999',
    sourceId: '9999',
    createdAt: '2026-12-28T08:00:00.000Z',
  });
  const newerLowId = makeBooking({
    id: 'b',
    bookingNumber: '1002',
    sourceId: '1002',
    createdAt: '2026-12-30T12:00:00.000Z',
  });
  const mid = makeBooking({
    id: 'c',
    bookingNumber: '500',
    sourceId: '500',
    createdAt: '2026-12-29T09:00:00.000Z',
  });

  const sorted = sortBookings([olderHighId, mid, newerLowId], 'official', 'desc');
  assert.deepEqual(
    sorted.map((b) => b.id),
    ['b', 'c', 'a'],
  );
  assert.equal(verifyOrderingIntegrity(sorted).isValid, true);
});

test('compareOfficialReservationOrder preserves exact upstream sourceOrderIndex on identical timestamps', () => {
  const firstFromApi = makeBooking({
    id: 'x1',
    bookingNumber: '101',
    sourceId: '101',
    createdAt: '2026-12-30T10:00:00.000Z',
    sourcePass: 'operational',
    sourceOrderIndex: 4,
  });
  const secondFromApi = makeBooking({
    id: 'x2',
    bookingNumber: '999',
    sourceId: '999',
    createdAt: '2026-12-30T10:00:00.000Z',
    sourcePass: 'operational',
    sourceOrderIndex: 5,
  });

  const sorted = [secondFromApi, firstFromApi].sort(compareOfficialReservationOrder);
  assert.deepEqual(
    sorted.map((b) => b.id),
    ['x1', 'x2'],
  );
});

test('compareOfficialReservationOrder breaks ties numerically by sourceId DESC when sourceOrderIndex is absent', () => {
  const b9 = makeBooking({ id: 'n9', bookingNumber: '9', sourceId: '9', createdAt: '2026-12-30T10:00:00.000Z' });
  const b100 = makeBooking({ id: 'n100', bookingNumber: '100', sourceId: '100', createdAt: '2026-12-30T10:00:00.000Z' });
  const sorted = [b9, b100].sort(compareOfficialReservationOrder);
  assert.deepEqual(
    sorted.map((b) => b.id),
    ['n100', 'n9'],
  );
});

test('compareBookings keeps deterministic pagination order across pages with identical pickup dates', () => {
  const list = Array.from({ length: 12 }, (_, idx) =>
    makeBooking({
      id: `p_${idx}`,
      bookingNumber: String(100 + idx),
      sourceId: String(100 + idx),
      createdAt: `2026-12-30T${String(10 + idx).padStart(2, '0')}:00:00.000Z`,
      pickupAt: '2026-12-31T12:00:00.000Z', // all identical pickupAt
    }),
  );
  const sorted = [...list].sort((a, b) => compareBookings(a, b, 'pickupAt', 'asc'));
  const page1 = sorted.slice(0, 5).map((b) => b.id);
  const page2 = sorted.slice(5, 10).map((b) => b.id);
  const page3 = sorted.slice(10, 12).map((b) => b.id);
  assert.equal(new Set([...page1, ...page2, ...page3]).size, 12);
  // Secondary tie-breaker orders newest createdAt first
  assert.equal(page1[0], 'p_11');
});

test('computeBookingsRevision detects mutations, additions, and stays stable when unchanged', () => {
  const a = makeBooking({ id: '1', bookingNumber: '1', dataFingerprint: 'fp_a', sourceUpdatedAt: '2026-12-30T10:00:00.000Z' });
  const b = makeBooking({ id: '2', bookingNumber: '2', dataFingerprint: 'fp_b', sourceUpdatedAt: '2026-12-30T11:00:00.000Z' });

  const rev1 = computeBookingsRevision([a, b]);
  const rev2 = computeBookingsRevision([b, a]); // order-independent
  assert.equal(rev1, rev2);

  const revChanged = computeBookingsRevision([a, { ...b, dataFingerprint: 'fp_b2' }]);
  assert.notEqual(rev1, revChanged);

  const revAdded = computeBookingsRevision([a, b, makeBooking({ id: '3', bookingNumber: '3', dataFingerprint: 'fp_c' })]);
  assert.notEqual(rev1, revAdded);
});

test('stripRawPayloadForCache removes rawSourcePayload while retaining rawStatus and core fields', () => {
  const full = makeBooking({
    rawStatus: 'FINISHED_BY_DRIVER',
    rawSourcePayload: { reservationId: 100, extraBigBlob: 'xyz' },
  });
  const lite = stripRawPayloadForCache(full);
  assert.equal('rawSourcePayload' in lite, false);
  assert.equal(lite.rawStatus, 'FINISHED_BY_DRIVER');
  assert.equal(lite.bookingNumber, full.bookingNumber);
});

test('sorting and revision handle 10,000+ reservations cleanly without duplicate or order errors', () => {
  const big = Array.from({ length: 10000 }, (_, i) =>
    makeBooking({
      id: `bulk_${i}`,
      bookingNumber: String(100000 + i),
      sourceId: String(100000 + i),
      createdAt: new Date(Date.UTC(2026, 0, 1) + ((i * 7919) % 100000) * 60000).toISOString(),
      dataFingerprint: `fp_${i}`,
    }),
  );
  const start = performance.now();
  const sorted = sortBookings(big, 'official', 'desc');
  const rev = computeBookingsRevision(sorted);
  const report = verifyOrderingIntegrity(sorted);
  const elapsedMs = performance.now() - start;

  assert.equal(report.isValid, true);
  assert.ok(rev.startsWith('v_10000_'));
  assert.ok(elapsedMs < 3000, `Expected fast processing, took ${elapsedMs}ms`);
});

test('totalAmount sorting places unavailable (undefined) values last and keeps explicit 0 distinct', () => {
  const rows: Booking[] = [
    makeBooking({ id: 'u1', bookingNumber: '1', payment: undefined }),
    makeBooking({ id: 'p500', bookingNumber: '2', payment: { totalAmount: 500 } }),
    makeBooking({ id: 'p0', bookingNumber: '3', payment: { totalAmount: 0 } }),
    makeBooking({ id: 'p100', bookingNumber: '4', payment: { totalAmount: 100 } }),
  ];
  const asc = sortBookings(rows, 'totalAmount', 'asc');
  assert.deepEqual(asc.map((b) => b.id), ['p0', 'p100', 'p500', 'u1']);
  const desc = sortBookings(rows, 'totalAmount', 'desc');
  assert.deepEqual(desc.map((b) => b.id), ['p500', 'p100', 'p0', 'u1']);
});
