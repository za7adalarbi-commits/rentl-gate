import { resolveApiUrl, sanitizePublicApiUrl } from './apiUrl.ts';

declare const __TOP_GUN_API_URL__: string | undefined;

const RUNTIME_API_BASE = sanitizePublicApiUrl(
  typeof __TOP_GUN_API_URL__ === 'string' && __TOP_GUN_API_URL__
    ? __TOP_GUN_API_URL__
    : (import.meta.env?.VITE_API_URL as string | undefined) || '',
);

export function getConfiguredApiBaseUrl(): string {
  return RUNTIME_API_BASE;
}

// In-memory session bearer token (complemented by HttpOnly session cookie; never stored in localStorage)
let memorySessionToken: string | null = null;
let sessionEpoch = 0;

export function getSessionEpoch(): number {
  return sessionEpoch;
}

export function setSessionToken(token: string | null): void {
  const nextToken = token && token.trim() ? token.trim() : null;
  if (nextToken !== memorySessionToken) {
    sessionEpoch++;
    inFlightGetRequests.clear();
  }
  memorySessionToken = nextToken;
}

export function getSessionToken(): string | null {
  return memorySessionToken;
}

export class ApiError extends Error {
  status: number;
  data?: unknown;
  isTimeout?: boolean;
  constructor(message: string, status: number, data?: unknown, isTimeout = false) {
    super(message);
    this.status = status;
    this.data = data;
    this.isTimeout = isTimeout;
  }
}

export interface ClientPerfMetrics {
  requestCount: number;
  dedupHits: number;
  retryCount: number;
  errorCount: number;
  timeoutCount: number;
  notModifiedCount: number;
  slowRequestCount: number;
  avgLatencyMs: number;
}

const TRANSIENT_STATUSES = new Set([408, 502, 503, 504]);
const DEFAULT_GET_TIMEOUT_MS = 15_000;
const DEFAULT_MUTATION_TIMEOUT_MS = 60_000;
const SLOW_REQUEST_THRESHOLD_MS = 500;
const MAX_SAMPLES = 100;

const inFlightGetRequests = new Map<string, Promise<unknown>>();
const latencySamples: number[] = [];

let requestCount = 0;
let dedupHits = 0;
let retryCount = 0;
let errorCount = 0;
let timeoutCount = 0;
let notModifiedCount = 0;
let slowRequestCount = 0;

function recordLatency(ms: number): void {
  const safe = Math.max(0, Math.round(ms));
  if (safe >= SLOW_REQUEST_THRESHOLD_MS) slowRequestCount++;
  latencySamples.push(safe);
  if (latencySamples.length > MAX_SAMPLES) {
    latencySamples.shift();
  }
}

export function getClientPerfMetrics(): ClientPerfMetrics {
  const avg =
    latencySamples.length > 0
      ? Math.round(latencySamples.reduce((a, b) => a + b, 0) / latencySamples.length)
      : 0;
  return {
    requestCount,
    dedupHits,
    retryCount,
    errorCount,
    timeoutCount,
    notModifiedCount,
    slowRequestCount,
    avgLatencyMs: avg,
  };
}

export function resetClientPerfMetrics(): void {
  latencySamples.length = 0;
  requestCount = 0;
  dedupHits = 0;
  retryCount = 0;
  errorCount = 0;
  timeoutCount = 0;
  notModifiedCount = 0;
  slowRequestCount = 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function combineSignals(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

export interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  dedupe?: boolean;
}

export function createIdempotencyKey(prefix = 'op'): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${randomPart}`;
}

async function executeFetchWithRetry<T>(
  targetUrl: string,
  method: string,
  options: ApiRequestOptions,
): Promise<T> {
  const isGet = method === 'GET';
  const maxRetries =
    typeof options.retries === 'number'
      ? Math.max(0, Math.min(3, options.retries))
      : isGet
        ? 2
        : 0;
  const timeoutMs =
    options.timeoutMs ?? (isGet ? DEFAULT_GET_TIMEOUT_MS : DEFAULT_MUTATION_TIMEOUT_MS);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  if (memorySessionToken) {
    headers.Authorization = `Bearer ${memorySessionToken}`;
    headers['X-Session-Token'] = memorySessionToken;
  }

  const startedAt = Date.now();
  requestCount++;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const { signal, cleanup, didTimeout } = combineSignals(options.signal, timeoutMs);
    try {
      const response = await fetch(targetUrl, {
        ...options,
        method,
        headers,
        credentials: options.credentials ?? 'include',
        signal,
      });
      cleanup();

      if (TRANSIENT_STATUSES.has(response.status) && attempt < maxRetries && !options.signal?.aborted) {
        retryCount++;
        await sleep(Math.min(3_000, 350 * Math.pow(2, attempt)));
        continue;
      }

      const isJson = response.headers.get('content-type')?.includes('application/json');
      const payload = isJson ? await response.json() : null;
      recordLatency(Date.now() - startedAt);

      if (!response.ok) {
        errorCount++;
        const msg =
          (payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
            ? payload.error
            : null) || `فشل الطلب (${response.status})`;
        throw new ApiError(msg, response.status, payload);
      }

      return payload as T;
    } catch (err) {
      cleanup();
      if (err instanceof ApiError) {
        throw err;
      }

      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (options.signal?.aborted && !didTimeout()) {
        throw err;
      }

      if (didTimeout()) {
        if (attempt < maxRetries) {
          retryCount++;
          await sleep(Math.min(2_500, 350 * Math.pow(2, attempt)));
          continue;
        }
        timeoutCount++;
        errorCount++;
        recordLatency(Date.now() - startedAt);
        throw new ApiError('انتهت مهلة الاتصال بالخادم. يرجى المحاولة مرة أخرى.', 408, undefined, true);
      }

      if (attempt < maxRetries && !isAbort) {
        retryCount++;
        await sleep(Math.min(2_500, 350 * Math.pow(2, attempt)));
        continue;
      }

      errorCount++;
      recordLatency(Date.now() - startedAt);
      throw err;
    }
  }

  throw new ApiError('تعذر إتمام الطلب بعد عدة محاولات.', 503);
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const targetUrl = resolveApiUrl(path, RUNTIME_API_BASE);
  const canDedupe = method === 'GET' && options.dedupe !== false && !options.signal;

  if (canDedupe) {
    const dedupeKey = `${method}:${targetUrl}:e${sessionEpoch}:${memorySessionToken ? 'auth' : 'anon'}`;
    const existing = inFlightGetRequests.get(dedupeKey);
    if (existing) {
      dedupHits++;
      return existing as Promise<T>;
    }
    const promise = executeFetchWithRetry<T>(targetUrl, method, options).finally(() => {
      inFlightGetRequests.delete(dedupeKey);
    });
    inFlightGetRequests.set(dedupeKey, promise);
    return promise;
  }

  return executeFetchWithRetry<T>(targetUrl, method, options);
}

export async function apiRequestWithEtag<T>(
  path: string,
  etag: string | null,
  options: ApiRequestOptions = {},
): Promise<{ notModified: true; etag: string | null } | { notModified: false; data: T; etag: string | null }> {
  const targetUrl = resolveApiUrl(path, RUNTIME_API_BASE);
  const timeoutMs = options.timeoutMs ?? DEFAULT_GET_TIMEOUT_MS;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (memorySessionToken) {
    headers.Authorization = `Bearer ${memorySessionToken}`;
    headers['X-Session-Token'] = memorySessionToken;
  }
  if (etag) {
    headers['If-None-Match'] = etag;
  }

  const startedAt = Date.now();
  requestCount++;
  const { signal, cleanup, didTimeout } = combineSignals(options.signal, timeoutMs);

  try {
    const response = await fetch(targetUrl, {
      ...options,
      method: 'GET',
      headers,
      credentials: options.credentials ?? 'include',
      signal,
    });
    cleanup();
    recordLatency(Date.now() - startedAt);

    const nextEtag = response.headers.get('etag');
    if (response.status === 304) {
      notModifiedCount++;
      return { notModified: true, etag: nextEtag ?? etag };
    }

    const isJson = response.headers.get('content-type')?.includes('application/json');
    const payload = isJson ? await response.json() : null;

    if (!response.ok) {
      errorCount++;
      const msg =
        (payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
          ? payload.error
          : null) || `فشل الطلب (${response.status})`;
      throw new ApiError(msg, response.status, payload);
    }

    return { notModified: false, data: payload as T, etag: nextEtag };
  } catch (err) {
    cleanup();
    if (err instanceof ApiError) throw err;
    if (didTimeout()) {
      timeoutCount++;
      errorCount++;
      recordLatency(Date.now() - startedAt);
      throw new ApiError('انتهت مهلة الاتصال بالخادم.', 408, undefined, true);
    }
    if (!options.signal?.aborted) {
      errorCount++;
    }
    throw err;
  }
}
