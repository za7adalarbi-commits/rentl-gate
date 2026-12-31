import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomerBookingsCsv,
  buildCustomerExcelXml,
  buildCustomerReportHtml,
  type CustomerReportInput,
} from './customerReport';

const sampleInput: CustomerReportInput = {
  customer: {
    id: 'cust_101',
    fullName: 'Omar, Al-Harbi',
    phoneRaw: '+966500111222',
    phoneNormalized: '966500111222',
    email: 'omar@example.com',
    nationalId: '1012345678',
    createdAt: '2026-10-01T08:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
  },
  stats: {
    totalBookings: 1,
    active: 1,
    completed: 0,
    cancelled: 0,
    rejected: 0,
    overdue: 0,
    totalAmount: 450,
    currency: 'SAR',
    companies: ['Alpha Fleet'],
    firstBookingAt: '2026-10-01T08:00:00Z',
    lastBookingAt: '2026-12-01T10:00:00Z',
  },
  bookings: [
    {
      id: 'bk_1',
      bookingNumber: 'RG-99001',
      sourceId: 'src_1',
      customerId: 'cust_101',
      customerName: 'Omar, Al-Harbi',
      customerPhone: '+966500111222',
      bookingStatus: 'confirmed',
      rawStatus: 'CONFIRMED',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: '2026-12-01T09:00:00Z',
      pickupAt: '2026-12-02T10:00:00Z',
      dropoffAt: '2026-12-05T10:00:00Z',
      sourceUpdatedAt: '2026-12-01T09:05:00Z',
      dataFingerprint: 'fp1',
      vehicle: { make: 'Toyota', model: 'Camry', year: 2026, companyName: 'Alpha Fleet' },
      payment: { totalAmount: 450, currency: 'SAR', paymentStatus: 'paid' },
    },
  ],
  events: [
    {
      id: 'ev_1',
      bookingId: 'bk_1',
      eventType: 'synced_new',
      summary: 'Booking synced <test>',
      actor: 'system',
      createdAt: '2026-12-01T09:00:00Z',
    },
  ],
  primaryTimezone: 'Asia/Riyadh',
  clockFormat: '12h',
  generatedAt: new Date('2026-12-30T09:00:00Z'),
};

test('customerReport escapes commas cleanly in CSV export', () => {
  const csv = buildCustomerBookingsCsv(sampleInput);
  assert.ok(csv.includes('"Omar, Al-Harbi"'));
  assert.ok(csv.includes('RG-99001'));
  assert.ok(csv.includes('Toyota Camry 2026'));
});

test('customerReport builds valid SpreadsheetML XML workbook with two sheets', () => {
  const xml = buildCustomerExcelXml(sampleInput);
  assert.ok(xml.includes('ss:Name="Customer Summary"'));
  assert.ok(xml.includes('ss:Name="Booking History"'));
  assert.ok(xml.includes('RG-99001'));
  assert.ok(xml.includes('Alpha Fleet'));
});

test('customerReport escapes HTML characters in printable PDF report HTML', () => {
  const html = buildCustomerReportHtml(sampleInput);
  assert.ok(html.includes('Booking synced &lt;test&gt;'));
  assert.ok(!html.includes('Booking synced <test>'));
  assert.ok(html.includes('TOP GUN'));
  assert.ok(html.includes('RG-99001'));
});
