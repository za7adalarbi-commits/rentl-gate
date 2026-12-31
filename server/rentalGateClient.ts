import type { Booking, ConnectionTestResult } from '../src/types.ts';
import {
  buildCreatedReservationsApiUrl,
  buildReservationsFilterApiUrl,
  CREATED_RAW_STATUS,
  CREATED_RESERVATIONS_SOURCE_URL,
  deduplicateReservationsByBookingId,
  extractRawReservationStatus,
  extractReservationRecordsPayload,
  normalizeRentalGateAnyReservation,
  normalizeRentalGateReservation,
} from '../src/lib/createdReservations.ts';
import { isCancelledOrRejectedRawStatus } from '../src/lib/bookingRules.ts';
import { logger } from './logger.ts';
import { recordRentalGateMetric } from './perfMetrics.ts';

export type CircuitBreakerState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerSnapshot {
  state: CircuitBreakerState;
  consecutiveFailures: number;
  openedAt: string | null;
  nextRetryAt: string | null;
  lastError: string | null;
}

const CIRCUIT_FAILURE_THRESHOLD = 4;
const CIRCUIT_OPEN_DURATION_MS = 30_000;

class RentalGateCircuitBreaker {
  private state: CircuitBreakerState = 'closed';
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;
  private lastError: string | null = null;

  canExecute(nowMs = Date.now()): { allowed: boolean; snapshot: CircuitBreakerSnapshot } {
    if (this.state === 'open' && this.openedAtMs !== null) {
      if (nowMs - this.openedAtMs >= CIRCUIT_OPEN_DURATION_MS) {
        this.state = 'half_open';
        return { allowed: true, snapshot: this.snapshot(nowMs) };
      }
      return { allowed: false, snapshot: this.snapshot(nowMs) };
    }
    return { allowed: true, snapshot: this.snapshot(nowMs) };
  }

  recordSuccess(): void {
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.lastError = null;
  }

  recordTransientFailure(reason: string, nowMs = Date.now()): void {
    this.consecutiveFailures++;
    this.lastError = reason;
    if (this.state === 'half_open' || this.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      this.state = 'open';
      this.openedAtMs = nowMs;
    }
  }

  snapshot(nowMs = Date.now()): CircuitBreakerSnapshot {
    const nextRetryMs =
      this.state === 'open' && this.openedAtMs !== null
        ? Math.max(nowMs, this.openedAtMs + CIRCUIT_OPEN_DURATION_MS)
        : null;
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAtMs !== null ? new Date(this.openedAtMs).toISOString() : null,
      nextRetryAt: nextRetryMs !== null ? new Date(nextRetryMs).toISOString() : null,
      lastError: this.lastError,
    };
  }

  reset(): void {
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.lastError = null;
  }
}

const circuitBreaker = new RentalGateCircuitBreaker();
const inFlightProbes = new Map<string, Promise<ConnectionTestResult>>();

export function getRentalGateCircuitState(): CircuitBreakerSnapshot {
  return circuitBreaker.snapshot();
}

export function resetRentalGateCircuitBreaker(): void {
  circuitBreaker.reset();
}

const BLOCKED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '169.254.169.254',
  'metadata.google.internal',
]);

/**
 * Validates outbound Rental Gate Base URL to strictly prevent SSRF against internal/private addresses.
 */
export function validateRentalGateBaseUrl(rawUrl: string): { valid: boolean; normalized?: string; error?: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') {
      return { valid: false, error: 'يجب استخدام بروتوكول HTTPS الآمن فقط.' };
    }
    const rawHost = parsed.hostname.toLowerCase();
    const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    const isBlockedIpv6 =
      host === '::1' ||
      host === '::' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:') ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:192.168.') ||
      host.startsWith('::ffff:169.254.') ||
      /^::ffff:172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.startsWith('::ffff:7f');
    const isNumericOnlyHost = /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host);

    if (
      BLOCKED_HOSTS.has(host) ||
      isBlockedIpv6 ||
      isNumericOnlyHost ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^127\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^0\./.test(host)
    ) {
      return { valid: false, error: 'عنوان الخادم غير مسموح به أمنياً (نطاق داخلي أو محجوب).' };
    }
    const normalized = parsed.toString().replace(/\/+$/, '');
    return { valid: true, normalized };
  } catch {
    return { valid: false, error: 'صيغة رابط API غير صالحة.' };
  }
}

export interface ProbeOptions {
  baseUrl: string;
  token: string;
  authScheme?: 'Bearer' | 'API-Key' | 'Unknown';
  timeoutMs?: number;
}

function buildAuthHeader(
  token: string,
  scheme: 'Bearer' | 'API-Key' | 'Unknown' | undefined,
): Record<string, string> {
  if (scheme === 'API-Key') {
    return { 'X-API-Key': token };
  }
  return { Authorization: `Bearer ${token}` };
}

function isJsonContentType(headerValue: string | null): boolean {
  if (!headerValue) return false;
  const lower = headerValue.toLowerCase();
  return lower.includes('application/json') || lower.includes('+json');
}

/**
 * Executes a real server-side connectivity and authentication probe against the documented
 * Rental Gate reservations filter endpoint. Never fakes success and never leaks raw tokens.
 */
export async function probeRentalGateConnection(options: ProbeOptions): Promise<ConnectionTestResult> {
  const testedAt = new Date().toISOString();
  const validation = validateRentalGateBaseUrl(options.baseUrl);
  if (!validation.valid || !validation.normalized) {
    return {
      success: false,
      httpStatus: 0,
      latencyMs: 0,
      authStatus: 'unreachable',
      testedAt,
      failureReason: validation.error ?? 'رابط API غير صالح',
      endpointTested: options.baseUrl,
      note: 'لم يتم تنفيذ الاتصال بسبب عدم صلاحية الرابط.',
    };
  }

  const trimmedToken = options.token.trim();
  if (!trimmedToken || trimmedToken.length < 8) {
    return {
      success: false,
      httpStatus: 401,
      latencyMs: 1,
      authStatus: 'unauthorized',
      testedAt,
      failureReason: 'التوكن غير صالح أو قصير جداً (الحد الأدنى 8 أحرف).',
      endpointTested: validation.normalized,
      note: 'تم رفض التوكن قبل الإرسال للحفاظ على أمان التكامل.',
    };
  }

  // Probe the exact documented Rental Gate endpoint so Test Connection matches real Sync behavior.
  const probeUrl = buildCreatedReservationsApiUrl(validation.normalized, 0, 1);
  const probeCheck = validateRentalGateBaseUrl(probeUrl);
  if (!probeCheck.valid || !probeCheck.normalized) {
    return {
      success: false,
      httpStatus: 0,
      latencyMs: 0,
      authStatus: 'unreachable',
      testedAt,
      failureReason: probeCheck.error ?? 'رابط نقطة النهاية غير صالح.',
      endpointTested: probeUrl,
      note: 'لم يتم إرسال الطلب بسبب قيود الأمان.',
    };
  }

  const targetProbeUrl = probeCheck.normalized;
  const probeKey = `${targetProbeUrl}::${options.authScheme ?? 'Bearer'}`;
  const existingProbe = inFlightProbes.get(probeKey);
  if (existingProbe) {
    return existingProbe;
  }

  const runProbe = async (): Promise<ConnectionTestResult> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
    const start = Date.now();

    try {
      const response = await fetch(targetProbeUrl, {
        method: 'GET',
        headers: {
          ...buildAuthHeader(trimmedToken, options.authScheme),
          Accept: 'application/json',
          Connection: 'keep-alive',
          'User-Agent': 'TOP-GUN-Operations/1.0',
        },
        redirect: 'manual',
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, Date.now() - start);
      const contentType = response.headers.get('content-type');
      const isTransient = TRANSIENT_HTTP_STATUSES.has(response.status);
      recordRentalGateMetric(latencyMs, { error: !response.ok });
      if (isTransient) {
        circuitBreaker.recordTransientFailure(`HTTP ${response.status}`);
      } else if (response.ok) {
        circuitBreaker.recordSuccess();
      }

      if (response.status === 401) {
        return {
          success: false,
          httpStatus: 401,
          latencyMs,
          authStatus: 'unauthorized',
          testedAt,
          failureReason: '401 Unauthorized — التوكن مرفوض أو منتهي الصلاحية من خادم Rental Gate.',
          endpointTested: targetProbeUrl,
          note: 'يرجى تحديث التوكن من لوحة Rental Gate ثم إعادة الاختبار.',
        };
      }

      if (response.status === 403) {
        return {
          success: false,
          httpStatus: 403,
          latencyMs,
          authStatus: 'forbidden',
          testedAt,
          failureReason: '403 Forbidden — التوكن لا يملك صلاحية قراءة الحجوزات.',
          endpointTested: targetProbeUrl,
          note: 'تأكد من صلاحيات التوكن وآلية المصادقة (Bearer / API-Key).',
        };
      }

      if (response.status >= 300 && response.status < 400) {
        return {
          success: false,
          httpStatus: response.status,
          latencyMs,
          authStatus: 'unauthorized',
          testedAt,
          failureReason: 'أعاد الخادم تحويلاً إلى صفحة أخرى بدلاً من بيانات JSON.',
          endpointTested: targetProbeUrl,
          note: 'تحقق من رابط API الرسمي وصحة التوكن المدخل.',
        };
      }

      if (!response.ok) {
        return {
          success: false,
          httpStatus: response.status,
          latencyMs,
          authStatus: 'unreachable',
          testedAt,
          failureReason: `استجابة غير متوقعة من الخادم (HTTP ${response.status}).`,
          endpointTested: targetProbeUrl,
          note: 'تحقق من مسار API الرسمي وصلاحيات التوكن.',
        };
      }

      if (!isJsonContentType(contentType)) {
        return {
          success: false,
          httpStatus: response.status,
          latencyMs,
          authStatus: 'unreachable',
          testedAt,
          failureReason: 'أعاد الخادم صفحة ويب (HTML) بدلاً من استجابة JSON.',
          endpointTested: targetProbeUrl,
          note: 'تأكد من إدخال رابط API الصحيح وليس رابط لوحة التحكم.',
        };
      }

      const payload: unknown = await response.json().catch(() => null);
      const extracted = extractReservationRecordsPayload(payload);
      if (!extracted) {
        return {
          success: false,
          httpStatus: response.status,
          latencyMs,
          authStatus: 'unreachable',
          testedAt,
          failureReason: 'اتصل الخادم لكن صيغة JSON لا تطابق استجابة الحجوزات المتوقعة.',
          endpointTested: targetProbeUrl,
          note: 'تأكد من أن الرابط يشير إلى Rental Gate API الرسمي.',
        };
      }

      return {
        success: true,
        httpStatus: response.status,
        latencyMs,
        authStatus: 'authenticated',
        testedAt,
        lastSuccessfulConnectionAt: testedAt,
        endpointTested: targetProbeUrl,
        note: 'نجح الاتصال والمصادقة والتحقق الفعلي من نقطة نهاية الحجوزات (JSON).',
      };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - start);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const reason = isAbort
        ? 'انتهت مهلة الاتصال بخادم Rental Gate API.'
        : 'تعذر الوصول الشبكي إلى خادم Rental Gate. تحقق من الرابط واتصال الشبكة.';
      recordRentalGateMetric(latencyMs, { error: true, timeout: isAbort });
      circuitBreaker.recordTransientFailure(isAbort ? 'timeout' : 'network_error');
      return {
        success: false,
        httpStatus: 0,
        latencyMs,
        authStatus: 'network_error',
        testedAt,
        failureReason: reason,
        endpointTested: targetProbeUrl,
        note: 'لم يتم استبدال التوكن أو تعديل البيانات المحلية.',
      };
    } finally {
      clearTimeout(timeout);
    }
  };

  const probePromise = runProbe().finally(() => {
    inFlightProbes.delete(probeKey);
  });
  inFlightProbes.set(probeKey, probePromise);
  return probePromise;
}

export interface FetchCreatedReservationsOptions {
  baseUrl: string;
  token: string;
  authScheme?: 'Bearer' | 'API-Key' | 'Unknown';
  timeoutMs?: number;
}

export interface ReservationPassSummary {
  label: string;
  statuses?: string[];
  fetchedCount: number;
  apiTotalElements?: number;
  pagesFetched: number;
  truncated: boolean;
  ok: boolean;
}

export interface FetchCreatedReservationsResult {
  ok: boolean;
  sourceUrl: string;
  endpointUsed: string;
  httpStatus: number;
  latencyMs: number;
  fetchedAt: string;
  pagesFetched: number;
  totalElementsExpected?: number;
  countSource?: 'api_verified' | 'local_calculated' | 'incomplete';
  passSummaries?: ReservationPassSummary[];
  truncated?: boolean;
  warnings?: string[];
  reservations: Booking[];
  skippedNonCreated: number;
  skippedInvalid: number;
  skippedCancelledOrRejected?: number;
  errorKind?:
    | 'auth_required'
    | 'forbidden'
    | 'not_found'
    | 'rate_limited'
    | 'server_error'
    | 'timeout'
    | 'html_login_page'
    | 'invalid_response'
    | 'network_error'
    | 'ssrf_blocked'
    | 'http_error';
  error?: string;
  hint?: string;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function parseRetryAfterMs(headerVal: string | null, attempt: number): number {
  const fallback = Math.min(8_000, 500 * Math.pow(2, attempt));
  if (!headerVal) return fallback;
  const trimmed = headerVal.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(10_000, Math.max(200, asSeconds * 1000));
  }
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) {
    return Math.min(10_000, Math.max(200, asDate - Date.now()));
  }
  return fallback;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface InternalFetchOptions extends FetchCreatedReservationsOptions {
  statuses?: string[];
  strictCreatedOnly: boolean;
  pageSize: number;
  maxPages: number;
  maxRetries?: number;
  maxDurationMs?: number;
}

async function fetchReservationsFromRentalGate(
  options: InternalFetchOptions,
): Promise<FetchCreatedReservationsResult> {
  const fetchedAt = new Date().toISOString();
  const baseValidation = validateRentalGateBaseUrl(options.baseUrl);
  const configuredSourceUrl = buildReservationsFilterApiUrl(
    options.baseUrl,
    0,
    options.pageSize,
    options.statuses,
  );
  if (!baseValidation.valid || !baseValidation.normalized) {
    return {
      ok: false,
      sourceUrl: options.strictCreatedOnly ? CREATED_RESERVATIONS_SOURCE_URL : configuredSourceUrl,
      endpointUsed: options.baseUrl,
      httpStatus: 0,
      latencyMs: 0,
      fetchedAt,
      pagesFetched: 0,
      reservations: [],
      skippedNonCreated: 0,
      skippedInvalid: 0,
      errorKind: 'ssrf_blocked',
      error: baseValidation.error ?? 'رابط مصدر RentalGate غير مسموح به أمنياً.',
    };
  }

  const trimmedToken = options.token.trim();
  if (!trimmedToken || trimmedToken.length < 8) {
    return {
      ok: false,
      sourceUrl: options.strictCreatedOnly ? CREATED_RESERVATIONS_SOURCE_URL : configuredSourceUrl,
      endpointUsed: baseValidation.normalized,
      httpStatus: 401,
      latencyMs: 1,
      fetchedAt,
      pagesFetched: 0,
      reservations: [],
      skippedNonCreated: 0,
      skippedInvalid: 0,
      errorKind: 'auth_required',
      error: 'لا يوجد توكن مصادقة صالح محفوظ لتكامل RentalGate.',
      hint: 'أضف توكن Rental Gate من الإعدادات ← تكامل Rental Gate ثم أعد المحاولة.',
    };
  }

  const firstPageUrl = buildReservationsFilterApiUrl(
    baseValidation.normalized,
    0,
    options.pageSize,
    options.statuses,
  );
  const sourceUrl = options.strictCreatedOnly ? CREATED_RESERVATIONS_SOURCE_URL : firstPageUrl;
  const start = Date.now();
  const allNormalized: Booking[] = [];
  const seenBookingKeys = new Set<string>();
  const warnings: string[] = [];
  let skippedNonCreated = 0;
  let skippedInvalid = 0;
  let skippedCancelledOrRejected = 0;
  let firstHttpStatus = 200;
  let pagesFetched = 0;
  let totalElementsExpected: number | undefined;
  let truncated = false;
  const maxRetries = Math.max(0, Math.min(4, options.maxRetries ?? 2));
  const circuitCheck = circuitBreaker.canExecute();
  if (!circuitCheck.allowed) {
    return {
      ok: false,
      sourceUrl,
      endpointUsed: firstPageUrl,
      httpStatus: 503,
      latencyMs: 0,
      fetchedAt,
      pagesFetched: 0,
      reservations: [],
      skippedNonCreated: 0,
      skippedInvalid: 0,
      errorKind: 'network_error',
      error: 'تم تعليق الاتصال مؤقتاً بـ RentalGate لحماية النظام بعد عدة إخفاقات متتالية (Circuit Breaker).',
      hint: `سيتم السماح بإعادة المحاولة تلقائياً بعد ${circuitCheck.snapshot.nextRetryAt ?? 'ثوانٍ قليلة'}. البيانات المحفوظة محلياً لا تزال متاحة بالكامل.`,
    };
  }

  for (let pageIdx = 0; pageIdx < options.maxPages; pageIdx++) {
    if (
      typeof options.maxDurationMs === 'number' &&
      options.maxDurationMs > 0 &&
      Date.now() - start >= options.maxDurationMs
    ) {
      truncated = true;
      warnings.push(
        `توقف السحب مؤقتاً قبل انتهاء مهلة التشغيل (${Math.round(options.maxDurationMs / 1000)}ث) لحفظ السجلات التي تم سحبها (${allNormalized.length}).`,
      );
      break;
    }
    const pageUrl = buildReservationsFilterApiUrl(
      baseValidation.normalized,
      pageIdx,
      options.pageSize,
      options.statuses,
    );
    const pageCheck = validateRentalGateBaseUrl(pageUrl);
    if (!pageCheck.valid || !pageCheck.normalized) {
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageUrl,
        httpStatus: 0,
        latencyMs: Math.max(1, Date.now() - start),
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'ssrf_blocked',
        error: pageCheck.error ?? 'رابط الصفحة غير مسموح به أمنياً.',
      };
    }

    let response: Response | null = null;
    let lastFetchErr: unknown = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const safeTimeoutMs =
        typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
          ? Math.min(60_000, Math.max(1_000, options.timeoutMs))
          : 15_000;
      const timeout = setTimeout(() => controller.abort(), safeTimeoutMs);
      const reqStart = Date.now();
      try {
        const res = await fetch(pageCheck.normalized, {
          method: 'GET',
          headers: {
            ...buildAuthHeader(trimmedToken, options.authScheme),
            Accept: 'application/json',
            Connection: 'keep-alive',
            'User-Agent': 'TOP-GUN-Operations/1.0',
          },
          redirect: 'manual',
          signal: controller.signal,
        });
        clearTimeout(timeout);
        const reqMs = Math.max(1, Date.now() - reqStart);

        if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < maxRetries) {
          recordRentalGateMetric(reqMs, { error: true });
          logger.warn('rentalgate_retryable_status', {
            pageIdx,
            status: res.status,
            attempt: attempt + 1,
            maxRetries,
            latencyMs: reqMs,
          });
          // Drain/cancel unread body so keep-alive socket returns cleanly to the pool
          await res.body?.cancel().catch(() => {});
          const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), attempt);
          const jitterMs = Math.floor(Math.random() * 150);
          await sleepMs(waitMs + jitterMs);
          continue;
        }
        recordRentalGateMetric(reqMs, { error: !res.ok });
        if (res.ok) {
          circuitBreaker.recordSuccess();
        } else if (TRANSIENT_HTTP_STATUSES.has(res.status)) {
          circuitBreaker.recordTransientFailure(`HTTP ${res.status}`);
        }
        response = res;
        lastFetchErr = null;
        break;
      } catch (err) {
        clearTimeout(timeout);
        const reqMs = Math.max(1, Date.now() - reqStart);
        const isAbort = err instanceof Error && err.name === 'AbortError';
        recordRentalGateMetric(reqMs, { error: true, timeout: isAbort });
        logger.warn('rentalgate_fetch_exception', {
          pageIdx,
          attempt: attempt + 1,
          maxRetries,
          timeout: isAbort,
          latencyMs: reqMs,
          error: err,
        });
        lastFetchErr = err;
        if (attempt < maxRetries) {
          const jitterMs = Math.floor(Math.random() * 150);
          await sleepMs(Math.min(4_000, 400 * Math.pow(2, attempt)) + jitterMs);
          continue;
        }
        circuitBreaker.recordTransientFailure(isAbort ? 'timeout' : 'network_error');
      }
    }

    if (!response) {
      const latencyMs = Math.max(1, Date.now() - start);
      const isAbort = lastFetchErr instanceof Error && lastFetchErr.name === 'AbortError';
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: isAbort ? 504 : 0,
        latencyMs,
        fetchedAt,
        pagesFetched,
        totalElementsExpected,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: isAbort ? 'timeout' : 'network_error',
        error: isAbort
          ? 'انتهت مهلة الاتصال بمصدر RentalGate.'
          : 'تعذر الاتصال المباشر بمصدر RentalGate من بيئة التشغيل الحالية.',
        hint: 'تحقق من إعدادات الاتصال بالإنترنت وصلاحية توكن ورابط API في الإعدادات ← تكامل Rental Gate.',
      };
    }

    const latencyMs = Math.max(1, Date.now() - start);
    const contentType = response.headers.get('content-type');

    if (response.status === 401) {
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: 401,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'auth_required',
        error: 'يتطلب مصدر RentalGate مصادقة صالحة (401 Unauthorized).',
        hint: 'حدّث توكن Rental Gate من الإعدادات ← تكامل Rental Gate ثم أعد المحاولة.',
      };
    }

    if (response.status === 403) {
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: 403,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'forbidden',
        error: 'التوكن الحالي لا يملك صلاحية قراءة الحجوزات (403 Forbidden).',
        hint: 'تأكد من صلاحيات التوكن وآلية المصادقة (Bearer / API-Key).',
      };
    }

    if (response.status === 429) {
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: 429,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'rate_limited',
        error: 'تجاوز حد الطلبات المسموح به في RentalGate (429 Too Many Requests).',
        hint: 'انتظر لحظات ثم أعد المحاولة لتجنب الضغط على واجهة المصدر.',
      };
    }

    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: response.status,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'html_login_page',
        error: 'أعاد المصدر تحويلاً بدلاً من بيانات JSON.',
        hint: 'تحقق من رابط API الرسمي وتوكن المصادقة في الإعدادات ← تكامل Rental Gate.',
      };
    }

    if (response.status === 404) {
      logger.warn('rentalgate_http_404', { pageIdx, status: 404 });
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: 404,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'not_found',
        error: 'مسار API المطلوب غير موجود في خادم RentalGate (404 Not Found).',
        hint: 'تحقق من صحة رابط API الأساسي في الإعدادات ← تكامل Rental Gate.',
      };
    }

    if (response.status >= 500) {
      logger.error('rentalgate_server_error', { pageIdx, status: response.status });
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: response.status,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'server_error',
        error: `خطأ داخلي مؤقت في خادم RentalGate (HTTP ${response.status}).`,
        hint: 'لم تتأثر البيانات المحلية المحفوظة. أعد المحاولة بعد قليل.',
      };
    }

    if (!response.ok) {
      logger.warn('rentalgate_http_error', { pageIdx, status: response.status });
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: response.status,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'http_error',
        error: `استجابة غير متوقعة من مصدر RentalGate (HTTP ${response.status}).`,
      };
    }

    if (!isJsonContentType(contentType)) {
      logger.warn('rentalgate_non_json_response', { pageIdx, status: response.status, contentType });
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: response.status,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'html_login_page',
        error: 'أعاد المصدر صفحة ويب (HTML) بدلاً من استجابة JSON للحجوزات.',
        hint: 'تأكد من ضبط رابط API الرسمي في الإعدادات ← تكامل Rental Gate.',
      };
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch (parseErr) {
      logger.error('rentalgate_malformed_json', {
        pageIdx,
        status: response.status,
        contentType,
        error: parseErr,
      });
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: response.status,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'invalid_response',
        error: 'تعذّر قراءة استجابة JSON من RentalGate لأنها غير مكتملة أو تالفة.',
      };
    }
    const extracted = extractReservationRecordsPayload(payload);
    if (!extracted) {
      logger.warn('rentalgate_unexpected_json_shape', {
        pageIdx,
        status: response.status,
        payloadType: Array.isArray(payload) ? 'array' : typeof payload,
      });
      return {
        ok: false,
        sourceUrl,
        endpointUsed: pageCheck.normalized,
        httpStatus: response.status,
        latencyMs,
        fetchedAt,
        pagesFetched,
        reservations: [],
        skippedNonCreated,
        skippedInvalid,
        errorKind: 'invalid_response',
        error: 'صيغة استجابة JSON من RentalGate غير متوقعة (لم يتم العثور على قائمة الحجوزات).',
      };
    }

    if (pageIdx === 0) {
      firstHttpStatus = response.status;
      if (typeof extracted.totalElements === 'number') {
        totalElementsExpected = extracted.totalElements;
      }
    }
    pagesFetched++;

    let newUniqueOnPage = 0;
    for (const item of extracted.records) {
      // Never parse or retain cancelled/rejected reservations, details, reasons, or histories during sync.
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rawStatus = extractRawReservationStatus(item as Record<string, unknown>);
        if (isCancelledOrRejectedRawStatus(rawStatus)) {
          skippedCancelledOrRejected++;
          continue;
        }
      }
      let mapped: Booking | null = null;
      try {
        mapped = options.strictCreatedOnly
          ? normalizeRentalGateReservation(item)
          : normalizeRentalGateAnyReservation(item);
      } catch (normErr) {
        skippedInvalid++;
        logger.warn('rentalgate_record_normalization_failed', {
          pageIdx,
          error: normErr,
        });
        continue;
      }
      if (mapped) {
        const dedupKey = (mapped.bookingNumber || mapped.sourceId || mapped.id).toLowerCase();
        if (!seenBookingKeys.has(dedupKey)) {
          seenBookingKeys.add(dedupKey);
          newUniqueOnPage++;
        }
        allNormalized.push({
          ...mapped,
          sourceOrderIndex: allNormalized.length,
          sourcePass: options.statuses?.length === 1 && options.statuses[0] === CREATED_RAW_STATUS
            ? 'created'
            : 'operational',
        });
      } else if (options.strictCreatedOnly) {
        skippedNonCreated++;
      } else {
        skippedInvalid++;
      }
    }

    // Guard against upstream APIs that ignore `page` and keep returning identical page 0 records.
    if (pageIdx > 0 && extracted.records.length > 0 && newUniqueOnPage === 0 && extracted.totalPages === undefined) {
      warnings.push('توقف الترقيم لأن الخادم أعاد نفس السجلات السابقة دون بيانات totalPages.');
      break;
    }

    const hasMoreByPages =
      typeof extracted.totalPages === 'number' && pageIdx + 1 < extracted.totalPages;
    const hasMoreByFlag = extracted.last === false;
    const hasMoreByFullPage =
      extracted.totalPages === undefined &&
      extracted.last === undefined &&
      extracted.records.length >= options.pageSize;

    const hasMore =
      extracted.records.length > 0 &&
      (hasMoreByPages || (extracted.totalPages === undefined && hasMoreByFlag) || hasMoreByFullPage);

    if (!hasMore) break;
    if (pageIdx === options.maxPages - 1 && hasMore) {
      truncated = true;
      warnings.push(`وصل السحب إلى الحد الأقصى للصفحات (${options.maxPages}) مع وجود صفحات إضافية.`);
    }
  }

  const deduped = deduplicateReservationsByBookingId(allNormalized);
  if (
    !truncated &&
    typeof totalElementsExpected === 'number' &&
    !options.strictCreatedOnly &&
    deduped.length + skippedInvalid + skippedCancelledOrRejected < totalElementsExpected
  ) {
    warnings.push(
      `عدد السجلات المستلمة (${deduped.length}) أقل من الإجمالي المعلن (${totalElementsExpected}).`,
    );
    truncated = true;
  }

  return {
    ok: true,
    sourceUrl,
    endpointUsed: firstPageUrl,
    httpStatus: firstHttpStatus,
    latencyMs: Math.max(1, Date.now() - start),
    fetchedAt,
    pagesFetched,
    totalElementsExpected,
    truncated,
    warnings: warnings.length > 0 ? warnings : undefined,
    reservations: deduped,
    skippedNonCreated,
    skippedInvalid,
    skippedCancelledOrRejected,
  };
}

/**
 * Securely fetches reservations with status=CREATED strictly from the configured Rental Gate Base URL.
 * Supports up to 100,000+ reservations (1,000 pages × 100 records).
 */
export async function fetchCreatedReservationsFromRentalGate(
  options: FetchCreatedReservationsOptions & { maxDurationMs?: number },
): Promise<FetchCreatedReservationsResult> {
  return fetchReservationsFromRentalGate({
    ...options,
    statuses: [CREATED_RAW_STATUS],
    strictCreatedOnly: true,
    pageSize: 100,
    maxPages: 1000,
    maxDurationMs: options.maxDurationMs,
  });
}

/**
 * Securely fetches active/operational reservations strictly from the configured Rental Gate Base URL.
 * Cancelled and rejected reservations are intentionally excluded from synchronization requests and skipped if returned.
 * Executes:
 *   1. Operational pass (no `statuses` filter — captures active, picked-up/"مسحوبة", completed, and other operational statuses; skips cancelled/rejected)
 *   2. `statuses=CREATED` pass (captures all newly created reservations)
 * Deduplicates by booking ID while preserving the newest record and respects `maxDurationMs`.
 */
export async function fetchAllReservationsFromRentalGate(
  options: FetchCreatedReservationsOptions & {
    pageSize?: number;
    maxPages?: number;
    maxDurationMs?: number;
  },
): Promise<FetchCreatedReservationsResult> {
  const safePageSize = Math.min(100, Math.max(1, Math.floor(options.pageSize ?? 100)));
  const safeMaxPages = Math.min(2000, Math.max(1, Math.floor(options.maxPages ?? 1000)));
  const startedMs = Date.now();

  const operationalRes = await fetchReservationsFromRentalGate({
    ...options,
    statuses: undefined,
    strictCreatedOnly: false,
    pageSize: safePageSize,
    maxPages: safeMaxPages,
    maxDurationMs: options.maxDurationMs,
  });
  if (!operationalRes.ok) {
    return operationalRes;
  }

  const passSummaries: ReservationPassSummary[] = [
    {
      label: 'OPERATIONAL',
      fetchedCount: operationalRes.reservations.length,
      apiTotalElements: operationalRes.totalElementsExpected,
      pagesFetched: operationalRes.pagesFetched,
      truncated: Boolean(operationalRes.truncated),
      ok: true,
    },
  ];

  // Track whether the unfiltered operational pass already returned any CREATED records
  // so we never double-count CREATED in expectedTotal.
  const operationalHadCreated = operationalRes.reservations.some(
    (b) => (b.rawStatus ?? '').trim().toUpperCase() === CREATED_RAW_STATUS || b.bookingStatus === 'created',
  );

  let merged = operationalRes.reservations;
  let totalLatencyMs = operationalRes.latencyMs;
  let totalPagesFetched = operationalRes.pagesFetched;
  let totalSkippedNonCreated = operationalRes.skippedNonCreated;
  let totalSkippedInvalid = operationalRes.skippedInvalid;
  let totalSkippedCancelledOrRejected = operationalRes.skippedCancelledOrRejected ?? 0;
  let latestFetchedAt = operationalRes.fetchedAt;
  let anyTruncated = Boolean(operationalRes.truncated);
  let expectedTotal = operationalRes.totalElementsExpected;
  let hasVerifiedApiTotal = typeof operationalRes.totalElementsExpected === 'number';
  const combinedWarnings: string[] = [...(operationalRes.warnings ?? [])];

  const extraPasses: Array<{ label: string; statuses: string[] }> = [
    { label: 'CREATED', statuses: [CREATED_RAW_STATUS] },
  ];

  for (const pass of extraPasses) {
    const remainingBudgetMs =
      typeof options.maxDurationMs === 'number' && options.maxDurationMs > 0
        ? Math.max(0, options.maxDurationMs - (Date.now() - startedMs))
        : undefined;

    if (remainingBudgetMs !== undefined && remainingBudgetMs < 2000) {
      anyTruncated = true;
      combinedWarnings.push(
        `تم تخطي سحب حجوزات ${pass.label} مؤقتاً لاقتراب انتهاء مهلة التشغيل.`,
      );
      passSummaries.push({
        label: pass.label,
        statuses: pass.statuses,
        fetchedCount: 0,
        pagesFetched: 0,
        truncated: true,
        ok: false,
      });
      continue;
    }

    const passRes = await fetchReservationsFromRentalGate({
      ...options,
      statuses: pass.statuses,
      strictCreatedOnly: false,
      pageSize: safePageSize,
      maxPages: safeMaxPages,
      maxDurationMs: remainingBudgetMs,
    });

    if (!passRes.ok) {
      passSummaries.push({
        label: pass.label,
        statuses: pass.statuses,
        fetchedCount: 0,
        pagesFetched: passRes.pagesFetched,
        truncated: true,
        ok: false,
      });
      if (passRes.httpStatus === 400) {
        continue;
      }
      if (passRes.errorKind === 'auth_required' || passRes.errorKind === 'forbidden') {
        return passRes;
      }
      if (merged.length === 0 && pass.label === 'CREATED') {
        return passRes;
      }
      anyTruncated = true;
      combinedWarnings.push(
        `تعذّر إكمال سحب حجوزات ${pass.label}: ${passRes.error || 'خطأ مؤقت من المصدر.'}`,
      );
      logger.warn('rentalgate_secondary_pass_failed_preserved_operational', {
        pass: pass.label,
        httpStatus: passRes.httpStatus,
        errorKind: passRes.errorKind,
        preservedOperationalCount: merged.length,
      });
      continue;
    }

    passSummaries.push({
      label: pass.label,
      statuses: pass.statuses,
      fetchedCount: passRes.reservations.length,
      apiTotalElements: passRes.totalElementsExpected,
      pagesFetched: passRes.pagesFetched,
      truncated: Boolean(passRes.truncated),
      ok: true,
    });

    const beforeCount = merged.length;
    merged = deduplicateReservationsByBookingId([...merged, ...passRes.reservations]);
    const netNewFromPass = merged.length - beforeCount;
    totalLatencyMs += passRes.latencyMs;
    totalPagesFetched += passRes.pagesFetched;
    totalSkippedNonCreated += passRes.skippedNonCreated;
    totalSkippedInvalid += passRes.skippedInvalid;
    totalSkippedCancelledOrRejected += passRes.skippedCancelledOrRejected ?? 0;
    latestFetchedAt = passRes.fetchedAt;
    if (passRes.truncated) anyTruncated = true;
    if (passRes.warnings?.length) combinedWarnings.push(...passRes.warnings);

    if (pass.label === 'CREATED' && typeof expectedTotal === 'number') {
      if (!operationalHadCreated && netNewFromPass > 0 && typeof passRes.totalElementsExpected === 'number') {
        expectedTotal = Math.max(merged.length, expectedTotal + passRes.totalElementsExpected);
      } else {
        expectedTotal = Math.max(merged.length, expectedTotal);
      }
    } else if (typeof expectedTotal === 'number') {
      expectedTotal = Math.max(merged.length, expectedTotal);
    } else if (typeof passRes.totalElementsExpected === 'number') {
      hasVerifiedApiTotal = false;
    }
  }

  const countSource: FetchCreatedReservationsResult['countSource'] = anyTruncated
    ? 'incomplete'
    : hasVerifiedApiTotal && typeof expectedTotal === 'number'
      ? 'api_verified'
      : 'local_calculated';

  return {
    ok: true,
    sourceUrl: operationalRes.sourceUrl,
    endpointUsed: operationalRes.endpointUsed,
    httpStatus: operationalRes.httpStatus,
    latencyMs: totalLatencyMs,
    fetchedAt: latestFetchedAt,
    pagesFetched: totalPagesFetched,
    totalElementsExpected: expectedTotal,
    countSource,
    passSummaries,
    truncated: anyTruncated,
    warnings: combinedWarnings.length > 0 ? combinedWarnings : undefined,
    reservations: merged,
    skippedNonCreated: totalSkippedNonCreated,
    skippedInvalid: totalSkippedInvalid,
    skippedCancelledOrRejected: totalSkippedCancelledOrRejected,
  };
}
