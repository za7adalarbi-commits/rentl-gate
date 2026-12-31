import assert from 'node:assert/strict';
import test from 'node:test';
import type { Booking } from '../src/types';
import { buildSyncLookupIndexes, reconcileAgainstSourceRecords, upsertBookingFromSource } from './syncEngine';
import { store } from './store';

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 'rg_test_1',
    bookingNumber: 'RG-50001',
    sourceId: '50001',
    customerId: 'cust_1',
    customerName: 'سارة القحطاني',
    customerPhone: '+966501112223',
    bookingStatus: 'pending',
    rawStatus: 'IN_PROGRESS',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt: '2026-12-29T08:00:00.000Z',
    pickupAt: '2026-12-30T10:00:00.000Z',
    dropoffAt: '2026-12-31T10:00:00.000Z',
    sourceUpdatedAt: '2026-12-29T09:00:00.000Z',
    dataFingerprint: 'fp_initial',
    payment: {
      totalAmount: 450,
      currency: 'SAR',
      paymentStatus: 'paid',
    },
    ...overrides,
  };
}

test('reconcileAgainstSourceRecords reports exact matches, field diffs, onlyInSource, and onlyInLocal without deleting', () => {
  const prevRecs = [...store.reconciliations];
  const prevNotifs = [...store.notifications];
  const prevLogs = [...store.auditLogs];
  try {
    const srcExact = makeBooking({ id: 'src_1', bookingNumber: 'RG-100', sourceId: '100' });
    const locExact = makeBooking({ id: 'loc_1', bookingNumber: 'RG-100', sourceId: '100' });

    const srcDiff = makeBooking({
      id: 'src_2',
      bookingNumber: 'RG-200',
      sourceId: '200',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      payment: { totalAmount: 600, currency: 'SAR', paymentStatus: 'paid' },
    });
    const locDiff = makeBooking({
      id: 'loc_2',
      bookingNumber: 'RG-200',
      sourceId: '200',
      rawStatus: 'IN_PROGRESS',
      bookingStatus: 'pending',
      payment: { totalAmount: 450, currency: 'SAR', paymentStatus: 'paid' },
    });

    const srcOnly = makeBooking({ id: 'src_3', bookingNumber: 'RG-300', sourceId: '300' });
    const locOnly = makeBooking({ id: 'loc_4', bookingNumber: 'RG-400', sourceId: '400' });

    const report = reconcileAgainstSourceRecords(
      [srcExact, srcDiff, srcOnly],
      [locExact, locDiff, locOnly],
    );

    assert.equal(report.exactMatches, 1);
    assert.deepEqual(report.onlyInSource, ['RG-300']);
    assert.deepEqual(report.onlyInLocal, ['RG-400']);
    assert.equal(report.record.status, 'mismatch');
    assert.equal(report.fieldDiscrepancies.length, 2);
    assert.deepEqual(
      report.fieldDiscrepancies.map((d) => d.field).sort(),
      ['rawStatus', 'totalAmount'],
    );
  } finally {
    store.reconciliations = prevRecs;
    store.notifications = prevNotifs;
    store.auditLogs = prevLogs;
  }
});

test('upsertBookingFromSource matches existing booking by sourceId when bookingNumber changes and avoids duplicates', () => {
  const prevBookings = [...store.bookings];
  const prevCustomers = [...store.customers];
  const prevEvents = [...store.bookingEvents];
  const prevNotifs = [...store.notifications];
  try {
    store.bookings = [];
    store.customers = [];
    store.bookingEvents = [];
    store.notifications = [];

    const first = makeBooking({
      id: 'rg_999',
      bookingNumber: 'RG-OLD-999',
      sourceId: 'SRC-UNIQUE-999',
      rawStatus: 'CREATED',
      bookingStatus: 'created',
      sourceUpdatedAt: '2026-12-29T08:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(first), 'added');
    assert.equal(store.bookings.length, 1);

    const renamed = makeBooking({
      id: 'rg_999_new',
      bookingNumber: 'RG-NEW-999',
      sourceId: 'SRC-UNIQUE-999',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      sourceUpdatedAt: '2026-12-29T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(renamed), 'updated');
    assert.equal(store.bookings.length, 1);
    assert.equal(store.bookings[0].id, 'rg_999');
    assert.equal(store.bookings[0].rawStatus, 'STARTED');
    assert.equal(store.bookings[0].bookingNumber, 'RG-NEW-999');
    assert.equal(
      store.bookingEvents.some((e) => e.eventType === 'status_changed'),
      true,
    );
  } finally {
    store.bookings = prevBookings;
    store.customers = prevCustomers;
    store.bookingEvents = prevEvents;
    store.notifications = prevNotifs;
  }
});

test('upsertBookingFromSource auto-completes FINISHED_BY_DRIVER idempotently while preserving rawStatus', () => {
  const prevBookings = [...store.bookings];
  const prevCustomers = [...store.customers];
  const prevEvents = [...store.bookingEvents];
  const prevNotifs = [...store.notifications];
  try {
    store.bookings = [];
    store.customers = [];
    store.bookingEvents = [];
    store.notifications = [];

    const active = makeBooking({
      id: 'rg_drv_1',
      bookingNumber: 'RG-DRV-1',
      sourceId: 'DRV-1',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      sourceUpdatedAt: '2026-12-29T08:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(active), 'added');

    const delivered = makeBooking({
      id: 'rg_drv_1',
      bookingNumber: 'RG-DRV-1',
      sourceId: 'DRV-1',
      rawStatus: 'FINISHED_BY_DRIVER',
      bookingStatus: 'active', // even if mapper passed active, syncEngine enforces completed
      sourceUpdatedAt: '2026-12-30T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(delivered), 'updated');
    assert.equal(store.bookings[0].rawStatus, 'FINISHED_BY_DRIVER');
    assert.equal(store.bookings[0].bookingStatus, 'completed');
    assert.equal(store.bookings[0].isDriverDeliveredCompleted, true);
    const eventsAfterFirst = store.bookingEvents.filter((e) => e.eventType === 'status_changed').length;
    assert.equal(eventsAfterFirst, 1);

    // Repeating sync must be completely idempotent (unchanged, no duplicate event)
    assert.equal(upsertBookingFromSource(delivered), 'unchanged');
    const eventsAfterSecond = store.bookingEvents.filter((e) => e.eventType === 'status_changed').length;
    assert.equal(eventsAfterSecond, 1);
  } finally {
    store.bookings = prevBookings;
    store.customers = prevCustomers;
    store.bookingEvents = prevEvents;
    store.notifications = prevNotifs;
  }
});

test('upsertBookingFromSource auto-confirms pending extension when official sync date matches and emits unique notifications', () => {
  const prevBookings = [...store.bookings];
  const prevCustomers = [...store.customers];
  const prevEvents = [...store.bookingEvents];
  const prevNotifs = [...store.notifications];
  try {
    store.bookings = [];
    store.customers = [];
    store.bookingEvents = [];
    store.notifications = [];

    const initial = makeBooking({
      id: 'rg_ext_1',
      bookingNumber: 'RG-EXT-1',
      sourceId: 'EXT-1',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      pickupAt: '2026-12-20T10:00:00.000Z',
      dropoffAt: '2026-12-25T10:00:00.000Z',
      sourceUpdatedAt: '2026-12-25T10:00:00.000Z',
      extensions: [
        {
          id: 'ext_pending_1',
          extendedAt: '2026-12-28T10:00:00.000Z',
          previousDropoffAt: '2026-12-25T10:00:00.000Z',
          newDropoffAt: '2026-12-25T10:00:00.000Z',
          requestedNewDropoffAt: '2027-01-05T10:00:00.000Z',
          targetField: 'dropoffAt',
          durationHours: 264,
          note: 'تمديد بطلب العميل',
          actor: 'مدير العمليات',
          status: 'pending',
          source: 'operator_local',
          syncState: 'pending_official_confirmation',
          recordedAt: '2026-12-28T10:00:00.000Z',
        },
      ],
    });
    assert.equal(upsertBookingFromSource(initial), 'added');

    const officialUpdated = makeBooking({
      id: 'rg_ext_1',
      bookingNumber: 'RG-EXT-1',
      sourceId: 'EXT-1',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      pickupAt: '2026-12-20T10:00:00.000Z',
      dropoffAt: '2027-01-05T10:00:00.000Z',
      sourceUpdatedAt: '2026-12-31T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(officialUpdated), 'updated');
    const updatedExt = store.bookings[0].extensions?.find((e) => e.id === 'ext_pending_1');
    assert.equal(updatedExt?.status, 'confirmed');
    assert.equal(updatedExt?.confirmedOfficialDate, '2027-01-05T10:00:00.000Z');
    assert.equal(
      store.notifications.filter((n) => n.eventType === 'extension_confirmed').length,
      1,
    );
    assert.equal(
      store.notifications.filter((n) => n.eventType === 'booking_date_changed').length,
      1,
    );
    assert.equal(
      store.notifications.filter((n) => n.eventType === 'overdue_resolved').length,
      1,
    );
  } finally {
    store.bookings = prevBookings;
    store.customers = prevCustomers;
    store.bookingEvents = prevEvents;
    store.notifications = prevNotifs;
  }
});

test('reconcileAgainstSourceRecords categorizes status/date/financial/company mismatches, duplicates, and missing records', () => {
  const prevBookings = [...store.bookings];
  const prevCustomers = [...store.customers];
  const prevRecons = [...store.reconciliations];
  try {
    store.bookings = [];
    store.customers = [];
    const idx = buildSyncLookupIndexes();
    const localMatch = makeBooking({
      id: 'rec_1',
      bookingNumber: 'R-100',
      sourceId: '100',
      rawStatus: 'STARTED',
      bookingStatus: 'active',
      vehicle: { companyName: 'شركة أ' },
      payment: { totalAmount: 500, paidAmount: 200 },
    });
    const localMismatch = makeBooking({
      id: 'rec_2',
      bookingNumber: 'R-200',
      sourceId: '200',
      rawStatus: 'IN_PROGRESS',
      bookingStatus: 'pending',
      vehicle: { companyName: 'شركة قديمة' },
      payment: { totalAmount: 400, paidAmount: 100 },
      dropoffAt: '2026-12-31T10:00:00.000Z',
    });
    const localDup = makeBooking({
      id: 'rec_2_dup',
      bookingNumber: 'R-200',
      sourceId: '200-dup',
      rawStatus: 'IN_PROGRESS',
      bookingStatus: 'pending',
    });
    assert.equal(upsertBookingFromSource(localMatch, idx), 'added');
    assert.equal(upsertBookingFromSource(localMismatch, idx), 'added');
    // Force a duplicate into store to verify reconciliation detects it
    store.bookings.push(localDup);

    const apiRecords: Booking[] = [
      localMatch,
      makeBooking({
        id: 'rec_2',
        bookingNumber: 'R-200',
        sourceId: '200',
        rawStatus: 'STARTED',
        bookingStatus: 'active',
        vehicle: { companyName: 'شركة جديدة' },
        payment: { totalAmount: 650, paidAmount: 100 },
        dropoffAt: '2027-01-02T10:00:00.000Z',
      }),
      makeBooking({
        id: 'rec_3',
        bookingNumber: 'R-300',
        sourceId: '300',
        rawStatus: 'CREATED',
        bookingStatus: 'created',
      }),
    ];

    const recon = reconcileAgainstSourceRecords(apiRecords, store.bookings, {
      countSource: 'api_verified',
      truncated: false,
      expectedTotalFromApi: 3,
    });
    assert.equal(recon.record.countSource, 'api_verified');
    assert.equal(recon.exactMatches, 1);
    assert.equal(recon.record.missingCount, 1);
    assert.equal(recon.record.duplicateCount, 1);
    assert.ok((recon.record.statusMismatches ?? 0) >= 1);
    assert.ok((recon.record.dateMismatches ?? 0) >= 1);
    assert.ok((recon.record.financialMismatches ?? 0) >= 1);
    assert.ok((recon.record.companyMismatches ?? 0) >= 1);
    assert.ok((recon.record.discrepancies?.length ?? 0) >= 5);
  } finally {
    store.bookings = prevBookings;
    store.customers = prevCustomers;
    store.reconciliations = prevRecons;
  }
});

test('upsertBookingFromSource emits immediate pending alerts for new/transition pending reservations, suppresses initial sync spam, and deduplicates repeats', () => {
  const prevBookings = [...store.bookings];
  const prevCustomers = [...store.customers];
  const prevEvents = [...store.bookingEvents];
  const prevNotifs = [...store.notifications];
  const nowIso = '2026-12-30T10:00:00.000Z';
  try {
    store.bookings = [];
    store.customers = [];
    store.bookingEvents = [];
    store.notifications = [];

    // Scenario 10: Existing pending reservation discovered during INITIAL sync -> NO immediate new-reservation alert
    const initialOldPending = makeBooking({
      id: 'pend_init_old',
      bookingNumber: 'RG-INIT-OLD',
      sourceId: 'INIT-OLD',
      bookingStatus: 'pending',
      rawStatus: 'PENDING',
      pickupAt: '2026-12-28T10:00:00.000Z', // Yesterday
      dropoffAt: '2026-12-30T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(initialOldPending, undefined, { isInitialSync: true, nowIso }), 'added');
    assert.equal(
      store.notifications.filter((n) => n.bookingId === 'pend_init_old' && n.uniqueKey.includes('::pending_immediate::')).length,
      0,
    );
    assert.equal(store.notifications.filter((n) => n.bookingId === 'pend_init_old').length, 0);

    // Also on initial sync, a future pending reservation does NOT emit a false immediate alert (only scheduled reminder)
    const initialFuturePending = makeBooking({
      id: 'pend_init_fut',
      bookingNumber: 'RG-INIT-FUT',
      sourceId: 'INIT-FUT',
      bookingStatus: 'pending',
      rawStatus: 'PENDING',
      pickupAt: '2027-01-10T10:00:00.000Z',
      dropoffAt: '2027-01-15T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(initialFuturePending, undefined, { isInitialSync: true, nowIso }), 'added');
    assert.equal(
      store.notifications.filter((n) => n.bookingId === 'pend_init_fut' && n.uniqueKey.includes('::pending_immediate::')).length,
      0,
    );
    assert.equal(
      store.notifications.filter((n) => n.bookingId === 'pend_init_fut' && n.eventType === 'pending_booking').length,
      1,
    );

    // Scenario 9: Newly created pending reservation with a FUTURE date (incremental sync) -> 1 immediate notification (not duplicated)
    const newFuturePending = makeBooking({
      id: 'pend_new_fut',
      bookingNumber: 'RG-NEW-FUT',
      sourceId: 'NEW-FUT',
      bookingStatus: 'pending',
      rawStatus: 'PENDING',
      pickupAt: '2027-01-12T10:00:00.000Z',
      dropoffAt: '2027-01-18T10:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(newFuturePending, undefined, { isInitialSync: false, nowIso }), 'added');
    const newFutNotifs = store.notifications.filter((n) => n.bookingId === 'pend_new_fut');
    assert.equal(newFutNotifs.length, 1);
    assert.ok(newFutNotifs[0].uniqueKey.includes('::pending_immediate::new::'));

    // Scenario 12: Repeated synchronization -> NO duplicate notification
    assert.equal(upsertBookingFromSource(newFuturePending, undefined, { isInitialSync: false, nowIso }), 'unchanged');
    assert.equal(store.notifications.filter((n) => n.bookingId === 'pend_new_fut').length, 1);

    // Scenario 11: Existing confirmed reservation changing to pending (even with past date) -> 1 immediate notification
    const confirmedBooking = makeBooking({
      id: 'trans_to_pend',
      bookingNumber: 'RG-TRANS-P',
      sourceId: 'TRANS-P',
      bookingStatus: 'confirmed',
      rawStatus: 'CONFIRMED',
      pickupAt: '2026-12-28T10:00:00.000Z', // Past date — exception applies!
      dropoffAt: '2027-01-02T10:00:00.000Z',
      sourceUpdatedAt: '2026-12-30T09:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(confirmedBooking, undefined, { isInitialSync: false, nowIso }), 'added');
    assert.equal(store.notifications.filter((n) => n.bookingId === 'trans_to_pend' && n.uniqueKey.includes('::pending_immediate::')).length, 0);

    const transitionedPending = {
      ...confirmedBooking,
      bookingStatus: 'pending' as const,
      rawStatus: 'PENDING',
      sourceUpdatedAt: '2026-12-30T10:05:00.000Z',
    };
    assert.equal(upsertBookingFromSource(transitionedPending, undefined, { isInitialSync: false, nowIso }), 'updated');
    const transNotifs = store.notifications.filter(
      (n) => n.bookingId === 'trans_to_pend' && n.uniqueKey.includes('::pending_immediate::transition::'),
    );
    assert.equal(transNotifs.length, 1);
    assert.equal(transNotifs[0].cancelledAt, undefined);

    // Repeated sync of the transitioned booking -> NO duplicate notification
    assert.equal(upsertBookingFromSource(transitionedPending, undefined, { isInitialSync: false, nowIso }), 'unchanged');
    assert.equal(
      store.notifications.filter((n) => n.bookingId === 'trans_to_pend' && n.uniqueKey.includes('::pending_immediate::')).length,
      1,
    );
  } finally {
    store.bookings = prevBookings;
    store.customers = prevCustomers;
    store.bookingEvents = prevEvents;
    store.notifications = prevNotifs;
  }
});

test('upsertBookingFromSource preserves مؤكد verbatim as AWAITING_PICKUP and moves to PICKED_UP on مسحوبة', () => {
  const prevBookings = [...store.bookings];
  const prevCustomers = [...store.customers];
  const prevEvents = [...store.bookingEvents];
  const prevNotifs = [...store.notifications];
  try {
    store.bookings = [];
    store.customers = [];
    store.bookingEvents = [];
    store.notifications = [];

    const nowIso = '2026-12-30T09:00:00.000Z';
    const confirmedAr = makeBooking({
      id: 'cf_sync_1',
      bookingNumber: 'RG-CF-SYNC1',
      sourceId: 'CF-SYNC1',
      bookingStatus: 'pending', // even if caller passed stale pending
      rawStatus: 'مؤكد',
      officialStatus: 'مؤكد',
      pickupAt: '2026-12-30T14:00:00.000Z',
      dropoffAt: '2027-01-03T14:00:00.000Z',
      sourceUpdatedAt: '2026-12-30T08:00:00.000Z',
    });

    assert.equal(upsertBookingFromSource(confirmedAr, undefined, { isInitialSync: false, nowIso }), 'added');
    const saved = store.bookings.find((b) => b.id === 'cf_sync_1');
    assert.ok(saved);
    assert.equal(saved.rawStatus, 'مؤكد');
    assert.equal(saved.officialStatus, 'مؤكد');
    assert.equal(saved.bookingStatus, 'confirmed');
    assert.equal(saved.operationalClassification, 'AWAITING_PICKUP');
    assert.equal(
      store.notifications.filter((n) => n.bookingId === 'cf_sync_1' && !n.cancelledAt && n.eventType === 'pickup_due').length,
      1,
    );

    // Repeating same confirmed record is idempotent
    assert.equal(upsertBookingFromSource(confirmedAr, undefined, { isInitialSync: false, nowIso }), 'unchanged');

    // Status transitions to مسحوبة -> moves out of AWAITING_PICKUP into PICKED_UP and cancels pickup reminders
    const withdrawn = {
      ...confirmedAr,
      rawStatus: 'مسحوبة',
      officialStatus: 'مسحوبة',
      sourceUpdatedAt: '2026-12-30T12:00:00.000Z',
    };
    assert.equal(upsertBookingFromSource(withdrawn, undefined, { isInitialSync: false, nowIso }), 'updated');
    const updated = store.bookings.find((b) => b.id === 'cf_sync_1');
    assert.ok(updated);
    assert.equal(updated.rawStatus, 'مسحوبة');
    assert.equal(updated.officialStatus, 'مسحوبة');
    assert.equal(updated.bookingStatus, 'active');
    assert.equal(updated.operationalClassification, 'PICKED_UP');
    assert.equal(
      store.notifications.filter((n) => n.bookingId === 'cf_sync_1' && !n.cancelledAt && n.eventType === 'pickup_due').length,
      0,
    );
  } finally {
    store.bookings = prevBookings;
    store.customers = prevCustomers;
    store.bookingEvents = prevEvents;
    store.notifications = prevNotifs;
  }
});

