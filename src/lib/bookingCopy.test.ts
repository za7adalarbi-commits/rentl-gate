import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Booking } from '../types';
import { formatBookingCopyText, getExtensionSummary, getOperationalStatusLabel } from './bookingCopy';
import { formatDualZonedTimes } from './time';

const NOW = new Date('2026-12-30T12:00:00.000Z');

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 'bk-test',
    bookingNumber: 'RG-99001',
    sourceId: 'src_99001',
    customerId: 'cust-t',
    customerName: 'سلمان العتيبي',
    customerPhone: '+966500001111',
    bookingStatus: 'confirmed',
    rawStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt: '2026-12-29T10:00:00.000Z',
    pickupAt: '2026-12-30T14:00:00.000Z',
    dropoffAt: '2026-12-31T14:00:00.000Z',
    sourceUpdatedAt: '2026-12-30T11:30:00.000Z',
    dataFingerprint: 'fp-test',
    vehicle: {
      make: 'تويوتا',
      model: 'كامري',
      year: 2025,
      plateNumber: 'أ ب ج 1111',
    },
    payment: {
      totalAmount: 1000,
      paidAmount: 400,
      currency: 'SAR',
      paymentStatus: 'partial',
    },
    ...overrides,
  };
}

test('getOperationalStatusLabel prioritizes overdue over upcoming and source status', () => {
  const overdue = makeBooking({ pickupAt: '2026-12-30T11:00:00.000Z' });
  assert.deepEqual(getOperationalStatusLabel(overdue, NOW), { label: 'استلام متأخر', tone: 'urgent' });

  const upcoming = makeBooking({ pickupAt: '2026-12-30T12:30:00.000Z' });
  assert.deepEqual(getOperationalStatusLabel(upcoming, NOW), { label: 'استلام قريب', tone: 'warning' });

  const completed = makeBooking({ bookingStatus: 'completed', pickupAt: '2026-12-20T10:00:00.000Z' });
  assert.deepEqual(getOperationalStatusLabel(completed, NOW), { label: 'مكتمل', tone: 'success' });
});

test('getExtensionSummary computes count and duration without fabricating records', () => {
  const none = makeBooking();
  const noneSummary = getExtensionSummary(none);
  assert.equal(noneSummary.count, 0);
  assert.equal(noneSummary.totalHours, 0);
  assert.equal(noneSummary.latestExtensionAt, null);

  const extended = makeBooking({
    extensionStatus: 'source_extended',
    originalDropoffAt: '2026-12-31T14:00:00.000Z',
    dropoffAt: '2027-01-02T14:00:00.000Z',
  });
  const extSummary = getExtensionSummary(extended);
  assert.equal(extSummary.count, 1);
  assert.equal(extSummary.totalHours, 48);
  assert.match(extSummary.totalLabel, /2 يوم/);
});

test('formatBookingCopyText renders honest missing labels and exact summary scopes', () => {
  const b = makeBooking();
  assert.equal(formatBookingCopyText(b, 'bookingNumber', undefined, NOW), 'RG-99001');

  const full = formatBookingCopyText(b, 'full', undefined, NOW);
  assert.match(full, /ملخص الحجز — TOP GUN/);
  assert.match(full, /RG-99001/);
  assert.match(full, /المتبقي: غير متوفر/);
  assert.match(full, /النقاط المستخدمة: غير متوفر/);

  const withOfficialRemaining = makeBooking({
    payment: { ...b.payment, remainingAmount: 600 },
  });
  const fullWithRemaining = formatBookingCopyText(withOfficialRemaining, 'full', undefined, NOW);
  assert.match(fullWithRemaining, /المتبقي: 600 SAR/);

  const financial = formatBookingCopyText(b, 'financial', undefined, NOW);
  assert.match(financial, /رسوم التمديد: غير متوفر/);
  assert.match(financial, /الإجمالي: 1,000 SAR/);

  const customer = formatBookingCopyText(b, 'customer', undefined, NOW);
  assert.match(customer, /سلمان العتيبي/);
  assert.match(customer, /\+966500001111/);
});

test('formatDualZonedTimes respects display mode and clock format', () => {
  const both = formatDualZonedTimes('2026-12-30T12:00:00.000Z', 'both', '24h');
  assert.equal(both.length, 2);
  assert.equal(both[0].timeZone, 'Asia/Riyadh');
  assert.equal(both[1].timeZone, 'Africa/Cairo');

  const riyadhOnly = formatDualZonedTimes('2026-12-30T12:00:00.000Z', 'riyadh', '12h');
  assert.equal(riyadhOnly.length, 1);
  assert.equal(riyadhOnly[0].label, 'Riyadh');
});

test('getExtensionSummary separates confirmed vs pending counts and excludes pending hours', () => {
  const mixed = makeBooking({
    extensionStatus: 'source_extended',
    originalDropoffAt: '2026-12-31T14:00:00.000Z',
    dropoffAt: '2027-01-01T14:00:00.000Z',
    extensions: [
      {
        id: 'ext-1',
        source: 'rental_gate',
        status: 'confirmed',
        extendedAt: '2026-12-30T09:00:00.000Z',
        previousDropoffAt: '2026-12-31T14:00:00.000Z',
        newDropoffAt: '2027-01-01T14:00:00.000Z',
        durationHours: 24,
        recordedAt: '2026-12-30T09:01:00.000Z',
        apiReference: 'EXT-API-1',
      },
      {
        id: 'ext-2',
        source: 'rental_gate',
        status: 'pending',
        extendedAt: '2026-12-30T11:00:00.000Z',
        previousDropoffAt: '2027-01-01T14:00:00.000Z',
        newDropoffAt: '2027-01-02T14:00:00.000Z',
        requestedNewDropoffAt: '2027-01-02T14:00:00.000Z',
        durationHours: 24,
        recordedAt: '2026-12-30T11:01:00.000Z',
      },
      {
        id: 'ext-3',
        source: 'rental_gate',
        status: 'rejected',
        extendedAt: '2026-12-30T11:30:00.000Z',
        previousDropoffAt: '2027-01-01T14:00:00.000Z',
        newDropoffAt: '2027-01-03T14:00:00.000Z',
        durationHours: 48,
        recordedAt: '2026-12-30T11:31:00.000Z',
      },
    ],
  });

  const summary = getExtensionSummary(mixed);
  assert.equal(summary.count, 3);
  assert.equal(summary.confirmedCount, 1);
  assert.equal(summary.pendingCount, 1);
  assert.equal(summary.totalHours, 24);
  assert.equal(summary.totalLabel, '1 يوم');
  assert.equal(summary.latestExtensionAt, '2026-12-30T09:00:00.000Z');
});

test('formatBookingCopyText includes optional locations, fees, coupon, and points only when present', () => {
  const enriched = makeBooking({
    pickupLocation: 'مطار الملك خالد - صالة 5',
    returnLocation: 'فرع العليا',
    payment: {
      totalAmount: 1200,
      paidAmount: 600,
      currency: 'SAR',
      paymentStatus: 'partial',
      baseAmount: 1000,
      extensionFee: 100,
      adminFee: 50,
      otherCharges: 25,
      taxAmount: 125,
      remainingAmount: 600,
    },
    discounts: {
      discountAmount: 100,
      couponCode: 'TOPGUN10',
      pointsUsed: 250,
    },
  });

  const schedule = formatBookingCopyText(enriched, 'schedule', undefined, NOW);
  assert.match(schedule, /موقع الاستلام: مطار الملك خالد - صالة 5/);
  assert.match(schedule, /موقع التسليم: فرع العليا/);

  const financial = formatBookingCopyText(enriched, 'financial', undefined, NOW);
  assert.match(financial, /الرسوم الإدارية: 50 SAR/);
  assert.match(financial, /رسوم أخرى: 25 SAR/);
  assert.match(financial, /كود الخصم: TOPGUN10/);
  assert.match(financial, /النقاط المستخدمة: 250/);

  const sparse = makeBooking();
  const sparseSchedule = formatBookingCopyText(sparse, 'schedule', undefined, NOW);
  assert.doesNotMatch(sparseSchedule, /موقع الاستلام:/);
  const sparseFinancial = formatBookingCopyText(sparse, 'financial', undefined, NOW);
  assert.doesNotMatch(sparseFinancial, /كود الخصم:/);
  assert.doesNotMatch(sparseFinancial, /الرسوم الإدارية:/);
});
