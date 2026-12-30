import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking } from '../types';
import {
  buildCreatedReservationsApiUrl,
  CREATED_RAW_STATUS,
  CREATED_RESERVATIONS_SOURCE_URL,
  deduplicateReservationsByBookingId,
  extractReservationRecordsPayload,
  filterCreatedReservations,
  isStrictlyCreatedReservation,
  normalizeRentalGateReservation,
} from './createdReservations';

function makeBooking(overrides: Partial<Booking>): Booking {
  return {
    id: overrides.id ?? 'bk-test',
    bookingNumber: overrides.bookingNumber ?? 'RG-1000',
    sourceId: overrides.sourceId ?? 'src_1000',
    customerId: overrides.customerId ?? 'cust-1',
    customerName: overrides.customerName ?? 'أحمد علي',
    customerPhone: overrides.customerPhone ?? '+966501234567',
    bookingStatus: overrides.bookingStatus ?? 'created',
    rawStatus: overrides.rawStatus ?? 'CREATED',
    pickupExecutionStatus: overrides.pickupExecutionStatus ?? 'not_started',
    dropoffExecutionStatus: overrides.dropoffExecutionStatus ?? 'not_started',
    extensionStatus: overrides.extensionStatus ?? 'none',
    createdAt: overrides.createdAt ?? '2026-12-30T10:00:00.000Z',
    pickupAt: overrides.pickupAt ?? '2026-12-30T15:00:00.000Z',
    dropoffAt: overrides.dropoffAt ?? '2026-12-31T15:00:00.000Z',
    sourceUpdatedAt: overrides.sourceUpdatedAt ?? '2026-12-30T10:05:00.000Z',
    dataFingerprint: overrides.dataFingerprint ?? 'fp_1',
  };
}

test('isStrictlyCreatedReservation excludes confirmed, active, pending, cancelled, rejected, and completed bookings', () => {
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'created', rawStatus: 'CREATED' })), true);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'created', rawStatus: 'created' })), true);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'created', rawStatus: 'CONFIRMED' })), false);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'confirmed', rawStatus: 'CONFIRMED' })), false);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'active', rawStatus: 'ACTIVE' })), false);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'pending', rawStatus: 'PENDING' })), false);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'cancelled', rawStatus: 'CANCELLED' })), false);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'rejected', rawStatus: 'REJECTED' })), false);
  assert.equal(isStrictlyCreatedReservation(makeBooking({ bookingStatus: 'completed', rawStatus: 'COMPLETED' })), false);
});

test('deduplicateReservationsByBookingId removes duplicate Booking IDs keeping the newest sourceUpdatedAt', () => {
  const older = makeBooking({
    id: 'bk-old',
    bookingNumber: 'RG-9001',
    customerName: 'اسم قديم',
    sourceUpdatedAt: '2026-12-30T08:00:00.000Z',
  });
  const newer = makeBooking({
    id: 'bk-new',
    bookingNumber: 'rg-9001',
    customerName: 'اسم محدث',
    sourceUpdatedAt: '2026-12-30T12:00:00.000Z',
  });
  const other = makeBooking({ id: 'bk-2', bookingNumber: 'RG-9002' });

  const deduped = deduplicateReservationsByBookingId([older, newer, other]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped.find((b) => b.bookingNumber.toLowerCase() === 'rg-9001')?.customerName, 'اسم محدث');
});

test('normalizeRentalGateReservation preserves original CREATED status and rejects non-CREATED records', () => {
  const valid = normalizeRentalGateReservation({
    id: 5512,
    booking_number: 'RG-99512',
    status: 'CREATED',
    customer: { full_name: 'فهد القحطاني', phone: '+966551112233' },
    created_at: '2026-12-30T09:00:00Z',
    pickup_at: '2026-12-31T10:00:00Z',
    dropoff_at: '2026-12-02T10:00:00Z',
    vehicle: { make: 'Toyota', model: 'Camry', plate_number: 'ABC 1234' },
    total_amount: 950,
    currency: 'SAR',
  });
  assert.ok(valid);
  assert.equal(valid.bookingNumber, 'RG-99512');
  assert.equal(valid.rawStatus, CREATED_RAW_STATUS);
  assert.equal(valid.bookingStatus, 'created');
  assert.equal(valid.customerName, 'فهد القحطاني');

  const confirmed = normalizeRentalGateReservation({
    id: 5513,
    booking_number: 'RG-99513',
    status: 'CONFIRMED',
    customer: { full_name: 'سالم', phone: '+966551112244' },
  });
  assert.equal(confirmed, null);
});

test('filterCreatedReservations supports search by booking number, name, phone, customer, and date range', () => {
  const items = [
    makeBooking({
      id: 'bk-1',
      bookingNumber: 'RG-88449',
      customerId: 'cust-1',
      customerName: 'فيصل الغامدي',
      customerPhone: '+966598877665',
      createdAt: '2026-12-28T10:00:00.000Z',
    }),
    makeBooking({
      id: 'bk-2',
      bookingNumber: 'RG-88450',
      customerId: 'cust-2',
      customerName: 'محمد العتيبي',
      customerPhone: '+966501112233',
      createdAt: '2026-12-30T10:00:00.000Z',
    }),
    makeBooking({
      id: 'bk-3',
      bookingNumber: 'RG-88451',
      customerId: 'cust-3',
      customerName: 'خالد',
      customerPhone: '+966555000111',
      bookingStatus: 'confirmed',
      rawStatus: 'CONFIRMED',
    }),
  ];

  assert.equal(filterCreatedReservations(items).length, 2);
  assert.equal(filterCreatedReservations(items, { status: 'CONFIRMED' }).length, 0);
  assert.equal(filterCreatedReservations(items, { search: '88449' }).length, 1);
  assert.equal(filterCreatedReservations(items, { search: 'فيصل' }).length, 1);
  assert.equal(filterCreatedReservations(items, { search: '0501112233' }).length, 1);
  assert.equal(filterCreatedReservations(items, { customerId: 'cust-2' }).length, 1);
  assert.equal(
    filterCreatedReservations(items, { dateField: 'createdAt', dateFrom: '2026-12-30', dateTo: '2026-12-30' }).length,
    1,
  );
});

test('CREATED_RESERVATIONS_SOURCE_URL and buildCreatedReservationsApiUrl target the exact filter endpoint', () => {
  assert.equal(
    CREATED_RESERVATIONS_SOURCE_URL,
    'https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED',
  );
  assert.equal(
    buildCreatedReservationsApiUrl('https://api.rentalgate.net/api', 0, 10),
    'https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED',
  );
  assert.equal(
    buildCreatedReservationsApiUrl('https://api.rentalgate.net', 1, 10),
    'https://api.rentalgate.net/api/reservations/filter?page=1&size=10&statuses=CREATED',
  );
  assert.equal(
    buildCreatedReservationsApiUrl(
      'https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED',
      2,
      10,
    ),
    'https://api.rentalgate.net/api/reservations/filter?page=2&size=10&statuses=CREATED',
  );
  assert.equal(
    buildCreatedReservationsApiUrl('https://api.rentalgate.net/api/reservations', 0, 10),
    'https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED',
  );
});

test('extractReservationRecordsPayload handles Spring Boot paginated content and nested payloads', () => {
  const springPage = extractReservationRecordsPayload({
    content: [{ id: 1, status: 'CREATED' }],
    totalPages: 3,
    totalElements: 25,
    number: 0,
    last: false,
  });
  assert.ok(springPage);
  assert.equal(springPage.records.length, 1);
  assert.equal(springPage.totalPages, 3);
  assert.equal(springPage.totalElements, 25);
  assert.equal(springPage.currentPage, 0);
  assert.equal(springPage.last, false);

  const nested = extractReservationRecordsPayload({
    data: { items: [{ id: 2, status: 'CREATED' }], totalPages: 1 },
  });
  assert.ok(nested);
  assert.equal(nested.records.length, 1);
  assert.equal(nested.totalPages, 1);

  assert.equal(extractReservationRecordsPayload({ message: 'no list' }), null);
});

test('normalizeRentalGateReservation supports alternate Rental Gate field names', () => {
  const mapped = normalizeRentalGateReservation({
    id: 9021,
    reservationNumber: 'RG-99021',
    reservationStatus: 'CREATED',
    renter: { fullName: 'نواف الدوسري', phoneNumber: '+966509998877' },
    createdDate: '2026-12-30T07:00:00Z',
    pickUpDate: '2026-12-31T09:00:00Z',
    dropOffDate: '2027-01-03T09:00:00Z',
    vehicleInfo: { brand: 'Hyundai', model: 'Elantra', branchName: 'الرياض' },
    totalPrice: 720,
  });
  assert.ok(mapped);
  assert.equal(mapped.bookingNumber, 'RG-99021');
  assert.equal(mapped.rawStatus, 'CREATED');
  assert.equal(mapped.customerName, 'نواف الدوسري');
  assert.equal(mapped.customerPhone, '+966509998877');
  assert.equal(mapped.vehicle?.make, 'Hyundai');
  assert.equal(mapped.payment?.totalAmount, 720);
});
