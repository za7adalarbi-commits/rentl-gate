import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  apiRequest,
  apiRequestWithEtag,
  getClientPerfMetrics,
  resetClientPerfMetrics,
} from './api';

test('apiRequest deduplicates identical simultaneous GET requests and tracks dedup hits', async () => {
  resetClientPerfMetrics();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(JSON.stringify({ ok: true, value: 42 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const [r1, r2, r3] = await Promise.all([
      apiRequest<{ ok: boolean; value: number }>('/api/health/ping'),
      apiRequest<{ ok: boolean; value: number }>('/api/health/ping'),
      apiRequest<{ ok: boolean; value: number }>('/api/health/ping'),
    ]);

    assert.equal(calls, 1);
    assert.equal(r1.value, 42);
    assert.equal(r2.value, 42);
    assert.equal(r3.value, 42);

    const metrics = getClientPerfMetrics();
    assert.equal(metrics.requestCount, 1);
    assert.equal(metrics.dedupHits, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiRequest never retries 401 or 403 auth errors', async () => {
  resetClientPerfMetrics();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ error: 'غير مصرح' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    };

    await assert.rejects(
      () => apiRequest('/api/overview'),
      (err: unknown) => err instanceof ApiError && err.status === 401,
    );
    assert.equal(calls, 1);
    assert.equal(getClientPerfMetrics().retryCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiRequest retries transient 503 errors with backoff and succeeds', async () => {
  resetClientPerfMetrics();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: 'busy' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const res = await apiRequest<{ ok: boolean }>('/api/settings', { retries: 2 });
    assert.equal(res.ok, true);
    assert.equal(calls, 2);
    assert.equal(getClientPerfMetrics().retryCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiRequestWithEtag returns notModified on HTTP 304 without parsing JSON', async () => {
  resetClientPerfMetrics();
  const originalFetch = globalThis.fetch;
  let sentIfNoneMatch: string | null = null;
  try {
    globalThis.fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      sentIfNoneMatch = headers.get('if-none-match');
      return new Response(null, {
        status: 304,
        headers: { etag: 'W/"ov-abc123"' },
      });
    };

    const res = await apiRequestWithEtag('/api/overview', 'W/"ov-abc123"');
    assert.equal(sentIfNoneMatch, 'W/"ov-abc123"');
    assert.equal(res.notModified, true);
    assert.equal(getClientPerfMetrics().notModifiedCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
