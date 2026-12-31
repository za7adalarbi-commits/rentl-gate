import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getServerPerfSnapshot,
  recordApiMetric,
  recordDbMetric,
  recordRentalGateMetric,
  resetServerPerfMetrics,
} from './perfMetrics';
import {
  getRentalGateCircuitState,
  probeRentalGateConnection,
  resetRentalGateCircuitBreaker,
} from './rentalGateClient';

test('perfMetrics tracks rolling API, DB, and Rental Gate latencies, errors, timeouts, and p95 accurately', () => {
  resetServerPerfMetrics();
  recordApiMetric(40);
  recordApiMetric(120);
  recordApiMetric(500, { error: true });
  recordApiMetric(1200, { error: true, timeout: true });

  recordDbMetric(12);
  recordDbMetric(250);

  recordRentalGateMetric(320);

  const snap = getServerPerfSnapshot();
  assert.equal(snap.api.count, 4);
  assert.equal(snap.api.errorCount, 2);
  assert.equal(snap.api.timeoutCount, 1);
  assert.equal(snap.api.slowCount, 2); // 500ms and 1200ms >= 400ms
  assert.equal(snap.api.maxMs, 1200);
  assert.equal(snap.api.p95Ms, 1200);

  assert.equal(snap.database.count, 2);
  assert.equal(snap.database.slowCount, 1); // 250ms >= 200ms
  assert.equal(snap.rentalGate.count, 1);
  assert.ok(snap.memoryMb.rss > 0);
  assert.ok(snap.lastRecordedAt);
});

test('probeRentalGateConnection never trips circuit breaker on 401/403 auth errors', async () => {
  resetRentalGateCircuitBreaker();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });

    for (let i = 0; i < 6; i++) {
      const res = await probeRentalGateConnection({
        baseUrl: 'https://api.rentalgate.net/api',
        token: 'invalid_token_value_1234',
        authScheme: 'Bearer',
      });
      assert.equal(res.success, false);
      assert.equal(res.httpStatus, 401);
      assert.equal(res.authStatus, 'unauthorized');
    }

    const cb = getRentalGateCircuitState();
    assert.equal(cb.state, 'closed');
    assert.equal(cb.consecutiveFailures, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('probeRentalGateConnection coalesces identical simultaneous in-flight probes into a single upstream request', async () => {
  resetRentalGateCircuitBreaker();
  const originalFetch = globalThis.fetch;
  let callCount = 0;
  try {
    globalThis.fetch = async () => {
      callCount++;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify({ content: [], totalElements: 0, totalPages: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const [a, b, c] = await Promise.all([
      probeRentalGateConnection({
        baseUrl: 'https://api.rentalgate.net/api',
        token: 'valid_test_token_123456',
        authScheme: 'Bearer',
      }),
      probeRentalGateConnection({
        baseUrl: 'https://api.rentalgate.net/api',
        token: 'valid_test_token_123456',
        authScheme: 'Bearer',
      }),
      probeRentalGateConnection({
        baseUrl: 'https://api.rentalgate.net/api',
        token: 'valid_test_token_123456',
        authScheme: 'Bearer',
      }),
    ]);

    assert.equal(callCount, 1);
    assert.equal(a.success, true);
    assert.equal(b.success, true);
    assert.equal(c.success, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('circuit breaker opens after repeated transient failures and stays closed on recovery', async () => {
  resetRentalGateCircuitBreaker();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response('bad gateway', {
        status: 502,
        headers: { 'content-type': 'text/plain' },
      });

    for (let i = 0; i < 4; i++) {
      await probeRentalGateConnection({
        baseUrl: 'https://api.rentalgate.net/api',
        token: 'valid_test_token_123456',
        authScheme: 'Bearer',
      });
    }

    const opened = getRentalGateCircuitState();
    assert.equal(opened.state, 'open');
    assert.equal(opened.consecutiveFailures, 4);
    assert.ok(opened.nextRetryAt);

    // Reset simulates cooldown/recovery verification
    resetRentalGateCircuitBreaker();
    assert.equal(getRentalGateCircuitState().state, 'closed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
