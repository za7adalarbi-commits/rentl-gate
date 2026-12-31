import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchAllReservationsFromRentalGate,
  fetchCreatedReservationsFromRentalGate,
  probeRentalGateConnection,
  validateRentalGateBaseUrl,
} from './rentalGateClient';

test('validateRentalGateBaseUrl blocks insecure/private hosts and allows HTTPS API', () => {
  assert.equal(validateRentalGateBaseUrl('http://api.rentalgate.net/api').valid, false);
  assert.equal(validateRentalGateBaseUrl('https://localhost/api').valid, false);
  assert.equal(validateRentalGateBaseUrl('https://127.0.0.1/api').valid, false);
  assert.equal(validateRentalGateBaseUrl('https://169.254.169.254/latest').valid, false);
  assert.equal(validateRentalGateBaseUrl('https://10.0.0.5/api').valid, false);
  assert.equal(validateRentalGateBaseUrl('https://192.168.1.10/api').valid, false);
  const ok = validateRentalGateBaseUrl('https://api.rentalgate.net/api///');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalized, 'https://api.rentalgate.net/api');
});

test('probeRentalGateConnection rejects short tokens without calling fetch', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error('fetch should not be called');
  };
  try {
    const res = await probeRentalGateConnection({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'short',
      authScheme: 'Bearer',
    });
    assert.equal(res.success, false);
    assert.equal(res.httpStatus, 401);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('probeRentalGateConnection sends real request for rg_live_ token and respects authScheme', async () => {
  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; headers: Record<string, string> }> = [];
  globalThis.fetch = async (input, init) => {
    captured.push({
      url: String(input),
      headers: (init?.headers as Record<string, string>) ?? {},
    });
    return new Response(JSON.stringify({ content: [], last: true, totalPages: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  };
  try {
    const bearerRes = await probeRentalGateConnection({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'rg_live_real_check_123456',
      authScheme: 'Bearer',
    });
    assert.equal(bearerRes.success, true);
    assert.match(captured[0].url, /\/reservations\/filter\?.*page=0.*size=1.*statuses=CREATED/);
    assert.equal(captured[0].headers.Authorization, 'Bearer rg_live_real_check_123456');

    const apiKeyRes = await probeRentalGateConnection({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'rg_live_real_check_123456',
      authScheme: 'API-Key',
    });
    assert.equal(apiKeyRes.success, true);
    assert.equal(captured[1].headers['X-API-Key'], 'rg_live_real_check_123456');
    assert.equal(captured[1].headers.Authorization, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('probeRentalGateConnection rejects HTML, 401, 403, redirects, and wrong JSON shapes', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response('<html>login</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    assert.equal(
      (await probeRentalGateConnection({ baseUrl: 'https://api.rentalgate.net/api', token: 'rg_live_12345678' })).success,
      false,
    );

    globalThis.fetch = async () =>
      new Response('', { status: 302, headers: { location: 'https://example.com/login' } });
    assert.equal(
      (await probeRentalGateConnection({ baseUrl: 'https://api.rentalgate.net/api', token: 'rg_live_12345678' })).success,
      false,
    );

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'denied' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    const f403 = await probeRentalGateConnection({ baseUrl: 'https://api.rentalgate.net/api', token: 'rg_live_12345678' });
    assert.equal(f403.success, false);
    assert.equal(f403.httpStatus, 403);
    assert.equal(f403.authStatus, 'forbidden');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    assert.equal(
      (await probeRentalGateConnection({ baseUrl: 'https://api.rentalgate.net/api', token: 'rg_live_12345678' })).success,
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchCreatedReservationsFromRentalGate never leaks to fallback host and reports partial page failures', async () => {
  const originalFetch = globalThis.fetch;
  const hosts: string[] = [];
  let pageCall = 0;
  globalThis.fetch = async (input) => {
    hosts.push(new URL(String(input)).host);
    pageCall++;
    if (pageCall === 1) {
      return new Response(
        JSON.stringify({
          content: [{ id: 101, bookingNumber: 'RG-101', status: 'CREATED', customerName: 'Test', customerPhone: '0500000000' }],
          totalPages: 2,
          last: false,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: 'boom' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const res = await fetchCreatedReservationsFromRentalGate({
      baseUrl: 'https://custom-partner.example.com/api',
      token: 'valid_test_token_123',
      authScheme: 'Bearer',
    });
    assert.equal(res.ok, false);
    assert.equal(res.httpStatus, 500);
    assert.equal(hosts.length, 4);
    assert.ok(hosts.every((h) => h === 'custom-partner.example.com'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchAllReservationsFromRentalGate pulls operational statuses plus CREATED and excludes CANCELLED/DECLINED/REJECTED', async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    const parsed = new URL(url);
    const page = Number(parsed.searchParams.get('page'));
    const statuses = parsed.searchParams.get('statuses');
    if (statuses === 'CREATED') {
      return new Response(
        JSON.stringify({
          content: [
            { reservationId: 5, reservationStatus: 'CREATED', clientName: 'يوسف', clientMobile: '+966500000005' },
          ],
          totalPages: 1,
          last: true,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (page === 0) {
      return new Response(
        JSON.stringify({
          content: [
            { reservationId: 1, reservationStatus: 'IN_PROGRESS', clientName: 'أحمد' },
            { reservationId: 2, reservationStatus: 'مسحوبة', clientName: 'خالد' },
          ],
          totalPages: 2,
          last: false,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        content: [
          { reservationId: 3, reservationStatus: 'FINISHED_BY_DRIVER', clientName: 'سعد' },
          { reservationId: 4, reservationStatus: 'DECLINED', clientName: 'فهد' },
          { reservationId: 6, reservationStatus: 'CANCELLED', clientName: 'علي' },
        ],
        totalPages: 2,
        last: true,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const res = await fetchAllReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api/v1',
      token: 'valid_test_token_123',
      pageSize: 2,
    });
    assert.equal(res.ok, true);
    assert.equal(res.pagesFetched, 3);
    assert.equal(res.reservations.length, 4);
    assert.equal(res.skippedCancelledOrRejected, 2);
    assert.deepEqual(
      res.reservations.map((b) => b.bookingStatus),
      ['pending', 'active', 'completed', 'created'],
    );
    const withdrawn = res.reservations.find((b) => b.rawStatus === 'مسحوبة');
    assert.ok(withdrawn);
    assert.equal(withdrawn.officialStatus, 'مسحوبة');
    assert.equal(withdrawn.operationalClassification, 'PICKED_UP');
    assert.equal(withdrawn.pickupExecutionStatus, 'completed');
    assert.equal(urls[0], 'https://api.rentalgate.net/api/v1/reservations/filter?page=0&size=2');
    assert.equal(urls[1], 'https://api.rentalgate.net/api/v1/reservations/filter?page=1&size=2');
    assert.equal(urls[2], 'https://api.rentalgate.net/api/v1/reservations/filter?page=0&size=2&statuses=CREATED');
    assert.equal(urls.some((u) => u.includes('CANCELLED') || u.includes('DECLINED') || u.includes('REJECTED')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchAllReservationsFromRentalGate stops on short page when metadata is missing and guards duplicate pages', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let opCallIdx = 0;
    globalThis.fetch = async (input) => {
      const statuses = new URL(String(input)).searchParams.get('statuses');
      if (statuses === 'CREATED') {
        return new Response(JSON.stringify({ content: [], last: true, totalPages: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      opCallIdx++;
      if (opCallIdx === 1) {
        return new Response(
          JSON.stringify({
            content: [
              { reservationId: 10, reservationStatus: 'IN_PROGRESS' },
              { reservationId: 11, reservationStatus: 'STARTED' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          content: [{ reservationId: 12, reservationStatus: 'FINISHED' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const metaLess = await fetchAllReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_123',
      pageSize: 2,
    });
    assert.equal(metaLess.ok, true);
    assert.equal(metaLess.pagesFetched, 3);
    assert.equal(metaLess.reservations.length, 3);

    let dupCalls = 0;
    globalThis.fetch = async (input) => {
      const statuses = new URL(String(input)).searchParams.get('statuses');
      if (statuses === 'CREATED') {
        return new Response(JSON.stringify({ content: [], last: true, totalPages: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      dupCalls++;
      return new Response(
        JSON.stringify({
          content: [
            { reservationId: 20, reservationStatus: 'IN_PROGRESS' },
            { reservationId: 21, reservationStatus: 'STARTED' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const guarded = await fetchAllReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_123',
      pageSize: 2,
      maxPages: 10,
    });
    assert.equal(guarded.ok, true);
    assert.equal(dupCalls, 2);
    assert.equal(guarded.reservations.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchCreatedReservationsFromRentalGate retries HTTP 429 with Retry-After and stops immediately on HTTP 401', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 429 then 200 should retry once and succeed
    let calls429 = 0;
    globalThis.fetch = async () => {
      calls429++;
      if (calls429 === 1) {
        return new Response(JSON.stringify({ message: 'rate limited' }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '0' },
        });
      }
      return new Response(
        JSON.stringify({
          content: [{ reservationId: 77, reservationStatus: 'CREATED' }],
          totalPages: 1,
          totalElements: 1,
          last: true,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const okAfter429 = await fetchCreatedReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_123',
    });
    assert.equal(okAfter429.ok, true);
    assert.equal(calls429, 2);
    assert.equal(okAfter429.reservations.length, 1);

    // 401 must NOT retry
    let calls401 = 0;
    globalThis.fetch = async () => {
      calls401++;
      return new Response(JSON.stringify({ message: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    };
    const fail401 = await fetchCreatedReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_123',
    });
    assert.equal(fail401.ok, false);
    assert.equal(fail401.httpStatus, 401);
    assert.equal(calls401, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchAllReservationsFromRentalGate flags truncated when totalElements exceeds fetched records or maxPages is hit', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input) => {
      const statuses = new URL(String(input)).searchParams.get('statuses');
      if (statuses === 'CREATED') {
        return new Response(
          JSON.stringify({ content: [], totalPages: 1, totalElements: 0, last: true }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          content: [{ reservationId: 901, reservationStatus: 'STARTED' }],
          totalPages: 5,
          totalElements: 50,
          last: false,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const res = await fetchAllReservationsFromRentalGate({
      baseUrl: 'https://api.rentalgate.net/api',
      token: 'valid_test_token_123',
      pageSize: 1,
      maxPages: 1,
    });
    assert.equal(res.truncated, true);
    assert.equal(res.ok, true);
    assert.ok(Array.isArray(res.warnings) && res.warnings.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

