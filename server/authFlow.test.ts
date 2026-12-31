import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getSessionEpoch, getSessionToken, setSessionToken } from '../src/lib/api.ts';
import { app } from './app.ts';
import { hashPassword } from './crypto.ts';
import { store } from './store.ts';

function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function getSetCookieHeaders(res: Response): string[] {
  if (typeof res.headers.getSetCookie === 'function') {
    return res.headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function extractCookiePair(setCookie: string): string {
  return setCookie.split(';')[0] ?? '';
}

test('auth cookie flow: login sets HttpOnly cookie, persists across refresh via cookie only, supports Bearer, and logout revokes both', async () => {
  const prevLock = store.auth.lockEnforced;
  const prevHash = store.auth.claimedAdminHash;
  const prevPasscode = process.env.ADMIN_PASSCODE;
  const prevCronSecret = process.env.CRON_SECRET;

  delete process.env.ADMIN_PASSCODE;
  process.env.CRON_SECRET = 'cron_test_secret_123456';
  store.auth.claimedAdminHash = hashPassword('CorrectPass!2026');
  store.auth.lockEnforced = true;

  const { server, baseUrl } = await startTestServer();
  try {
    // 1. Unauthenticated status returns 200 with Cache-Control: no-store and authenticated: false
    const statusAnon = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(statusAnon.status, 200);
    assert.equal(statusAnon.headers.get('cache-control'), 'no-store');
    const statusAnonBody = (await statusAnon.json()) as {
      authenticated: boolean;
      lockEnforced: boolean;
      hasAdminPassword: boolean;
    };
    assert.equal(statusAnonBody.authenticated, false);
    assert.equal(statusAnonBody.lockEnforced, true);
    assert.equal(statusAnonBody.hasAdminPassword, true);

    // 2. Unauthenticated protected route returns 401
    const ovAnon = await fetch(`${baseUrl}/api/overview`);
    assert.equal(ovAnon.status, 401);

    // 3. Wrong password returns 401 and sets NO cookie
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'WrongPassword!' }),
    });
    assert.equal(badLogin.status, 401);
    assert.equal(badLogin.headers.get('cache-control'), 'no-store');
    assert.equal(getSetCookieHeaders(badLogin).length, 0);

    // 4. Correct password over plain HTTP sets HttpOnly; Path=/; SameSite=Lax without Domain
    const loginHttp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'CorrectPass!2026' }),
    });
    assert.equal(loginHttp.status, 200);
    assert.equal(loginHttp.headers.get('cache-control'), 'no-store');
    const httpCookies = getSetCookieHeaders(loginHttp);
    assert.equal(httpCookies.length, 1);
    const httpCookieHeader = httpCookies[0];
    assert.match(httpCookieHeader, /^topgun_session=[^;]+;/);
    assert.match(httpCookieHeader, /\bHttpOnly\b/i);
    assert.match(httpCookieHeader, /\bPath=\//i);
    assert.match(httpCookieHeader, /\bSameSite=Lax\b/i);
    assert.doesNotMatch(httpCookieHeader, /\bDomain=/i);

    const loginBody = (await loginHttp.json()) as { ok: boolean; token: string };
    assert.equal(loginBody.ok, true);
    assert.ok(loginBody.token.length >= 16);

    const cookiePair = extractCookiePair(httpCookieHeader);

    // 5. Simulate full page refresh: ONLY Cookie header (no Authorization header)
    const statusWithCookie = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(statusWithCookie.status, 200);
    assert.equal(((await statusWithCookie.json()) as { authenticated: boolean }).authenticated, true);

    const ovWithCookie = await fetch(`${baseUrl}/api/overview`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(ovWithCookie.status, 200);

    // 6. Bearer header alone also works
    const ovWithBearer = await fetch(`${baseUrl}/api/overview`, {
      headers: { Authorization: `Bearer ${loginBody.token}` },
    });
    assert.equal(ovWithBearer.status, 200);

    // 7. Invalid explicit Bearer header must NOT silently fall back to cookie
    const ovWithBadBearer = await fetch(`${baseUrl}/api/overview`, {
      headers: {
        Authorization: 'Bearer invalid_bearer_token_123456',
        Cookie: cookiePair,
      },
    });
    assert.equal(ovWithBadBearer.status, 401);

    // 8. Cron endpoint MUST reject session cookies
    const cronWithCookie = await fetch(`${baseUrl}/api/cron/sync`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(cronWithCookie.status, 401);

    // 9. Logout revokes session and emits expired cookie
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        Authorization: `Bearer ${loginBody.token}`,
      },
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.headers.get('cache-control'), 'no-store');
    const clearCookies = getSetCookieHeaders(logoutRes);
    assert.equal(clearCookies.length, 1);
    assert.match(clearCookies[0], /^topgun_session=;/);
    assert.match(clearCookies[0], /\bMax-Age=0\b/i);
    assert.match(clearCookies[0], /\bHttpOnly\b/i);
    assert.match(clearCookies[0], /\bPath=\//i);

    // 10. Both cookie and Bearer token are invalidated after logout
    const ovAfterLogoutCookie = await fetch(`${baseUrl}/api/overview`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(ovAfterLogoutCookie.status, 401);

    const ovAfterLogoutBearer = await fetch(`${baseUrl}/api/overview`, {
      headers: { Authorization: `Bearer ${loginBody.token}` },
    });
    assert.equal(ovAfterLogoutBearer.status, 401);
  } finally {
    store.auth.lockEnforced = prevLock;
    store.auth.claimedAdminHash = prevHash;
    if (prevPasscode === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevPasscode;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('auth HTTPS proxy headers set Secure; SameSite=None cookie and CORS credentials without wildcard', async () => {
  const prevLock = store.auth.lockEnforced;
  const prevHash = store.auth.claimedAdminHash;
  const prevPasscode = process.env.ADMIN_PASSCODE;

  delete process.env.ADMIN_PASSCODE;
  store.auth.claimedAdminHash = hashPassword('VercelHttps!2026');
  store.auth.lockEnforced = true;

  const { server, baseUrl } = await startTestServer();
  try {
    // HTTPS behind Vercel proxy sets Secure; SameSite=None; HttpOnly; Path=/
    const loginHttps = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'topgun-demo.vercel.app',
        Origin: 'https://topgun-demo.vercel.app',
      },
      body: JSON.stringify({ password: 'VercelHttps!2026' }),
    });
    assert.equal(loginHttps.status, 200);
    assert.equal(loginHttps.headers.get('access-control-allow-origin'), 'https://topgun-demo.vercel.app');
    assert.equal(loginHttps.headers.get('access-control-allow-credentials'), 'true');
    assert.notEqual(loginHttps.headers.get('access-control-allow-origin'), '*');

    const httpsCookie = getSetCookieHeaders(loginHttps)[0] ?? '';
    assert.match(httpsCookie, /\bSecure\b/i);
    assert.match(httpsCookie, /\bSameSite=None\b/i);
    assert.match(httpsCookie, /\bHttpOnly\b/i);
    assert.match(httpsCookie, /\bPath=\//i);
    assert.doesNotMatch(httpsCookie, /\bDomain=/i);

    // CORS preflight allows credentials, X-Request-Id, and Idempotency-Key for same origin
    const preflightAllowed = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'topgun-demo.vercel.app',
        Origin: 'https://topgun-demo.vercel.app',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(preflightAllowed.status, 204);
    assert.equal(preflightAllowed.headers.get('access-control-allow-credentials'), 'true');
    const allowHeaders = preflightAllowed.headers.get('access-control-allow-headers') ?? '';
    assert.match(allowHeaders, /X-Request-Id/i);
    assert.match(allowHeaders, /Idempotency-Key/i);

    // Disallowed origin preflight is rejected with 403 and no credentials header
    const preflightBlocked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'topgun-demo.vercel.app',
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(preflightBlocked.status, 403);
    assert.equal(preflightBlocked.headers.get('access-control-allow-credentials'), null);

    // Logout over HTTPS clears cookie with matching Secure; SameSite=None attributes
    const cookiePair = extractCookiePair(httpsCookie);
    const logoutHttps = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'X-Forwarded-Proto': 'https',
        Cookie: cookiePair,
      },
    });
    assert.equal(logoutHttps.status, 200);
    const clearHttpsCookie = getSetCookieHeaders(logoutHttps)[0] ?? '';
    assert.match(clearHttpsCookie, /\bMax-Age=0\b/i);
    assert.match(clearHttpsCookie, /\bSecure\b/i);
    assert.match(clearHttpsCookie, /\bSameSite=None\b/i);
  } finally {
    store.auth.lockEnforced = prevLock;
    store.auth.claimedAdminHash = prevHash;
    if (prevPasscode === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevPasscode;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('POST /api/auth/claim sets session cookie and enforces lock', async () => {
  const prevLock = store.auth.lockEnforced;
  const prevHash = store.auth.claimedAdminHash;
  const prevPasscode = process.env.ADMIN_PASSCODE;

  delete process.env.ADMIN_PASSCODE;
  store.auth.claimedAdminHash = null;
  store.auth.lockEnforced = false;

  const { server, baseUrl } = await startTestServer();
  try {
    const claimRes = await fetch(`${baseUrl}/api/auth/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'ClaimedPass!2026' }),
    });
    assert.equal(claimRes.status, 200);
    assert.equal(claimRes.headers.get('cache-control'), 'no-store');
    const claimCookie = getSetCookieHeaders(claimRes)[0] ?? '';
    assert.match(claimCookie, /^topgun_session=[^;]+;/);
    assert.match(claimCookie, /\bHttpOnly\b/i);

    const claimBody = (await claimRes.json()) as { ok: boolean; token: string; lockEnforced: boolean };
    assert.equal(claimBody.ok, true);
    assert.equal(claimBody.lockEnforced, true);

    const statusWithCookie = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { Cookie: extractCookiePair(claimCookie) },
    });
    assert.equal(statusWithCookie.status, 200);
    assert.equal(((await statusWithCookie.json()) as { authenticated: boolean }).authenticated, true);
  } finally {
    store.auth.lockEnforced = prevLock;
    store.auth.claimedAdminHash = prevHash;
    if (prevPasscode === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevPasscode;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('client sessionEpoch increments on token changes and trims tokens', () => {
  setSessionToken(null);
  const startEpoch = getSessionEpoch();
  setSessionToken('  tok_example_1234567890  ');
  assert.equal(getSessionToken(), 'tok_example_1234567890');
  assert.equal(getSessionEpoch(), startEpoch + 1);

  // Setting the same token does not bump epoch
  setSessionToken('tok_example_1234567890');
  assert.equal(getSessionEpoch(), startEpoch + 1);

  // Clearing increments epoch
  setSessionToken(null);
  assert.equal(getSessionToken(), null);
  assert.equal(getSessionEpoch(), startEpoch + 2);
});
