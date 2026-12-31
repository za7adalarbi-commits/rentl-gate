import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { Booking } from '../src/types.ts';
import { formatArabicFullDate, getArabicGreeting, toZonedDateKey } from '../src/lib/plainArabic.ts';
import { compareBookings, computeBookingsRevision } from '../src/lib/reservationOrder.ts';
import {
  formatZonedClock,
  formatZonedDateTime,
  getZonedDateParts,
  getZonedPeriodBounds,
  isInZonedWeek,
  isSameZonedMonth,
  isValidTimeZone,
  resolveSafeTimeZone,
  toValidIsoOrNull,
} from '../src/lib/time.ts';
import { app } from './app.ts';
import { encryptSecret } from './crypto.ts';
import {
  fetchAllReservationsFromRentalGate,
  fetchCreatedReservationsFromRentalGate,
  resetRentalGateCircuitBreaker,
} from './rentalGateClient.ts';
import { store } from './store.ts';
import { upsertBookingFromSource } from './syncEngine.ts';

function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function makeTestBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 'rg_res_test_1',
    bookingNumber: 'RG-ERR-100',
    sourceId: 'ERR-100',
    customerId: 'cust_err_1',
    customerName: 'عميل اختبار',
    customerPhone: '+966500001122',
    bookingStatus: 'active',
    rawStatus: 'STARTED',
    pickupExecutionStatus: 'completed',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt: '2026-12-25T10:00:00.000Z',
    pickupAt: '2026-12-26T10:00:00.000Z',
    dropoffAt: '2026-12-30T10:00:00.000Z',
    sourceUpdatedAt: '2026-12-26T12:00:00.000Z',
    dataFingerprint: 'fp_err_1',
    ...overrides,
  };
}

test('time, plainArabic, and reservationOrder helpers never throw on Invalid Date or invalid timezone', () => {
  const invalid = new Date('invalid');
  assert.equal(isValidTimeZone('Asia/Riyadh'), true);
  assert.equal(isValidTimeZone('Invalid/Zone'), false);
  assert.equal(isValidTimeZone(''), false);
  assert.equal(resolveSafeTimeZone('Bad/TZ'), 'Asia/Riyadh');
  assert.equal(toValidIsoOrNull(''), null);
  assert.equal(toValidIsoOrNull('not-a-date'), null);
  assert.equal(toValidIsoOrNull('2026-12-30T10:00:00Z'), '2026-12-30T10:00:00.000Z');

  assert.equal(toZonedDateKey(invalid, 'Invalid/Zone'), '');
  assert.equal(toZonedDateKey(new Date('2026-12-30T10:00:00Z'), 'Invalid/Zone'), '2026-12-30');
  assert.equal(getArabicGreeting(invalid, 'Invalid/Zone'), 'أهلاً بك');
  assert.equal(formatArabicFullDate(invalid, 'Invalid/Zone'), '—');
  assert.equal(formatZonedClock(invalid, 'Invalid/Zone').time, '--:--:--');
  assert.equal(formatZonedDateTime('', 'Invalid/Zone'), '—');
  assert.equal(formatZonedDateTime('bad', 'Invalid/Zone'), '—');
  assert.deepEqual(getZonedDateParts(invalid, 'Invalid/Zone'), { year: 1970, month: 1, day: 1, weekday: 4 });
  assert.equal(typeof getZonedPeriodBounds(invalid, 'Invalid/Zone').dayStartMs, 'number');
  assert.equal(isSameZonedMonth('', invalid, 'Invalid/Zone'), false);
  assert.equal(isInZonedWeek('2026-12-30T10:00:00Z', invalid, 'Invalid/Zone'), false);

  const sparseA = makeTestBooking({ id: 'a', bookingNumber: undefined as unknown as string, customerName: undefined as unknown as string, sourceUpdatedAt: undefined as unknown as string });
  const sparseB = makeTestBooking({ id: 'b', bookingNumber: 'RG-2', customerName: 'B' });
  assert.equal(typeof compareBookings(sparseA, sparseB, 'bookingNumber'), 'number');
  assert.equal(typeof compareBookings(sparseA, sparseB, 'customerName'), 'number');
  assert.match(computeBookingsRevision([sparseA, sparseB]), /^v_2_/);
});

test('upsertBookingFromSource ignores missing keys and preserves valid timestamps when incoming dates are empty', () => {
  const prevBookings = [...store.bookings];
  const prevCustomers = [...store.customers];
  const prevEvents = [...store.bookingEvents];
  const prevNotifs = [...store.notifications];
  try {
    store.bookings = [];
    store.customers = [];
    store.bookingEvents = [];
    store.notifications = [];

    // Missing both bookingNumber and sourceId -> safely ignored
    const broken = makeTestBooking({
      id: 'broken_1',
      bookingNumber: '' as string,
      sourceId: '' as string,
    });
    assert.equal(upsertBookingFromSource(broken), 'unchanged');
    assert.equal(store.bookings.length, 0);

    // Insert valid booking
    const valid = makeTestBooking({
      id: 'keep_ts_1',
      bookingNumber: 'RG-KEEP-1',
      sourceId: 'KEEP-1',
      createdAt: '2026-12-20T08:00:00.000Z',
      pickupAt: '2026-12-21T08:00:00.000Z',
      dropoffAt: '2026-12-25T08:00:00.000Z',
      sourceUpdatedAt: '2026-12-20T09:00:00.000Z',
    });
    assert.equal(upsertBookingFromSource(valid), 'added');

    // Update arrives with newer sourceUpdatedAt but empty date fields
    const partial = makeTestBooking({
      id: 'keep_ts_1',
      bookingNumber: 'RG-KEEP-1',
      sourceId: 'KEEP-1',
      createdAt: '',
      pickupAt: '',
      dropoffAt: '',
      sourceUpdatedAt: '2026-12-28T09:00:00.000Z',
      notes: 'updated note',
    });
    assert.equal(upsertBookingFromSource(partial), 'updated');
    assert.equal(store.bookings[0].createdAt, '2026-12-20T08:00:00.000Z');
    assert.equal(store.bookings[0].pickupAt, '2026-12-21T08:00:00.000Z');
    assert.equal(store.bookings[0].dropoffAt, '2026-12-25T08:00:00.000Z');
    assert.equal(store.bookings[0].notes, 'updated note');
  } finally {
    store.bookings = prevBookings;
    store.customers = prevCustomers;
    store.bookingEvents = prevEvents;
    store.notifications = prevNotifs;
  }
});

test('fetchAllReservationsFromRentalGate preserves operational pass when CREATED pass fails with 500 or 404', async () => {
  const originalFetch = globalThis.fetch;
  resetRentalGateCircuitBreaker();
  try {
    globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get('statuses') === 'CREATED') {
        return new Response(JSON.stringify({ message: 'internal error' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          content: [{ reservationId: 501, reservationStatus: 'STARTED', clientName: 'سالم' }],
          totalPages: 1,
          totalElements: 1,
          last: true,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const res = await fetchAllReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_12345',
    });
    assert.equal(res.ok, true);
    assert.equal(res.truncated, true);
    assert.equal(res.reservations.length, 1);
    assert.equal(res.reservations[0].sourceId, '501');
    assert.ok(res.warnings && res.warnings.length > 0);
    assert.equal(res.passSummaries?.find((p) => p.label === 'CREATED')?.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
    resetRentalGateCircuitBreaker();
  }
});

test('fetchCreatedReservationsFromRentalGate classifies 404 and malformed JSON distinctly', async () => {
  const originalFetch = globalThis.fetch;
  resetRentalGateCircuitBreaker();
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    const res404 = await fetchCreatedReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_12345',
    });
    assert.equal(res404.ok, false);
    assert.equal(res404.httpStatus, 404);
    assert.equal(res404.errorKind, 'not_found');

    globalThis.fetch = async () =>
      new Response('{corrupt-json', {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    const resBadJson = await fetchCreatedReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_12345',
    });
    assert.equal(resBadJson.ok, false);
    assert.equal(resBadJson.errorKind, 'invalid_response');
  } finally {
    globalThis.fetch = originalFetch;
    resetRentalGateCircuitBreaker();
  }
});

test('API routes return valid JSON with no HTTP 500 on sparse dates, bad timezones, bad params, malformed JSON, and upstream failures', async () => {
  const prevLock = store.auth.lockEnforced;
  const prevTz = store.settings.schedule.primaryTimezone;
  const prevBookings = [...store.bookings];
  const prevCred = store.encryptedCredential;
  const prevIntegration = { ...store.integration };
  const prevSyncJobs = [...store.syncJobs];
  const originalFetch = globalThis.fetch;
  resetRentalGateCircuitBreaker();

  const { server, baseUrl } = await startTestServer();
  try {
    store.auth.lockEnforced = false;
    store.settings.schedule.primaryTimezone = 'Invalid/Timezone';
    store.bookings = [
      makeTestBooking({
        id: 'created_sparse_1',
        bookingNumber: 'RG-CR-SPARSE',
        sourceId: 'CR-SPARSE',
        bookingStatus: 'created',
        rawStatus: 'CREATED',
        officialStatus: 'CREATED',
        createdAt: '',
        pickupAt: '',
        dropoffAt: '',
        sourceUpdatedAt: '',
      }),
      makeTestBooking({
        id: 'ext_bad_dropoff',
        bookingNumber: 'RG-EXT-BAD',
        sourceId: 'EXT-BAD',
        bookingStatus: 'active',
        rawStatus: 'STARTED',
        dropoffAt: '',
        extensions: [
          {
            id: 'ext_p_bad',
            extendedAt: '2026-12-28T10:00:00.000Z',
            previousDropoffAt: '2026-12-28T10:00:00.000Z',
            newDropoffAt: '2026-12-28T10:00:00.000Z',
            durationHours: 24,
            status: 'pending',
            source: 'operator_local',
            recordedAt: '2026-12-28T10:00:00.000Z',
          },
        ],
      }),
    ];

    // 1. Overview with invalid timezone
    const overviewRes = await fetch(`${baseUrl}/api/overview`);
    assert.equal(overviewRes.status, 200);
    assert.ok(overviewRes.headers.get('x-request-id'));
    const overview = (await overviewRes.json()) as { chartDays: unknown[] };
    assert.equal(overview.chartDays.length, 7);

    // 2. Created reservations with empty dates and non-numeric page/pageSize
    const createdRes = await fetch(`${baseUrl}/api/reservations/created?page=abc&pageSize=xyz`);
    assert.equal(createdRes.status, 200);
    const created = (await createdRes.json()) as { page: number; pageSize: number; items: unknown[] };
    assert.equal(created.page, 1);
    assert.equal(created.pageSize, 25);
    assert.equal(created.items.length, 1);

    // 3. Bookings with non-numeric page & invalid timezone
    const bookingsRes = await fetch(`${baseUrl}/api/bookings?page=nan&pageSize=bad`);
    assert.equal(bookingsRes.status, 200);
    const bookingsBody = (await bookingsRes.json()) as { page: number; items: unknown[] };
    assert.equal(bookingsBody.page, 1);
    assert.equal(bookingsBody.items.length, 2);

    // 4. PATCH extendHours on booking with empty dropoffAt -> 400 (never 500)
    const patchRes = await fetch(`${baseUrl}/api/bookings/ext_bad_dropoff`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ extendHours: 24 }),
    });
    assert.equal(patchRes.status, 400);
    const patchBody = (await patchRes.json()) as { errorCode?: string };
    assert.equal(patchBody.errorCode, 'INVALID_CURRENT_DROPOFF');

    // 5. Resolve extension with malformed confirmedDate -> 400 (never 500)
    const resolveRes = await fetch(`${baseUrl}/api/bookings/ext_bad_dropoff/extensions/ext_p_bad/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'confirm', confirmedDate: 'not-a-date' }),
    });
    assert.equal(resolveRes.status, 400);
    const resolveBody = (await resolveRes.json()) as { errorCode?: string };
    assert.equal(resolveBody.errorCode, 'INVALID_CONFIRMED_DATE');

    // 6. PUT /api/settings rejects invalid timezone with 400
    const badTzRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schedule: { primaryTimezone: 'Not/A_Zone' } }),
    });
    assert.equal(badTzRes.status, 400);
    const badTzBody = (await badTzRes.json()) as { errorCode?: string };
    assert.equal(badTzBody.errorCode, 'INVALID_TIMEZONE');

    // 7. Malformed JSON body -> 400 with requestId
    const badJsonRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as { errorCode?: string; requestId?: string };
    assert.equal(badJsonBody.errorCode, 'INVALID_JSON');
    assert.ok(badJsonBody.requestId);

    // 8. Unknown /api route -> 404 JSON
    const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    const notFoundBody = (await notFoundRes.json()) as { errorCode?: string };
    assert.equal(notFoundBody.errorCode, 'NOT_FOUND');

    // 9. Core read routes return 200
    for (const path of ['/api/health/ping', '/api/health', '/api/notifications', '/api/customers', '/api/filters', '/api/data-quality/duplicates']) {
      const r = await fetch(`${baseUrl}${path}`);
      assert.equal(r.status, 200, `${path} should return 200`);
    }

    // 10. Upstream Rental Gate 404 & empty sync preserve local data without 500
    store.settings.schedule.primaryTimezone = 'Asia/Riyadh';
    store.integration.baseUrl = 'https://api.rentalgate.net/api';
    store.integration.hasToken = true;
    store.encryptedCredential = encryptSecret('rg_live_test_token_123456');

    globalThis.fetch = async (input) => {
      if (String(input).startsWith(baseUrl)) {
        return originalFetch(input);
      }
      return new Response(JSON.stringify({ message: 'missing' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    };

    const sync404 = await originalFetch(`${baseUrl}/api/bookings/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'all' }),
    });
    assert.equal(sync404.status, 404);
    const sync404Body = (await sync404.json()) as { errorCode?: string };
    assert.equal(sync404Body.errorCode, 'UPSTREAM_NOT_FOUND');
    assert.equal(store.bookings.length, 2);

    // Empty upstream response must never delete existing local records
    globalThis.fetch = async (input) => {
      if (String(input).startsWith(baseUrl)) {
        return originalFetch(input);
      }
      return new Response(JSON.stringify({ content: [], totalPages: 1, totalElements: 0, last: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const syncEmpty = await originalFetch(`${baseUrl}/api/bookings/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'all' }),
    });
    assert.equal(syncEmpty.status, 200);
    assert.equal(store.bookings.length, 2);
    assert.equal(store.bookings.every((b) => !b.missingFromSourceAt), true);
  } finally {
    globalThis.fetch = originalFetch;
    resetRentalGateCircuitBreaker();
    store.auth.lockEnforced = prevLock;
    store.settings.schedule.primaryTimezone = prevTz;
    store.bookings = prevBookings;
    store.encryptedCredential = prevCred;
    store.integration = prevIntegration;
    store.syncJobs = prevSyncJobs;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
