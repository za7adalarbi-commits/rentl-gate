import test from 'node:test';
import assert from 'node:assert/strict';
import type { Booking } from '../types';
import {
  buildCreatedReservationsApiUrl,
  buildReservationsFilterApiUrl,
  CREATED_RAW_STATUS,
  CREATED_RESERVATIONS_SOURCE_URL,
  deduplicateReservationsByBookingId,
  extractReservationRecordsPayload,
  filterCreatedReservations,
  isStrictlyCreatedReservation,
  mapRawStatusToBookingStatus,
  normalizeRentalGateAnyReservation,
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

test('buildReservationsFilterApiUrl avoids double /api on /api/v1, overrides size, and strips statuses when pulling all', () => {
  assert.equal(
    buildReservationsFilterApiUrl('https://api.rentalgate.net/api/v1', 0, 50),
    'https://api.rentalgate.net/api/v1/reservations/filter?page=0&size=50',
  );
  assert.equal(
    buildReservationsFilterApiUrl(
      'https://api.rentalgate.net/api/reservations/filter?statuses=CREATED&size=10&page=0',
      3,
      50,
    ),
    'https://api.rentalgate.net/api/reservations/filter?size=50&page=3',
  );
  assert.equal(
    buildReservationsFilterApiUrl('https://api.rentalgate.net/api/v1/reservations', 1, 25, ['CREATED']),
    'https://api.rentalgate.net/api/v1/reservations/filter?page=1&size=25&statuses=CREATED',
  );
});

test('mapRawStatusToBookingStatus and normalizeRentalGateAnyReservation handle all statuses and field aliases', () => {
  assert.equal(mapRawStatusToBookingStatus('CREATED'), 'created');
  assert.equal(mapRawStatusToBookingStatus('NEW'), 'created');
  assert.equal(mapRawStatusToBookingStatus('PENDING_APPROVAL'), 'pending');
  assert.equal(mapRawStatusToBookingStatus('APPROVED'), 'confirmed');
  assert.equal(mapRawStatusToBookingStatus('PICKED_UP'), 'active');
  assert.equal(mapRawStatusToBookingStatus('CHECKED_OUT'), 'active');
  assert.equal(mapRawStatusToBookingStatus('RETURNED'), 'completed');
  assert.equal(mapRawStatusToBookingStatus('CANCELED'), 'cancelled');
  assert.equal(mapRawStatusToBookingStatus('DECLINED'), 'rejected');

  const booking = normalizeRentalGateAnyReservation({
    id: 7701,
    bookingNumber: 'RG-7701',
    status: 'PICKED_UP',
    customer: { firstName: 'عبدالله', lastName: 'العنزي', phone: '+966551234567' },
    vehicle: { makeName: 'Kia', modelName: 'K5', modelYear: 2026 },
    pricing: { total: 1450, currency: 'SAR' },
    pickupExecuted: true,
    autoExtended: true,
  });
  assert.ok(booking);
  assert.equal(booking.bookingStatus, 'active');
  assert.equal(booking.rawStatus, 'PICKED_UP');
  assert.equal(booking.customerName, 'عبدالله العنزي');
  assert.equal(booking.vehicle?.make, 'Kia');
  assert.equal(booking.vehicle?.model, 'K5');
  assert.equal(booking.vehicle?.year, 2026);
  assert.equal(booking.payment?.totalAmount, 1450);
  assert.equal(booking.pickupExecutionStatus, 'completed');
  assert.equal(booking.extensionStatus, 'source_extended');
});

test('normalizeRentalGateAnyReservation maps live Rental Gate flat payload accurately with Riyadh offset', () => {
  assert.equal(mapRawStatusToBookingStatus('IN_PROGRESS'), 'pending');
  assert.equal(mapRawStatusToBookingStatus('STARTED'), 'active');
  assert.equal(mapRawStatusToBookingStatus('FINISHED'), 'completed');
  assert.equal(mapRawStatusToBookingStatus('FINISHED_BY_DRIVER'), 'completed');
  assert.equal(mapRawStatusToBookingStatus('DECLINED'), 'rejected');

  const live = normalizeRentalGateAnyReservation({
    reservationId: 2166,
    carNameEn: 'SUZUKI - DZIRE - 2025',
    carNameAr: 'سوزوكي - ديزاير  - 2025',
    clientName: 'عميل تجريبي',
    clientMobile: '+966500001122',
    companyEnName: 'أماكن رافال',
    companyArName: 'Rafal Places',
    receiveBranchEnName: 'alkhabar althaqba',
    receiveBranchArName: 'الخبر الثقبة',
    startDate: '2026-12-29T20:08:00',
    endDate: '2026-12-31T20:08:00',
    reservationDate: '2026-12-29T19:09:18',
    reservationStatus: 'STARTED',
    total: 43.04,
    walletAmount: null,
    extended: true,
    extensionsTotal: 93.05,
    totalExtensionDays: 1,
    paymentType: 'APPLE_PAY',
    bookingSource: 'IOS',
  });
  assert.ok(live);
  assert.equal(live.bookingNumber, '2166');
  assert.equal(live.sourceId, '2166');
  assert.equal(live.customerName, 'عميل تجريبي');
  assert.equal(live.customerPhone, '+966500001122');
  assert.equal(live.bookingStatus, 'active');
  assert.equal(live.rawStatus, 'STARTED');
  assert.equal(live.vehicle?.make, 'سوزوكي');
  assert.equal(live.vehicle?.model, 'ديزاير');
  assert.equal(live.vehicle?.year, 2025);
  assert.equal(live.vehicle?.companyName, 'أماكن رافال');
  assert.equal(live.vehicle?.branch, 'الخبر الثقبة');
  assert.equal(live.payment?.totalAmount, 43.04);
  assert.equal(live.payment?.extensionFee, 93.05);
  assert.equal(live.payment?.paymentMethod, 'APPLE_PAY');
  // Strict non-fabrication: never infer paymentStatus/paidAmount/remainingAmount/currency when omitted by API
  assert.equal(live.payment?.paymentStatus, undefined);
  assert.equal(live.payment?.paidAmount, undefined);
  assert.equal(live.payment?.remainingAmount, undefined);
  assert.equal(live.payment?.currency, undefined);
  assert.equal(live.extensionStatus, 'source_extended');
  assert.equal(live.extensionDays, 1);
  // 20:08 Riyadh (+03:00) must equal 17:08 UTC
  assert.equal(live.pickupAt, '2026-12-29T17:08:00.000Z');
  assert.equal(live.dropoffAt, '2026-12-31T17:08:00.000Z');
  assert.equal(live.rawTimestamps?.pickupAt, '2026-12-29T20:08:00');
  assert.equal(live.rawTimestamps?.dropoffAt, '2026-12-31T20:08:00');
});

test('normalizeRentalGateAnyReservation preserves flat company/branch fallback with nested vehicleObj and flags missing dates without fabricating now()', () => {
  const mapped = normalizeRentalGateAnyReservation({
    reservationId: 7788,
    companyArName: 'شركة النخبة للتأجير',
    receiveBranchArName: 'فرع المطار',
    carNameAr: 'تويوتا - كامري - 2026',
    vehicle: { plateNumber: 'ABC-1234' },
    clientName: 'سارة علي',
    clientMobile: '+966551112233',
    transactions: [{ id: 'tx-1', amount: 250, method: 'MADA', status: 'CAPTURED' }],
  });
  assert.ok(mapped);
  assert.equal(mapped.rawStatus, undefined);
  assert.equal(mapped.officialStatus, undefined);
  assert.equal(mapped.createdAt, '');
  assert.equal(mapped.pickupAt, '');
  assert.equal(mapped.dropoffAt, '');
  assert.equal(mapped.hasMissingCreatedAt, true);
  assert.equal(mapped.hasMissingPickupAt, true);
  assert.equal(mapped.hasMissingDropoffAt, true);
  assert.equal(mapped.vehicle?.companyName, 'شركة النخبة للتأجير');
  assert.equal(mapped.vehicle?.branch, 'فرع المطار');
  assert.equal(mapped.vehicle?.make, 'تويوتا');
  assert.equal(mapped.vehicle?.model, 'كامري');
  assert.equal(mapped.vehicle?.year, 2026);
  assert.equal(mapped.vehicle?.plateNumber, 'ABC-1234');
  assert.equal(mapped.payment?.transactions?.length, 1);
  assert.equal(mapped.payment?.transactions?.[0].amount, 250);
  assert.equal(mapped.payment?.transactions?.[0].method, 'MADA');
});

test('normalizeRentalGateAnyReservation preserves bookingCode, explicit paymentStatus, and rawSourcePayload verbatim', () => {
  const payload = {
    reservationId: 9001,
    bookingCode: 'RG-ACTUAL-9001',
    reservationStatus: 'IN_PROGRESS',
    clientName: 'ماجد السبيعي',
    clientMobile: '+966501234567',
    paymentStatus: 'REFUNDED',
    total: 520,
    startDate: '2026-12-30T15:00:00',
    endDate: '2026-12-31T15:00:00',
  };
  const mapped = normalizeRentalGateAnyReservation(payload);
  assert.ok(mapped);
  assert.equal(mapped.bookingNumber, 'RG-ACTUAL-9001');
  assert.equal(mapped.sourceId, '9001');
  assert.equal(mapped.rawStatus, 'IN_PROGRESS');
  assert.equal(mapped.payment?.paymentStatus, 'refunded');
  assert.deepEqual(mapped.rawSourcePayload, payload);
});

