import crypto from 'node:crypto';
import zlib from 'node:zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type {
  AdvancedFilterQuery,
  Booking,
  BookingExtensionRecord,
  BookingSectionKey,
  BookingStatus,
  Customer,
  ExecutionStatus,
} from '../src/types.ts';
import {
  buildPriorityActionQueue,
  computeAllSectionCounts as computeAllSectionCountsSinglePass,
  computeBookingFingerprint,
  computeDashboardMetrics,
  getBookingExtensionEligibility,
  getEffectiveReturnDateIso,
  isBookingAwaitingPickup,
  isBookingEligibleForReturn,
  isBookingOverdue,
  isCancelledOrRejectedBooking,
  isCreatedBooking,
  isDriverDeliveredStatus,
  matchesBookingSection,
  resolveOperationalClassification,
} from '../src/lib/bookingRules.ts';
import {
  CREATED_RAW_STATUS,
  CREATED_RESERVATIONS_SOURCE_URL,
  deduplicateReservationsByBookingId,
  filterCreatedReservations,
  isStrictlyCreatedReservation,
} from '../src/lib/createdReservations.ts';
import { matchesAdvancedFilter, matchesQuickSearch } from '../src/lib/filters.ts';
import { emitUniqueNotification, reconcileBookingNotifications } from '../src/lib/notifications.ts';
import {
  type BookingSortField,
  compareBookings,
  compareOfficialReservationOrder,
  computeBookingsRevision,
  stripRawPayloadForCache,
} from '../src/lib/reservationOrder.ts';
import { convertArabicDigits } from '../src/lib/phone.ts';
import { toZonedDateKey } from '../src/lib/plainArabic.ts';
import { isValidTimeZone, resolveSafeTimeZone, toValidIsoOrNull } from '../src/lib/time.ts';
import {
  encryptSecret,
  generateSessionToken,
  hashPassword,
  isEncryptionKeyFromEnv,
  maskToken,
  timingSafeEqualStrings,
  tryDecryptSecret,
  verifyPassword,
} from './crypto.ts';
import { getCachedDatabaseHealth, getPoolStats, pingDatabase } from './db.ts';
import {
  getAdminPasscode,
  getAllowedCorsOrigins,
  getCronSecret,
  isDatabaseConfigured,
  isProduction,
  isServerless,
} from './env.ts';
import { logger } from './logger.ts';
import { getServerPerfSnapshot, recordApiMetric } from './perfMetrics.ts';
import {
  acquireDistributedSyncLock,
  auditDatabaseDuplicates,
  clearAllBookingsInDb,
  createPersistentSession,
  deleteCustomerById,
  deletePersistentSession,
  deleteSavedFilter,
  ensureStoreHydrated,
  getDatabaseMode,
  persistBooking,
  persistBookingEventsBatch,
  persistBookingExtension,
  persistBookingsBatch,
  persistClaimedAdminHash,
  persistCustomer,
  persistCustomersBatch,
  persistCustomerMerge,
  persistHealthChecks,
  persistIncident,
  persistIntegration,
  persistLatestAuditLog,
  persistLatestBookingEvent,
  persistReconciliation,
  persistRestoreBackup,
  persistSavedFilter,
  persistSettings,
  persistSyncCheckpoints,
  persistSyncJob,
  releaseDistributedSyncLock,
  syncNotificationsSnapshot,
  validatePersistentSession,
} from './persistence.ts';
import {
  fetchAllReservationsFromRentalGate,
  fetchCreatedReservationsFromRentalGate,
  getRentalGateCircuitState,
  probeRentalGateConnection,
  validateRentalGateBaseUrl,
} from './rentalGateClient.ts';
import { addAuditLog, addBookingEvent, bumpBookingsGeneration, store } from './store.ts';
import {
  buildSyncLookupIndexes,
  pauseSyncJob,
  reconcileAgainstSourceRecords,
  resumeSyncJob,
  runReconciliation,
  upsertBookingFromSource,
} from './syncEngine.ts';

const BOOKING_SCOPED_NOTIFICATION_TYPES = new Set([
  'pickup_overdue',
  'dropoff_overdue',
  'pickup_upcoming',
  'dropoff_upcoming',
  'pickup_in_5m',
  'dropoff_in_5m',
  'pickup_due',
  'dropoff_due',
  'extension_requested',
  'extension_confirmed',
  'extension_rejected',
  'extension_failed',
  'booking_date_changed',
  'overdue_resolved',
  'overdue_remains_active',
  'new_booking',
  'pending_booking',
  'reconciliation_mismatch',
]);

function pushAuthError(entry: {
  timestamp: string;
  httpStatus?: number;
  message: string;
  endpoint: string;
}) {
  store.integration.authErrors.unshift({
    id: `aerr_${crypto.randomBytes(3).toString('hex')}`,
    ...entry,
  });
  if (store.integration.authErrors.length > 50) {
    store.integration.authErrors.length = 50;
  }
}

function syncRentalGateHealthCheck(
  status: 'healthy' | 'degraded' | 'down',
  latencyMs: number,
  failureReason: string | undefined,
  baseUrl: string,
  authScheme: string,
) {
  const hc = store.healthChecks.find((h) => h.service === 'rental_gate_api');
  if (!hc) return;
  hc.status = status;
  hc.latencyMs = Math.max(0, latencyMs);
  hc.failureReason = failureReason;
  hc.checkedAt = new Date().toISOString();
  hc.technicalDetails = `${baseUrl} (${authScheme})`;
}

function withRawStatus(booking: Booking): Booking {
  const rawStatus = booking.rawStatus ?? booking.bookingStatus;
  const driverDelivered = isDriverDeliveredStatus(rawStatus);
  const normalizedBooking: Booking = driverDelivered && booking.bookingStatus !== 'completed'
    ? {
        ...booking,
        bookingStatus: 'completed',
        pickupExecutionStatus: 'completed',
        dropoffExecutionStatus: 'completed',
      }
    : booking;
  return {
    ...normalizedBooking,
    rawStatus, // Never overwrite original Rental Gate API status
    officialStatus: rawStatus,
    operationalClassification: resolveOperationalClassification(normalizedBooking),
    isDriverDeliveredCompleted: driverDelivered || undefined,
  };
}

// Per-booking in-flight lock preventing duplicate concurrent extension submissions
const inFlightExtensionBookings = new Set<string>();

function getCreatedBookingIdSet(): Set<string> {
  const ids = new Set<string>();
  for (const b of store.bookings) {
    if (isStrictlyCreatedReservation(b)) ids.add(b.id);
  }
  return ids;
}

function getExcludedNotificationBookingIdSet(): Set<string> {
  const ids = new Set<string>();
  for (const b of store.bookings) {
    if (isStrictlyCreatedReservation(b) || isCancelledOrRejectedBooking(b)) {
      ids.add(b.id);
    }
  }
  return ids;
}

interface UpstreamSyncOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

async function runUpstreamBookingsSync(params: {
  mode: 'all' | 'created' | 'month' | 'year' | 'single';
  jobType: 'latest' | 'month' | 'year' | 'single' | 'manual_now';
  targetParam?: string;
}): Promise<UpstreamSyncOutcome> {
  const { mode, jobType, targetParam } = params;
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const jobId = `job_${crypto.randomBytes(3).toString('hex')}`;
  const defaultSourceUrl =
    mode === 'created' ? CREATED_RESERVATIONS_SOURCE_URL : `${store.integration.baseUrl}/reservations/filter`;

  if (store.activeSyncLock) {
    return {
      httpStatus: 409,
      body: {
        ok: false,
        error: `توجد عملية سحب نشطة حالياً (${store.activeSyncLock.jobId}). يرجى الانتظار لحين اكتمالها.`,
      },
    };
  }

  if (!store.encryptedCredential || !store.integration.hasToken) {
    return {
      httpStatus: 401,
      body: {
        ok: false,
        errorKind: 'auth_required',
        sourceUrl: defaultSourceUrl,
        error: 'لم يتم إعداد توكن Rental Gate في التكامل بعد.',
        hint: 'انتقل إلى الإعدادات ← تكامل Rental Gate لإضافة التوكن الآمن ثم أعد المحاولة.',
      },
    };
  }

  const token = tryDecryptSecret(store.encryptedCredential);
  if (!token) {
    return {
      httpStatus: 422,
      body: {
        ok: false,
        errorKind: 'auth_required',
        sourceUrl: defaultSourceUrl,
        error: 'تعذر فك تشفير توكن Rental Gate المحفوظ (تحقق من TOKEN_ENCRYPTION_KEY).',
        hint: 'أعد حفظ التوكن من صفحة الإعدادات ← تكامل Rental Gate.',
      },
    };
  }

  const distLocked = await acquireDistributedSyncLock('rental_gate_sync', jobId, 180_000);
  if (!distLocked) {
    return {
      httpStatus: 409,
      body: {
        ok: false,
        error: 'توجد عملية سحب نشطة حالياً على نسخة خادم أخرى. يرجى الانتظار لحين اكتمالها.',
      },
    };
  }

  store.activeSyncLock = { jobId, lockedAt: startedAt };
  try {
    const serverlessBudgetMs = isServerless() ? 24_000 : undefined;
    const fetchResult =
      mode === 'created'
        ? await fetchCreatedReservationsFromRentalGate({
            baseUrl: store.integration.baseUrl,
            token,
            authScheme: store.integration.authScheme,
            timeoutMs: Math.max(store.settings.sync.timeoutMs, 15000),
            maxDurationMs: serverlessBudgetMs,
          })
        : await fetchAllReservationsFromRentalGate({
            baseUrl: store.integration.baseUrl,
            token,
            authScheme: store.integration.authScheme,
            timeoutMs: Math.max(store.settings.sync.timeoutMs, 15000),
            maxDurationMs: serverlessBudgetMs,
          });

    if (!fetchResult.ok) {
      const failedJob = {
        id: jobId,
        type: jobType,
        status: 'failed' as const,
        targetParam: targetParam ?? (mode === 'created' ? 'status=CREATED' : 'all_statuses'),
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Math.max(1, Date.now() - startMs),
        totalDiscovered: 0,
        processedCount: 0,
        remainingCount: 0,
        addedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        failedCount: 1,
        failureReasons: [fetchResult.error ?? 'فشل سحب الحجوزات من RentalGate.'],
        pagesFetched: fetchResult.pagesFetched,
      };
      store.syncJobs.unshift(failedJob);
      store.integration.lastTestedAt = fetchResult.fetchedAt;
      if (fetchResult.httpStatus === 401 || fetchResult.httpStatus === 403) {
        store.integration.tokenStatus = fetchResult.httpStatus === 401 ? 'expired' : 'invalid';
        pushAuthError({
          timestamp: fetchResult.fetchedAt,
          httpStatus: fetchResult.httpStatus,
          message: fetchResult.error ?? 'رفض المصدر صلاحية التوكن.',
          endpoint: fetchResult.endpointUsed,
        });
        syncRentalGateHealthCheck(
          'down',
          fetchResult.latencyMs,
          fetchResult.error,
          store.integration.baseUrl,
          store.integration.authScheme,
        );
      } else {
        syncRentalGateHealthCheck(
          'degraded',
          fetchResult.latencyMs,
          fetchResult.error,
          store.integration.baseUrl,
          store.integration.authScheme,
        );
      }
      addAuditLog(
        mode === 'created' ? 'CREATED_RESERVATIONS_SYNC_FAILED' : 'ALL_BOOKINGS_SYNC_FAILED',
        'reservations',
        `فشل سحب الحجوزات (${mode}) من المصدر: ${fetchResult.error ?? 'خطأ اتصال'}`,
      );
      await persistSyncJob(failedJob);
      await persistIntegration(store.integration, null);
      await persistHealthChecks(store.healthChecks);
      await persistLatestAuditLog(store.auditLogs[0]);

      return {
        httpStatus:
          fetchResult.httpStatus === 401 ||
          fetchResult.httpStatus === 403 ||
          fetchResult.httpStatus === 404 ||
          fetchResult.httpStatus === 429
            ? fetchResult.httpStatus
            : fetchResult.errorKind === 'timeout'
              ? 504
              : 502,
        body: {
          ok: false,
          errorCode:
            fetchResult.errorKind === 'auth_required'
              ? 'UPSTREAM_UNAUTHORIZED'
              : fetchResult.errorKind === 'forbidden'
                ? 'UPSTREAM_FORBIDDEN'
                : fetchResult.errorKind === 'not_found'
                  ? 'UPSTREAM_NOT_FOUND'
                  : fetchResult.errorKind === 'rate_limited'
                    ? 'UPSTREAM_RATE_LIMITED'
                    : fetchResult.errorKind === 'timeout'
                      ? 'UPSTREAM_TIMEOUT'
                      : 'UPSTREAM_SYNC_FAILED',
          errorKind: fetchResult.errorKind,
          httpStatus: fetchResult.httpStatus,
          upstreamStatus: fetchResult.httpStatus,
          sourceUrl: fetchResult.sourceUrl,
          endpointUsed: fetchResult.endpointUsed,
          latencyMs: fetchResult.latencyMs,
          pagesFetched: fetchResult.pagesFetched,
          error: fetchResult.error ?? 'تعذر سحب الحجوزات من RentalGate.',
          hint: fetchResult.hint,
          syncedAt: fetchResult.fetchedAt,
          job: failedJob,
        },
      };
    }

    const tz = resolveSafeTimeZone(store.settings.schedule.primaryTimezone);
    let recordsToUpsert = fetchResult.reservations;

    if (mode === 'month' && targetParam) {
      const monthKey = targetParam.trim().slice(0, 7);
      recordsToUpsert = recordsToUpsert.filter((b) => {
        const createdKey = b.createdAt ? toZonedDateKey(new Date(b.createdAt), tz).slice(0, 7) : '';
        const pickupKey = b.pickupAt ? toZonedDateKey(new Date(b.pickupAt), tz).slice(0, 7) : '';
        return createdKey === monthKey || pickupKey === monthKey;
      });
    } else if (mode === 'year' && targetParam) {
      const yearKey = targetParam.trim().slice(0, 4);
      recordsToUpsert = recordsToUpsert.filter((b) => {
        const createdKey = b.createdAt ? toZonedDateKey(new Date(b.createdAt), tz).slice(0, 4) : '';
        const pickupKey = b.pickupAt ? toZonedDateKey(new Date(b.pickupAt), tz).slice(0, 4) : '';
        return createdKey === yearKey || pickupKey === yearKey;
      });
    } else if (mode === 'single' && targetParam) {
      const cleanNeedle = convertArabicDigits(targetParam).trim().toLowerCase();
      const bareNeedle = cleanNeedle.replace(/^rg-/, '');
      recordsToUpsert = recordsToUpsert.filter((b) => {
        const num = String(b.bookingNumber ?? '').toLowerCase();
        const src = String(b.sourceId ?? '').toLowerCase();
        return num === cleanNeedle || num === `rg-${bareNeedle}` || num === bareNeedle || src === cleanNeedle || src === bareNeedle;
      });
      if (recordsToUpsert.length === 0) {
        const finishedAt = new Date().toISOString();
        store.integration.tokenStatus = 'valid';
        store.integration.lastTestedAt = finishedAt;
        store.integration.lastSuccessfulConnectionAt = finishedAt;
        syncRentalGateHealthCheck('healthy', fetchResult.latencyMs, undefined, store.integration.baseUrl, store.integration.authScheme);
        const missJob = {
          id: jobId,
          type: 'single' as const,
          status: 'completed' as const,
          targetParam,
          startedAt,
          finishedAt,
          durationMs: Math.max(1, Date.now() - startMs),
          totalDiscovered: 0,
          processedCount: 0,
          remainingCount: 0,
          addedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
          failedCount: 0,
          failureReasons: [],
          pagesFetched: fetchResult.pagesFetched,
        };
        store.syncJobs.unshift(missJob);
        await persistSyncJob(missJob);
        await persistIntegration(store.integration, null);
        await persistHealthChecks(store.healthChecks);
        return {
          httpStatus: 404,
          body: {
            ok: false,
            error: `لم يتم العثور على الحجز رقم (${targetParam}) في استجابة Rental Gate.`,
            hint: 'تأكد من صحة رقم الحجز أو استخدم زر «سحب جميع الحجوزات» لجلب أحدث السجلات.',
            job: missJob,
          },
        };
      }
    }

    let added = 0;
    let updated = 0;
    let unchanged = 0;
    let failedRecordCount = 0;
    const recordFailureReasons: string[] = [];
    let persistedBookingRef: Booking | undefined;
    const customersById = new Map<string, typeof store.customers[number]>();
    const bookingsById = new Map<string, Booking>();
    const customerIndex = new Map<string, typeof store.customers[number]>();
    for (const c of store.customers) customerIndex.set(c.id, c);
    const eventCountBefore = store.bookingEvents.length;

    const syncIndexes = buildSyncLookupIndexes();
    const isInitialSync =
      store.bookings.length === 0 ||
      (!store.integration.lastSuccessfulConnectionAt &&
        !store.syncJobs.some((j) => j.status === 'completed' && j.processedCount > 0));
    const incomingKeys = new Set<string>();
    for (const incoming of recordsToUpsert) {
      try {
        const numKey = typeof incoming?.bookingNumber === 'string' ? incoming.bookingNumber.trim().toLowerCase() : '';
        const srcKey = typeof incoming?.sourceId === 'string' ? incoming.sourceId.trim().toLowerCase() : '';
        if (numKey) incomingKeys.add(numKey);
        if (srcKey) incomingKeys.add(`src:${srcKey}`);

        const outcome = upsertBookingFromSource(incoming, syncIndexes, { isInitialSync });
        if (outcome === 'added') added++;
        else if (outcome === 'updated') updated++;
        else unchanged++;
      } catch (recordErr) {
        failedRecordCount++;
        const ref = incoming?.bookingNumber || incoming?.sourceId || incoming?.id || 'unknown';
        logger.warn('sync_single_record_failed', { bookingRef: ref, error: recordErr });
        if (recordFailureReasons.length < 20) {
          recordFailureReasons.push(`تعذرت معالجة الحجز (${ref}).`);
        }
      }
    }

    // Build O(N) lookup map once after upserts instead of O(N^2) scanning for 100k+ scale
    const bookingIndex = new Map<string, Booking>();
    for (const b of store.bookings) {
      if (!b) continue;
      const numKey = typeof b.bookingNumber === 'string' ? b.bookingNumber.trim().toLowerCase() : '';
      if (numKey) bookingIndex.set(numKey, b);
      const srcKey = typeof b.sourceId === 'string' ? b.sourceId.trim().toLowerCase() : '';
      if (srcKey) bookingIndex.set(`src:${srcKey}`, b);
    }

    for (const incoming of recordsToUpsert) {
      const numKey = typeof incoming?.bookingNumber === 'string' ? incoming.bookingNumber.trim().toLowerCase() : '';
      const srcKey = typeof incoming?.sourceId === 'string' ? incoming.sourceId.trim().toLowerCase() : '';
      const persistedBooking =
        (numKey ? bookingIndex.get(numKey) : undefined) ??
        (srcKey ? bookingIndex.get(`src:${srcKey}`) : undefined);
      if (persistedBooking) {
        persistedBookingRef = persistedBooking;
        bookingsById.set(persistedBooking.id, persistedBooking);
        const cust =
          customerIndex.get(persistedBooking.customerId) ??
          store.customers.find((c) => c.id === persistedBooking.customerId);
        if (cust) {
          customerIndex.set(cust.id, cust);
          customersById.set(cust.id, cust);
        }
      }
    }

    // On a complete, non-truncated full pull, mark absent Rental Gate records without deleting them.
    let flaggedMissingCount = 0;
    const finishedAt = new Date().toISOString();
    if (mode === 'all' && !fetchResult.truncated && recordsToUpsert.length > 0 && failedRecordCount === 0) {
      for (const b of store.bookings) {
        if (!b || !b.id?.startsWith('rg_')) continue;
        // Historical cancelled/rejected records are intentionally excluded from sync and must never be flagged missing.
        if (isCancelledOrRejectedBooking(b)) continue;
        const bNum = typeof b.bookingNumber === 'string' ? b.bookingNumber.trim().toLowerCase() : '';
        const bSrc = typeof b.sourceId === 'string' ? b.sourceId.trim().toLowerCase() : '';
        const present =
          (bNum.length > 0 && incomingKeys.has(bNum)) ||
          (bSrc.length > 0 && incomingKeys.has(`src:${bSrc}`));
        if (!present && !b.missingFromSourceAt) {
          b.missingFromSourceAt = finishedAt;
          bookingsById.set(b.id, b);
          flaggedMissingCount++;
        } else if (present && b.missingFromSourceAt) {
          b.missingFromSourceAt = undefined;
          bookingsById.set(b.id, b);
          bumpBookingsGeneration();
        }
      }
      if (flaggedMissingCount > 0) bumpBookingsGeneration();
    }

    if (customersById.size > 0) {
      await persistCustomersBatch(Array.from(customersById.values()));
    }
    if (bookingsById.size > 0) {
      await persistBookingsBatch(Array.from(bookingsById.values()));
    }
    const newEventsCount = Math.min(
      50,
      Math.max(0, store.bookingEvents.length - eventCountBefore),
    );
    if (newEventsCount > 0) {
      await persistBookingEventsBatch(store.bookingEvents.slice(0, newEventsCount));
    }

    const cursor = `cp_${mode}_${Date.now()}`;
    const job = {
      id: jobId,
      type: jobType,
      status: fetchResult.truncated ? ('failed' as const) : ('completed' as const),
      targetParam: targetParam ?? (mode === 'created' ? 'status=CREATED' : 'all_statuses'),
      startedAt,
      finishedAt,
      durationMs: Math.max(1, Date.now() - startMs),
      totalDiscovered: fetchResult.totalElementsExpected ?? recordsToUpsert.length,
      processedCount: recordsToUpsert.length,
      remainingCount: Math.max(
        0,
        (fetchResult.totalElementsExpected ?? recordsToUpsert.length) - recordsToUpsert.length,
      ),
      addedCount: added,
      updatedCount: updated,
      unchangedCount: unchanged,
      failedCount: failedRecordCount + (fetchResult.truncated ? 1 : 0),
      failureReasons: [...(fetchResult.warnings ?? []), ...recordFailureReasons].slice(0, 25),
      checkpointCursor: cursor,
      pagesFetched: Math.max(1, fetchResult.pagesFetched),
    };
    store.syncJobs.unshift(job);
    if (!fetchResult.truncated) {
      store.syncCheckpoints[jobType] = {
        cursor,
        updatedAt: finishedAt,
        recordsCount: recordsToUpsert.length,
      };
    }
    store.integration.tokenStatus = 'valid';
    store.integration.lastTestedAt = finishedAt;
    store.integration.lastSuccessfulConnectionAt = finishedAt;
    syncRentalGateHealthCheck(
      fetchResult.truncated ? 'degraded' : 'healthy',
      fetchResult.latencyMs,
      fetchResult.truncated ? (fetchResult.warnings?.[0] ?? 'السحب غير مكتمل') : undefined,
      store.integration.baseUrl,
      store.integration.authScheme,
    );
    addAuditLog(
      mode === 'created' ? 'CREATED_RESERVATIONS_SYNC_OK' : 'ALL_BOOKINGS_SYNC_OK',
      'reservations',
      `سحب الحجوزات (${mode}): مكتشف ${recordsToUpsert.length}، مضاف ${added}، محدث ${updated}، غير متغير ${unchanged}، صفحات ${job.pagesFetched}${flaggedMissingCount > 0 ? `، غائب محفوظ ${flaggedMissingCount}` : ''}${fetchResult.truncated ? ' (غير مكتمل)' : ''}.`,
    );
    // Ensure zero notifications are retained for CREATED, cancelled, or rejected reservations
    const excludedIds = getExcludedNotificationBookingIdSet();
    if (excludedIds.size > 0) {
      store.notifications = store.notifications.filter(
        (n) => !(n.bookingId && excludedIds.has(n.bookingId)),
      );
    }
    await persistSyncJob(job);
    await persistSyncCheckpoints();
    await persistIntegration(store.integration, null);
    await persistHealthChecks(store.healthChecks);
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);

    return {
      httpStatus: 200,
      body: {
        ok: !fetchResult.truncated,
        truncated: Boolean(fetchResult.truncated),
        warnings: fetchResult.warnings,
        sourceUrl: fetchResult.sourceUrl,
        endpointUsed: fetchResult.endpointUsed,
        totalElementsExpected: fetchResult.totalElementsExpected,
        syncedAt: finishedAt,
        latencyMs: fetchResult.latencyMs,
        pagesFetched: job.pagesFetched,
        discovered: recordsToUpsert.length,
        added,
        updated,
        unchanged,
        flaggedMissingCount,
        skippedNonCreated: fetchResult.skippedNonCreated,
        skippedInvalid: fetchResult.skippedInvalid,
        job,
        ...(mode === 'single' && persistedBookingRef ? { booking: withRawStatus(persistedBookingRef) } : {}),
      },
    };
  } finally {
    store.activeSyncLock = null;
    await releaseDistributedSyncLock('rental_gate_sync', jobId);
  }
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Security headers (preserving iframe compatibility — never emit X-Frame-Options)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (isProduction() || req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Strict CORS middleware — never uses wildcard '*' on authenticated endpoints
const allowedOrigins = getAllowedCorsOrigins();
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const sameOrigin = host ? `${proto}://${host.split(',')[0].trim()}` : null;

  if (origin) {
    const isAllowed = origin === sameOrigin || allowedOrigins.has(origin);
    if (isAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, X-Session-Token, Content-Type, Accept, X-Requested-With, X-Request-Id, Idempotency-Key',
      );
      res.setHeader('Access-Control-Max-Age', '86400');
    } else if (req.method === 'OPTIONS') {
      res.status(403).json({ error: 'النطاق غير مصرح به عبر CORS.' });
      return;
    }
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Structured request logging, real perf metrics, Server-Timing, and zero-dep gzip compression for /api JSON
app.use('/api', (req, res, next) => {
  const started = Date.now();
  const inboundId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
  const requestId = /^[A-Za-z0-9_-]{6,64}$/.test(inboundId)
    ? inboundId
    : crypto.randomUUID().slice(0, 12);
  res.locals.requestId = requestId;
  if (!res.headersSent) {
    res.setHeader('X-Request-Id', requestId);
  }
  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => {
    const dur = Math.max(1, Date.now() - started);
    if (!res.headersSent) {
      res.setHeader('X-Response-Time-Ms', String(dur));
      res.setHeader('Server-Timing', `app;dur=${dur}`);
    }
    const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
    if (
      !res.headersSent &&
      acceptEncoding.includes('gzip') &&
      res.statusCode !== 204 &&
      res.statusCode !== 304 &&
      body !== undefined
    ) {
      try {
        const serialized = JSON.stringify(body);
        if (serialized.length >= 1024) {
          const compressed = zlib.gzipSync(Buffer.from(serialized, 'utf8'), { level: 4 });
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(compressed.length));
          return res.end(compressed);
        }
      } catch {
        // Fallback safely to Express JSON serializer
      }
    }
    return originalJson(body);
  };
  res.on('finish', () => {
    const durationMs = Math.max(0, Date.now() - started);
    if (req.path === '/health/ping') return;
    recordApiMetric(durationMs, {
      error: res.statusCode >= 500,
      timeout: res.statusCode === 408 || res.statusCode === 504,
    });
    logger.info('api_request', {
      requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs,
    });
  });
  next();
});

app.use(express.json({ limit: '2mb' }));

// Simple sliding-window rate limiter for /api routes with periodic key cleanup
const rateHits = new Map<string, number[]>();
let lastRateCleanup = Date.now();
function rateLimit(req: Request, res: Response, next: NextFunction) {
  if (req.path === '/health/ping') {
    next();
    return;
  }
  const key = req.ip || 'local';
  const now = Date.now();
  const windowMs = 60_000;
  const maxReqs = 300;
  if (now - lastRateCleanup > windowMs * 2) {
    for (const [ipKey, timestamps] of rateHits.entries()) {
      const fresh = timestamps.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) rateHits.delete(ipKey);
      else rateHits.set(ipKey, fresh);
    }
    lastRateCleanup = now;
  }
  const list = (rateHits.get(key) ?? []).filter((ts) => now - ts < windowMs);
  list.push(now);
  rateHits.set(key, list);
  if (list.length > maxReqs) {
    res.status(429).json({ error: 'تم تجاوز حد الطلبات المسموح به مؤقتاً. يرجى المحاولة بعد دقيقة.' });
    return;
  }
  next();
}
app.use('/api', rateLimit);

// Lightweight public liveness & DB connectivity check (does not leak secrets or stack traces)
app.get(
  '/api/health/ping',
  asyncHandler(async (_req, res) => {
    const dbConfigured = isDatabaseConfigured();
    const dbPing = dbConfigured ? await pingDatabase() : null;
    const statusOk = !dbConfigured || Boolean(dbPing?.connected);

    res.status(statusOk ? 200 : 503).json({
      status: statusOk ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
      databaseMode: getDatabaseMode(),
      databaseConfigured: dbConfigured,
      databaseConnected: dbConfigured ? Boolean(dbPing?.connected) : null,
      databaseLatencyMs: dbPing?.latencyMs ?? null,
    });
  }),
);

// Ensure PostgreSQL schema & store are hydrated before handling API routes
app.use(
  '/api',
  asyncHandler(async (req, res, next) => {
    if (req.path === '/health/ping') {
      next();
      return;
    }
    try {
      await ensureStoreHydrated();
      next();
    } catch (err) {
      logger.error('db_hydration_failed', { path: req.path, error: err });
      res.status(503).json({
        error: 'تعذر الاتصال بقاعدة البيانات حالياً. يرجى التحقق من إعداد DATABASE_URL والمحاولة لاحقاً.',
      });
    }
  }),
);

// Session auth helpers (HttpOnly cookie primary + X-Session-Token / Bearer fallback)
const SESSION_COOKIE_NAME = 'topgun_session';
const SESSION_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const SESSION_TOKEN_HEADER = 'x-session-token';
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9._-]{16,256}$/;

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (!key) continue;
    const rawVal = pair.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedProto) return forwardedProto === 'https';
  if (req.secure) return true;
  const origin = String(req.headers.origin ?? '').toLowerCase();
  if (origin.startsWith('https://')) return true;
  if (origin.startsWith('http://')) return false;
  return isProduction();
}

function shouldUseSameSiteNone(req: Request): boolean {
  const override = process.env.COOKIE_SAMESITE?.trim().toLowerCase();
  if (override === 'none') return true;
  if (override === 'lax' || override === 'strict') return false;

  // Keep SameSite=Lax on same-origin deployments (including Vercel production & preview).
  // Only opt into SameSite=None; Partitioned when a cross-site request actually requires it.
  const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') return true;

  const origin = String(req.headers.origin ?? '').trim();
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const requestHost = host.split(',')[0].trim().toLowerCase();
      if (originHost && requestHost && originHost !== requestHost) {
        return true;
      }
    } catch {
      // Ignore malformed origin header
    }
  }

  return false;
}

function getCookieAttributes(req: Request): {
  secure: boolean;
  sameSite: 'Lax' | 'None';
  partitioned: boolean;
} {
  const secure = isHttpsRequest(req);
  const useNone = secure && shouldUseSameSiteNone(req);
  return {
    secure,
    sameSite: useNone ? 'None' : 'Lax',
    partitioned: useNone,
  };
}

function serializeSessionCookie(req: Request, token: string, maxAgeSeconds: number): string {
  const attrs = getCookieAttributes(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (maxAgeSeconds <= 0) {
    parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  if (attrs.secure) {
    parts.push('Secure');
  }
  parts.push(`SameSite=${attrs.sameSite}`);
  if (attrs.partitioned) {
    parts.push('Partitioned');
  }
  return parts.join('; ');
}

function setSessionCookie(req: Request, res: Response, token: string): {
  secure: boolean;
  sameSite: 'Lax' | 'None';
  partitioned: boolean;
} {
  const attrs = getCookieAttributes(req);
  res.append('Set-Cookie', serializeSessionCookie(req, token, SESSION_COOKIE_MAX_AGE_SECONDS));
  return attrs;
}

function clearSessionCookie(req: Request, res: Response): void {
  res.append('Set-Cookie', serializeSessionCookie(req, '', 0));
}

function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

function getSessionHeaderToken(req: Request): string | null {
  const raw = req.headers[SESSION_TOKEN_HEADER];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
  return value && SESSION_TOKEN_PATTERN.test(value) ? value : null;
}

function getCookieSessionToken(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const value = cookies[SESSION_COOKIE_NAME]?.trim() ?? '';
  return value && SESSION_TOKEN_PATTERN.test(value) ? value : null;
}

function getAuthTokenCandidates(req: Request): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (token: string | null) => {
    if (token && !seen.has(token)) {
      seen.add(token);
      candidates.push(token);
    }
  };
  // 1. Primary: HttpOnly cookie (immune to proxies replacing Authorization)
  add(getCookieSessionToken(req));
  // 2. Fallback: dedicated X-Session-Token header (also immune to gateway Authorization injection)
  add(getSessionHeaderToken(req));
  // 3. Fallback: explicit Authorization: Bearer header (API clients, curl, tests)
  const bearer = getBearerToken(req);
  if (bearer && SESSION_TOKEN_PATTERN.test(bearer)) {
    add(bearer);
  }
  return candidates;
}

async function resolveSessionFromRequest(
  req: Request,
  options?: { bypassCache?: boolean },
): Promise<{
  session: { user: string; role: 'admin' | 'operator'; createdAt: string } | null;
  hasCandidates: boolean;
}> {
  const candidates = getAuthTokenCandidates(req);
  if (candidates.length === 0) {
    return { session: null, hasCandidates: false };
  }
  for (const token of candidates) {
    const found = await validatePersistentSession(token, options);
    if (found) {
      return { session: found, hasCandidates: true };
    }
  }
  return { session: null, hasCandidates: true };
}

const requireAuthIfEnforced = asyncHandler(async (req, res, next) => {
  if (!store.auth.lockEnforced) {
    next();
    return;
  }
  let resolved: {
    session: { user: string; role: 'admin' | 'operator'; createdAt: string } | null;
    hasCandidates: boolean;
  };
  try {
    resolved = await resolveSessionFromRequest(req);
  } catch (dbErr) {
    logger.error('auth_middleware_db_unavailable', {
      requestId: res.locals.requestId,
      path: req.path,
      error: dbErr,
    });
    res.status(503).json({
      errorCode: 'AUTH_DB_UNAVAILABLE',
      error: 'تعذّر التحقق من الجلسة في قاعدة البيانات مؤقتاً. يرجى المحاولة بعد قليل.',
    });
    return;
  }
  if (!resolved.session) {
    res.status(401).json({
      errorCode: resolved.hasCandidates ? 'AUTH_SESSION_INVALID' : 'AUTH_TOKEN_MISSING',
      error: resolved.hasCandidates
        ? 'انتهت صلاحية الجلسة أو أنها غير صالحة. يرجى تسجيل الدخول مرة أخرى.'
        : 'يتطلب هذا الإجراء تسجيل الدخول ببطاقة مشغل صالحة.',
    });
    return;
  }
  next();
});

// ============================================================
// VERCEL CRON ENDPOINT (Protected by CRON_SECRET)
// ============================================================
const handleCronSync = asyncHandler(async (req, res) => {
  const cronSecret = getCronSecret();
  if (!cronSecret) {
    logger.warn('cron_sync_rejected_no_secret');
    res.status(503).json({ error: 'متغير CRON_SECRET غير مضبوط في بيئة النشر.' });
    return;
  }
  const token = getBearerToken(req);
  if (!token || !timingSafeEqualStrings(token, cronSecret)) {
    res.status(401).json({ error: 'غير مصرح بتنفيذ مهمة الجدولة.' });
    return;
  }
  const outcome = await runUpstreamBookingsSync({
    mode: 'all',
    jobType: 'latest',
  });
  res.status(outcome.httpStatus).json(outcome.body);
});
app.get('/api/cron/sync', handleCronSync);
app.post('/api/cron/sync', handleCronSync);

// ============================================================
// AUTHENTICATION & SESSION ROUTES
// ============================================================
app.get(
  '/api/auth/status',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    let session: { user: string; role: 'admin' | 'operator'; createdAt: string } | null = null;
    try {
      const resolved = await resolveSessionFromRequest(req, { bypassCache: true });
      session = resolved.session;
    } catch (dbErr) {
      logger.error('auth_status_db_unavailable', {
        requestId: res.locals.requestId,
        error: dbErr,
      });
      res.status(503).json({
        errorCode: 'AUTH_DB_UNAVAILABLE',
        error: 'تعذّر التحقق من الجلسة في قاعدة البيانات مؤقتاً. يرجى المحاولة بعد قليل.',
      });
      return;
    }
    res.json({
      authenticated: !store.auth.lockEnforced || Boolean(session),
      lockEnforced: store.auth.lockEnforced,
      hasAdminPassword: Boolean(store.auth.claimedAdminHash),
      user: session?.user ?? 'مدير العمليات',
      role: session?.role ?? 'admin',
      databaseMode: getDatabaseMode(),
      sessionStore: isDatabaseConfigured() ? 'postgresql' : 'memory',
      encryptionKeySource: isEncryptionKeyFromEnv() ? 'environment' : 'ephemeral_memory',
    });
  }),
);

app.post(
  '/api/auth/claim',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const schema = z.object({ password: z.string().min(6, 'كلمة المرور يجب أن تكون 6 أحرف على الأقل') });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة' });
      return;
    }
    if (getAdminPasscode() || store.auth.claimedAdminHash) {
      res.status(409).json({ error: 'تم تعيين كلمة مرور المشغل مسبقاً.' });
      return;
    }
    const prevHash = store.auth.claimedAdminHash;
    const prevLock = store.auth.lockEnforced;
    const passwordHash = hashPassword(parsed.data.password);
    const sessionToken = generateSessionToken();
    let created: { persistedToDb: boolean };
    try {
      store.auth.claimedAdminHash = passwordHash;
      store.auth.lockEnforced = true;
      await persistClaimedAdminHash(passwordHash);
      created = await createPersistentSession(sessionToken, 'مدير العمليات', 'admin');
    } catch (dbErr) {
      store.auth.claimedAdminHash = prevHash;
      store.auth.lockEnforced = prevLock;
      logger.error('auth_claim_db_failed', { error: dbErr });
      res.status(503).json({
        errorCode: 'AUTH_DB_UNAVAILABLE',
        error: 'تعذّر حفظ بيانات الحماية في قاعدة البيانات حالياً. يرجى المحاولة بعد قليل.',
      });
      return;
    }
    const cookieAttrs = setSessionCookie(req, res, sessionToken);
    logger.info('auth_claim_success', {
      requestId: res.locals.requestId,
      persistedToDb: created.persistedToDb,
      cookieSecure: cookieAttrs.secure,
      cookieSameSite: cookieAttrs.sameSite,
    });
    addAuditLog('AUTH_ADMIN_CLAIMED', 'users', 'تم تفعيل حماية كلمة المرور المشفرة بـ scrypt للنظام.');
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, token: sessionToken, lockEnforced: true });
  }),
);

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const schema = z.object({ password: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'يرجى إدخال كلمة المرور.' });
      return;
    }
    const envPass = getAdminPasscode();
    const isValid = envPass
      ? timingSafeEqualStrings(parsed.data.password, envPass)
      : Boolean(store.auth.claimedAdminHash && verifyPassword(parsed.data.password, store.auth.claimedAdminHash));

    if (!isValid) {
      addAuditLog('AUTH_LOGIN_FAILED', 'sessions', 'محاولة دخول غير مصرح بها بكلمة مرور خاطئة.');
      await persistLatestAuditLog(store.auditLogs[0]);
      res.status(401).json({ error: 'كلمة المرور غير صحيحة.' });
      return;
    }
    if (isServerless() && !isDatabaseConfigured()) {
      logger.warn('auth_session_memory_only_in_serverless', { requestId: res.locals.requestId });
    }
    const sessionToken = generateSessionToken();
    let created: { persistedToDb: boolean };
    try {
      created = await createPersistentSession(sessionToken, 'مدير العمليات', 'admin');
    } catch (dbErr) {
      logger.error('auth_login_session_db_failed', { error: dbErr });
      res.status(503).json({
        errorCode: 'AUTH_SESSION_DB_UNAVAILABLE',
        error: 'تعذّر إنشاء الجلسة في قاعدة البيانات مؤقتاً. يرجى المحاولة مرة أخرى.',
      });
      return;
    }
    const cookieAttrs = setSessionCookie(req, res, sessionToken);
    logger.info('auth_login_success', {
      requestId: res.locals.requestId,
      persistedToDb: created.persistedToDb,
      cookieSecure: cookieAttrs.secure,
      cookieSameSite: cookieAttrs.sameSite,
      cookiePartitioned: cookieAttrs.partitioned,
    });
    addAuditLog('AUTH_LOGIN_SUCCESS', 'sessions', 'تم تسجيل دخول مدير العمليات بنجاح.');
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, token: sessionToken, user: 'مدير العمليات', role: 'admin' });
  }),
);

app.post(
  '/api/auth/logout',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const tokens = new Set<string>(getAuthTokenCandidates(req));
    const bearer = getBearerToken(req);
    if (bearer) tokens.add(bearer);
    for (const token of tokens) {
      await deletePersistentSession(token);
    }
    clearSessionCookie(req, res);
    if (store.auth.claimedAdminHash || getAdminPasscode()) {
      store.auth.lockEnforced = true;
    }
    addAuditLog('AUTH_LOGOUT', 'sessions', 'تم قفل الجلسة وإنهاء التوكن النشط.');
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, lockEnforced: store.auth.lockEnforced });
  }),
);

// ============================================================
// OVERVIEW / COMMAND CENTER ("المطلوب الآن")
// ============================================================
app.get(
  '/api/overview',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const now = new Date();
    const tz = store.settings.schedule.primaryTimezone;
    const weekStart = store.settings.schedule.weekStartDay;
    const excludedIds = getExcludedNotificationBookingIdSet();
    const visibleNotifications = store.notifications.filter(
      (n) => !(n.bookingId && excludedIds.has(n.bookingId)),
    );
    const unread = visibleNotifications.filter((n) => !n.readAt && !n.cancelledAt).length;
    const metrics = computeDashboardMetrics(store.bookings, unread, now, tz, weekStart);

    const integrationIssues: Array<{ id: string; title: string; detail: string; timestamp: string }> = [];
    if (store.integration.tokenStatus === 'expired' || store.integration.tokenStatus === 'invalid') {
      integrationIssues.push({
        id: 'token-issue',
        title: 'مشكلة مصادقة Rental Gate API',
        detail: 'التوكن منتهي الصلاحية أو غير صالح — يرجى التحديث من صفحة التكامل.',
        timestamp: store.integration.lastTestedAt ?? now.toISOString(),
      });
    }

    const priorityQueue = buildPriorityActionQueue(store.bookings, now, integrationIssues, 60, tz);
    const latestSync = store.syncJobs[0] ?? null;

    const upcomingSchedules = store.bookings
      .filter(
        (b) =>
          !isCancelledOrRejectedBooking(b) &&
          b.bookingStatus !== 'completed' &&
          !isStrictlyCreatedReservation(b),
      )
      .flatMap((b) => {
        const entries: Array<{
          bookingId: string;
          bookingNumber: string;
          customerName: string;
          customerPhone: string;
          type: 'pickup' | 'dropoff';
          scheduledAt: string;
          deltaMs: number;
        }> = [];
        if (isBookingAwaitingPickup(b)) {
          entries.push({
            bookingId: b.id,
            bookingNumber: b.bookingNumber,
            customerName: b.customerName,
            customerPhone: b.customerPhone,
            type: 'pickup',
            scheduledAt: b.pickupAt,
            deltaMs: new Date(b.pickupAt).getTime() - now.getTime(),
          });
        }
        if (isBookingEligibleForReturn(b)) {
          const effectiveDropoffAt = getEffectiveReturnDateIso(b);
          entries.push({
            bookingId: b.id,
            bookingNumber: b.bookingNumber,
            customerName: b.customerName,
            customerPhone: b.customerPhone,
            type: 'dropoff',
            scheduledAt: effectiveDropoffAt,
            deltaMs: new Date(effectiveDropoffAt).getTime() - now.getTime(),
          });
        }
        return entries;
      })
      .sort((a, b) => a.deltaMs - b.deltaMs)
      .slice(0, 6);

    const pickupCountsByDay = new Map<string, number>();
    const dropoffCountsByDay = new Map<string, number>();
    const bookingsByIdMap = new Map<string, Booking>();
    for (let i = 0; i < store.bookings.length; i++) {
      const b = store.bookings[i];
      bookingsByIdMap.set(b.id, b);
      if (b.pickupAt) {
        const pkDate = new Date(b.pickupAt);
        if (!Number.isNaN(pkDate.getTime())) {
          const pk = toZonedDateKey(pkDate, tz);
          pickupCountsByDay.set(pk, (pickupCountsByDay.get(pk) ?? 0) + 1);
        }
      }
      if (b.dropoffAt) {
        const dpDate = new Date(b.dropoffAt);
        if (!Number.isNaN(dpDate.getTime())) {
          const dk = toZonedDateKey(dpDate, tz);
          dropoffCountsByDay.set(dk, (dropoffCountsByDay.get(dk) ?? 0) + 1);
        }
      }
    }

    const safeTz = resolveSafeTimeZone(tz);
    const chartDays = Array.from({ length: 7 }, (_, i) => {
      const dayDate = new Date(now.getTime() + (i - 3) * 86400000);
      const key = toZonedDateKey(dayDate, safeTz);
      const label = new Intl.DateTimeFormat('en-GB', {
        timeZone: safeTz,
        numberingSystem: 'latn',
        weekday: 'short',
        day: '2-digit',
      }).format(dayDate);
      return {
        dateKey: key,
        label,
        pickups: pickupCountsByDay.get(key) ?? 0,
        dropoffs: dropoffCountsByDay.get(key) ?? 0,
      };
    });

    const recentUpdates = [...store.bookings]
      .sort((a, b) => (b.sourceUpdatedAt || '').localeCompare(a.sourceUpdatedAt || ''))
      .slice(0, 6)
      .map((b) => ({
        id: b.id,
        bookingNumber: b.bookingNumber,
        customerName: b.customerName,
        bookingStatus: b.bookingStatus,
        rawStatus: b.rawStatus ?? b.officialStatus,
        extensionStatus: b.extensionStatus,
        sourceUpdatedAt: b.sourceUpdatedAt,
      }));

    const recentExtensions = store.bookingEvents
      .filter((e) => e.eventType === 'extended')
      .slice(0, 8)
      .map((e) => {
        const b = bookingsByIdMap.get(e.bookingId);
        return {
          id: e.id,
          bookingId: e.bookingId,
          bookingNumber: b?.bookingNumber ?? e.bookingId,
          customerName: b?.customerName ?? 'غير متوفر',
          summary: e.summary,
          actor: e.actor,
          previousValue: e.previousValue ?? null,
          newValue: e.newValue ?? null,
          createdAt: e.createdAt,
        };
      });

    const intervalMs = Math.max(10, store.settings.sync.intervalSeconds) * 1000;
    const syncNextAt =
      store.settings.sync.autoSyncEnabled && latestSync?.finishedAt
        ? (() => {
            const baseMs = new Date(latestSync.finishedAt).getTime();
            const nowMs = now.getTime();
            if (baseMs + intervalMs > nowMs) {
              return new Date(baseMs + intervalMs).toISOString();
            }
            const steps = Math.floor((nowMs - baseMs) / intervalMs) + 1;
            return new Date(baseMs + steps * intervalMs).toISOString();
          })()
        : null;

    const dbHealth = isDatabaseConfigured()
      ? (await getCachedDatabaseHealth()).connected
        ? 'healthy'
        : 'down'
      : 'healthy';

    const overviewPayload = {
      serverTimeUtc: now.toISOString(),
      metrics,
      priorityQueue: priorityQueue.map((item) =>
        item.booking ? { ...item, booking: withRawStatus(item.booking) } : item,
      ),
      upcomingSchedules,
      recentExtensions,
      recentUpdates,
      chartDays,
      latestSync,
      syncNextAt,
      activeSyncLock: store.activeSyncLock,
      systemStatus: {
        api: store.integration.tokenStatus === 'valid' ? 'healthy' : 'down',
        database: dbHealth,
        sync: store.activeSyncLock ? 'syncing' : latestSync?.status === 'failed' ? 'degraded' : 'healthy',
        lastSuccessfulSyncAt: store.integration.lastSuccessfulConnectionAt ?? latestSync?.finishedAt ?? null,
      },
      recentAlerts: visibleNotifications
        .filter((n) => !n.cancelledAt)
        .sort((a, b) => {
          const isImmediateA = !a.scheduledFor || new Date(a.scheduledFor).getTime() <= now.getTime();
          const isImmediateB = !b.scheduledFor || new Date(b.scheduledFor).getTime() <= now.getTime();
          if (isImmediateA !== isImmediateB) return isImmediateA ? -1 : 1;
          const sevRank = { critical: 0, warning: 1, info: 2 };
          if (sevRank[a.severity] !== sevRank[b.severity]) return sevRank[a.severity] - sevRank[b.severity];
          return b.createdAt.localeCompare(a.createdAt);
        })
        .slice(0, 8),
    };

    const etagHash = crypto
      .createHash('sha1')
      .update(
        JSON.stringify({
          m: metrics,
          sync: latestSync?.id ?? null,
          syncStatus: latestSync?.status ?? null,
          db: dbHealth,
          api: overviewPayload.systemStatus.api,
          lock: store.activeSyncLock?.jobId ?? null,
          alertTop: overviewPayload.recentAlerts[0]?.id ?? null,
        }),
      )
      .digest('hex')
      .slice(0, 16);
    const etag = `W/"ov-${etagHash}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (_req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    res.json(overviewPayload);
  }),
);

// ============================================================
// تم الإنشاء (CREATED RESERVATIONS — STRICT statuses=CREATED)
// Source: https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED
// ============================================================
app.get('/api/reservations/created', requireAuthIfEnforced, (req, res) => {
  const startMs = Date.now();
  const now = new Date();
  const tz = resolveSafeTimeZone(store.settings.schedule.primaryTimezone);
  const todayKey = toZonedDateKey(now, tz);

  const search = String(req.query.search || '').trim();
  const customerId = String(req.query.customerId || 'all').trim();
  const rawDateField = String(req.query.dateField || 'createdAt');
  const dateField: 'createdAt' | 'pickupAt' | 'dropoffAt' =
    rawDateField === 'pickupAt' || rawDateField === 'dropoffAt' ? rawDateField : 'createdAt';
  const dateFrom = String(req.query.dateFrom || '').trim();
  const dateTo = String(req.query.dateTo || '').trim();
  const statusFilter = String(req.query.status || CREATED_RAW_STATUS).trim();
  const sortBy = String(req.query.sortBy || 'createdAt');
  const sortDir = String(req.query.sortDir || 'desc') === 'asc' ? 1 : -1;
  const parsedPage = Number(req.query.page ?? 1);
  const page = Number.isFinite(parsedPage) ? Math.max(1, Math.floor(parsedPage)) : 1;
  const parsedPageSize = Number(req.query.pageSize ?? 25);
  const pageSize = Number.isFinite(parsedPageSize)
    ? Math.min(200, Math.max(5, Math.floor(parsedPageSize)))
    : 25;

  // Normalize all strictly CREATED bookings (deduplicated by Booking ID, never modifying original data)
  const allCreated = deduplicateReservationsByBookingId(
    store.bookings.filter(isStrictlyCreatedReservation),
  ).map((b) => ({
    ...b,
    rawStatus: (b.rawStatus && b.rawStatus.trim().toUpperCase() === CREATED_RAW_STATUS)
      ? b.rawStatus.trim()
      : CREATED_RAW_STATUS,
  }));

  const uniqueCustomerMap = new Map<string, { id: string; name: string; phone: string; count: number }>();
  let createdToday = 0;
  let pickupToday = 0;
  let withMissingInfo = 0;

  for (const b of allCreated) {
    if (b.createdAt && toZonedDateKey(new Date(b.createdAt), tz) === todayKey) createdToday++;
    if (b.pickupAt && toZonedDateKey(new Date(b.pickupAt), tz) === todayKey) pickupToday++;
    if (b.dataIntegrityIssue || !b.customerPhone) withMissingInfo++;
    const existing = uniqueCustomerMap.get(b.customerId);
    if (existing) existing.count++;
    else {
      uniqueCustomerMap.set(b.customerId, {
        id: b.customerId,
        name: b.customerName,
        phone: b.customerPhone,
        count: 1,
      });
    }
  }

  let filtered = filterCreatedReservations(allCreated, {
    search,
    customerId,
    dateField,
    dateFrom,
    dateTo,
    status: statusFilter,
    timezone: tz,
  });

  filtered = filtered.sort((a, b) => {
    const field: BookingSortField =
      sortBy === 'bookingNumber' ||
      sortBy === 'customerName' ||
      sortBy === 'pickupAt' ||
      sortBy === 'dropoffAt' ||
      sortBy === 'createdAt'
        ? sortBy
        : 'official';
    return compareBookings(a, b, field, sortDir === 1 ? 'asc' : 'desc');
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const items = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const lastCreatedSync = store.syncJobs.find(
    (j) => j.targetParam === 'status=CREATED' || j.type === 'latest' || j.type === 'manual_now',
  );

  res.json({
    items,
    total,
    displayedCount: items.length,
    page: safePage,
    pageSize,
    totalPages,
    stats: {
      totalCreated: allCreated.length,
      createdToday,
      pickupToday,
      uniqueCustomers: uniqueCustomerMap.size,
      withMissingInfo,
    },
    customers: Array.from(uniqueCustomerMap.values()).sort((a, b) => b.count - a.count),
    sourceUrl: CREATED_RESERVATIONS_SOURCE_URL,
    lastSyncAt: lastCreatedSync?.finishedAt ?? store.integration.lastSuccessfulConnectionAt ?? null,
    lastSyncStatus: lastCreatedSync?.status ?? null,
    tokenConfigured: store.integration.hasToken,
    tokenStatus: store.integration.tokenStatus,
    queryLatencyMs: Math.max(1, Date.now() - startMs),
  });
});

app.post(
  '/api/reservations/created/sync',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const outcome = await runUpstreamBookingsSync({
      mode: 'created',
      jobType: 'latest',
      targetParam: 'status=CREATED',
    });
    res.status(outcome.httpStatus).json(outcome.body);
  }),
);

// ============================================================
// BOOKINGS — PULL ALL, DELETE ALL, FILTERING, SORTING, PAGINATION & SEARCH
// ============================================================
app.post(
  '/api/bookings/sync',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const outcome = await runUpstreamBookingsSync({
      mode: 'all',
      jobType: 'manual_now',
      targetParam: 'all_statuses',
    });
    res.status(outcome.httpStatus).json(outcome.body);
  }),
);
app.delete(
  '/api/bookings',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const deletedCount = store.bookings.length;
    store.bookings = [];
    store.bookingEvents = [];
    store.reconciliations = [];
    store.notifications = store.notifications.filter(
      (n) => !n.bookingId && !BOOKING_SCOPED_NOTIFICATION_TYPES.has(n.eventType),
    );
    addAuditLog(
      'BOOKINGS_CLEARED_ALL',
      'bookings',
      `تم حذف جميع الحجوزات (${deletedCount}) مع سجل أحداثها وتنبيهاتها ومطابقاتها.`,
    );
    await clearAllBookingsInDb();
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, deletedCount });
  }),
);

let cachedRevisionState: { gen: number; count: number; version: string; lastUpdatedAt: string } | null = null;
let cachedSectionCountsState: { gen: number; count: number; minuteBucket: number; tz: string; weekStart: number; counts: Record<string, number> } | null = null;

function getCachedBookingsRevision(bookings: Booking[], now: Date): { version: string; lastUpdatedAt: string } {
  const gen = store.bookingsGeneration ?? 0;
  if (cachedRevisionState && cachedRevisionState.gen === gen && cachedRevisionState.count === bookings.length) {
    return { version: cachedRevisionState.version, lastUpdatedAt: cachedRevisionState.lastUpdatedAt };
  }
  const version = computeBookingsRevision(bookings);
  let lastUpdatedAt: string | null = null;
  for (let i = 0; i < bookings.length; i++) {
    const u = bookings[i].sourceUpdatedAt;
    if (u && (!lastUpdatedAt || u > lastUpdatedAt)) lastUpdatedAt = u;
  }
  const finalUpdatedAt = lastUpdatedAt ?? now.toISOString();
  cachedRevisionState = { gen, count: bookings.length, version, lastUpdatedAt: finalUpdatedAt };
  return { version, lastUpdatedAt: finalUpdatedAt };
}

function computeAllSectionCounts(bookings: Booking[], now: Date, tz: string, weekStart: 0 | 1 | 6): Record<string, number> {
  const gen = store.bookingsGeneration ?? 0;
  const minuteBucket = Math.floor(now.getTime() / 60_000);
  if (
    cachedSectionCountsState &&
    cachedSectionCountsState.gen === gen &&
    cachedSectionCountsState.count === bookings.length &&
    cachedSectionCountsState.minuteBucket === minuteBucket &&
    cachedSectionCountsState.tz === tz &&
    cachedSectionCountsState.weekStart === weekStart
  ) {
    return cachedSectionCountsState.counts;
  }
  const counts = computeAllSectionCountsSinglePass(bookings, now, tz, weekStart);
  cachedSectionCountsState = { gen, count: bookings.length, minuteBucket, tz, weekStart, counts };
  return counts;
}

app.get('/api/bookings/delta', requireAuthIfEnforced, (req, res) => {
  const startMs = Date.now();
  const now = new Date();
  const tz = store.settings.schedule.primaryTimezone;
  const weekStart = store.settings.schedule.weekStartDay;

  const clientVersion = String(req.query.version || '').trim();
  const since = String(req.query.since || '').trim();
  const forceFull = String(req.query.full || '') === '1';
  const rawClientCount = req.query.count !== undefined ? Number(req.query.count) : NaN;
  const hasClientCount = Number.isFinite(rawClientCount);

  const { version, lastUpdatedAt } = getCachedBookingsRevision(store.bookings, now);
  const sectionCounts = computeAllSectionCounts(store.bookings, now, tz, weekStart);

  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('ETag', `"${version}"`);

  if (!forceFull && clientVersion && clientVersion === version) {
    res.json({
      unchanged: true,
      mode: 'none',
      version,
      total: store.bookings.length,
      sectionCounts,
      lastUpdatedAt,
      serverTimeUtc: now.toISOString(),
      queryLatencyMs: Math.max(1, Date.now() - startMs),
    });
    return;
  }

  const sinceMs = since ? new Date(since).getTime() : NaN;
  const canUseDelta =
    !forceFull &&
    Boolean(clientVersion) &&
    Number.isFinite(sinceMs) &&
    store.bookings.length > 0;

  if (canUseDelta) {
    const changed = store.bookings
      .filter((b) => {
        const ts = new Date(b.sourceUpdatedAt || b.createdAt).getTime();
        return !Number.isFinite(ts) || ts >= sinceMs - 2000;
      })
      .sort(compareOfficialReservationOrder)
      .map((b) => stripRawPayloadForCache(withRawStatus(b)));

    if (changed.length <= Math.max(50, Math.floor(store.bookings.length * 0.4))) {
      // Only transmit allIds when client count differs from server total (potential removals) to save MBs at 100k scale.
      const needsAllIds = !hasClientCount || rawClientCount !== store.bookings.length;
      res.json({
        unchanged: false,
        mode: 'delta',
        version,
        total: store.bookings.length,
        changedBookings: changed,
        ...(needsAllIds ? { allIds: store.bookings.map((b) => b.id) } : {}),
        removedIds: [],
        sectionCounts,
        lastUpdatedAt,
        serverTimeUtc: now.toISOString(),
        queryLatencyMs: Math.max(1, Date.now() - startMs),
      });
      return;
    }
  }

  const orderedLite = [...store.bookings]
    .sort(compareOfficialReservationOrder)
    .map((b) => stripRawPayloadForCache(withRawStatus(b)));

  res.json({
    unchanged: false,
    mode: 'full',
    version,
    total: orderedLite.length,
    changedBookings: orderedLite,
    removedIds: [],
    sectionCounts,
    lastUpdatedAt,
    serverTimeUtc: now.toISOString(),
    queryLatencyMs: Math.max(1, Date.now() - startMs),
  });
});

app.get('/api/bookings', requireAuthIfEnforced, (req, res) => {
  const startMs = Date.now();
  const now = new Date();
  const tz = resolveSafeTimeZone(store.settings.schedule.primaryTimezone);
  const weekStart = store.settings.schedule.weekStartDay;

  const section = (String(req.query.section || 'all') as BookingSectionKey) || 'all';
  const search = String(req.query.search || '').trim();
  const rawSortBy = String(req.query.sortBy || 'official');
  const sortBy: BookingSortField =
    rawSortBy === 'pickupAt' ||
    rawSortBy === 'dropoffAt' ||
    rawSortBy === 'createdAt' ||
    rawSortBy === 'bookingNumber' ||
    rawSortBy === 'customerName' ||
    rawSortBy === 'sourceUpdatedAt' ||
    rawSortBy === 'totalAmount'
      ? rawSortBy
      : 'official';
  const sortDir: 'asc' | 'desc' = String(req.query.sortDir || 'desc') === 'asc' ? 'asc' : 'desc';
  const parsedPage = Number(req.query.page ?? 1);
  const page = Number.isFinite(parsedPage) ? Math.max(1, Math.floor(parsedPage)) : 1;
  const rawPageSize = String(req.query.pageSize || '25').trim().toLowerCase();
  const isAll = rawPageSize === 'all';
  const parsedPageSize = Number(rawPageSize);
  const pageSize = isAll
    ? Math.min(500, Math.max(1, store.bookings.length))
    : Number.isFinite(parsedPageSize)
      ? Math.min(200, Math.max(5, Math.floor(parsedPageSize)))
      : 25;

  let advancedFilter: AdvancedFilterQuery | null = null;
  if (typeof req.query.filter === 'string' && req.query.filter.trim()) {
    try {
      advancedFilter = JSON.parse(req.query.filter) as AdvancedFilterQuery;
    } catch {
      res.status(400).json({ error: 'صيغة الفلتر المتقدم غير صالحة.' });
      return;
    }
  }

  const sectionCounts = computeAllSectionCounts(store.bookings, now, tz, weekStart);

  const list = store.bookings
    .filter((b) => {
      if (!matchesBookingSection(b, section, now, tz, weekStart)) return false;
      if (search && !matchesQuickSearch(b, search)) return false;
      if (advancedFilter && !matchesAdvancedFilter(b, advancedFilter, tz)) return false;
      return true;
    })
    .sort((a, b) => compareBookings(a, b, sortBy, sortDir));

  const total = list.length;
  const effectivePageSize = isAll ? Math.max(1, Math.min(500, total)) : pageSize;
  const totalPages = Math.max(1, Math.ceil(total / effectivePageSize));
  const safePage = Math.min(page, totalPages);
  const items = list
    .slice((safePage - 1) * effectivePageSize, safePage * effectivePageSize)
    .map((b) => stripRawPayloadForCache(withRawStatus(b)));
  const lastUpdatedAt =
    store.bookings.reduce<string | null>(
      (acc, b) => {
        const ts = typeof b.sourceUpdatedAt === 'string' ? b.sourceUpdatedAt : '';
        return !acc || (ts && ts > acc) ? (ts || acc) : acc;
      },
      null,
    ) ?? now.toISOString();
  const dataVersion = computeBookingsRevision(store.bookings);

  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('ETag', `"${dataVersion}"`);

  res.json({
    items,
    total,
    displayedCount: items.length,
    page: safePage,
    pageSize: isAll ? 'all' : effectivePageSize,
    totalPages,
    lastUpdatedAt,
    dataVersion,
    sortBy,
    sortDir,
    sectionCounts,
    queryLatencyMs: Math.max(1, Date.now() - startMs),
  });
});

app.get('/api/bookings/lookup/:bookingNumber', requireAuthIfEnforced, (req, res) => {
  const startMs = Date.now();
  const raw = convertArabicDigits(String(req.params.bookingNumber)).trim().toLowerCase();
  const found = store.bookings.find((b) => {
    const num = typeof b.bookingNumber === 'string' ? b.bookingNumber.toLowerCase() : '';
    return num === raw || num === `rg-${raw}` || (raw.length > 0 && num.endsWith(raw));
  });
  if (found) {
    res.json({
      found: true,
      source: 'local',
      booking: withRawStatus(found),
      latencyMs: Math.max(1, Date.now() - startMs),
    });
    return;
  }
  res.json({
    found: false,
    source: 'local',
    latencyMs: Math.max(1, Date.now() - startMs),
  });
});

app.get('/api/bookings/:id', requireAuthIfEnforced, (req, res) => {
  const booking = store.bookings.find(
    (b) => b.id === req.params.id || b.bookingNumber === req.params.id,
  );
  if (!booking) {
    res.status(404).json({ error: 'الحجز غير موجود.' });
    return;
  }
  const events = store.bookingEvents.filter((e) => e.bookingId === booking.id);
  const notifications = store.notifications.filter((n) => n.bookingId === booking.id);
  const customer = store.customers.find((c) => c.id === booking.customerId) ?? null;
  res.json({ booking: withRawStatus(booking), events, notifications, customer });
});

app.patch(
  '/api/bookings/:id',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      bookingStatus: z
        .enum(['created', 'pending', 'confirmed', 'active', 'completed', 'rejected', 'cancelled'])
        .optional(),
      pickupExecutionStatus: z.enum(['not_started', 'in_progress', 'completed', 'missed']).optional(),
      dropoffExecutionStatus: z.enum(['not_started', 'in_progress', 'completed', 'missed']).optional(),
      extendHours: z.number().int().min(1).max(720).optional(),
      notes: z.string().max(1000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات تحديث الحجز غير صالحة.' });
      return;
    }

    const idx = store.bookings.findIndex((b) => b.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'الحجز غير موجود.' });
      return;
    }

    const current = store.bookings[idx];
    const nowIso = new Date().toISOString();
    const updated = { ...current };
    const eventCountBefore = store.bookingEvents.length;

    if (parsed.data.bookingStatus && parsed.data.bookingStatus !== current.bookingStatus) {
      addBookingEvent(
        current.id,
        'status_changed',
        `تم تغيير حالة الحجز من ${current.bookingStatus} إلى ${parsed.data.bookingStatus}.`,
        'مدير العمليات',
        current.bookingStatus,
        parsed.data.bookingStatus,
      );
      updated.bookingStatus = parsed.data.bookingStatus as BookingStatus;
    }

    if (
      parsed.data.pickupExecutionStatus &&
      parsed.data.pickupExecutionStatus !== current.pickupExecutionStatus
    ) {
      addBookingEvent(
        current.id,
        'pickup_executed',
        `تم تحديث حالة تنفيذ الاستلام إلى ${parsed.data.pickupExecutionStatus}.`,
        'مدير العمليات',
        current.pickupExecutionStatus,
        parsed.data.pickupExecutionStatus,
      );
      updated.pickupExecutionStatus = parsed.data.pickupExecutionStatus as ExecutionStatus;
      if (parsed.data.pickupExecutionStatus === 'completed' && updated.bookingStatus === 'confirmed') {
        updated.bookingStatus = 'active';
      }
    }

    if (
      parsed.data.dropoffExecutionStatus &&
      parsed.data.dropoffExecutionStatus !== current.dropoffExecutionStatus
    ) {
      addBookingEvent(
        current.id,
        'dropoff_executed',
        `تم تحديث حالة تنفيذ التسليم إلى ${parsed.data.dropoffExecutionStatus}.`,
        'مدير العمليات',
        current.dropoffExecutionStatus,
        parsed.data.dropoffExecutionStatus,
      );
      updated.dropoffExecutionStatus = parsed.data.dropoffExecutionStatus as ExecutionStatus;
      if (parsed.data.dropoffExecutionStatus === 'completed') {
        updated.bookingStatus = 'completed';
      }
    }

    if (parsed.data.extendHours) {
      const prevDropoff = updated.dropoffAt;
      const prevDropoffValidIso = toValidIsoOrNull(prevDropoff);
      if (!prevDropoffValidIso) {
        res.status(400).json({
          errorCode: 'INVALID_CURRENT_DROPOFF',
          error: 'لا يمكن تمديد هذا الحجز لأن موعد التسليم الحالي غير صالح أو مفقود.',
        });
        return;
      }
      if (!updated.originalDropoffAt) {
        updated.originalDropoffAt = prevDropoffValidIso;
      }
      const newDropoff = new Date(
        new Date(prevDropoffValidIso).getTime() + parsed.data.extendHours * 3600 * 1000,
      ).toISOString();
      updated.dropoffAt = newDropoff;
      updated.extensionStatus = 'local_rule_extended';
      updated.extensions = [
        ...(updated.extensions ?? []),
        {
          id: `ext_${crypto.randomBytes(4).toString('hex')}`,
          extendedAt: nowIso,
          previousDropoffAt: prevDropoff,
          newDropoffAt: newDropoff,
          durationHours: parsed.data.extendHours,
          status: 'local_recorded',
          source: 'operator_local',
          recordedAt: nowIso,
        },
      ];
      addBookingEvent(
        current.id,
        'extended',
        `تمديد مسجل لمدة ${parsed.data.extendHours} ساعة مع الحفاظ على الموعد الأصلي دون تعديل صامت.`,
        'مدير العمليات',
        prevDropoff,
        newDropoff,
      );
    }

    if (parsed.data.notes !== undefined) {
      updated.notes = parsed.data.notes;
    }

    updated.dataFingerprint = computeBookingFingerprint(updated);
    store.bookings[idx] = updated;
    store.notifications = reconcileBookingNotifications(
      store.notifications,
      updated,
      nowIso,
      store.settings.schedule.reminderLeadMinutes,
      store.settings.schedule.primaryTimezone,
    );
    addAuditLog('BOOKING_UPDATED', 'bookings', `تحديث الحجز #${updated.bookingNumber}.`, 'مدير العمليات', updated.id);

    const newEventsCount = store.bookingEvents.length - eventCountBefore;
    await persistBooking(updated);
    for (let i = 0; i < newEventsCount; i++) {
      await persistLatestBookingEvent(store.bookingEvents[i]);
    }
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);

    const events = store.bookingEvents.filter((e) => e.bookingId === updated.id);
    const notifications = store.notifications.filter((n) => n.bookingId === updated.id);
    const customer = store.customers.find((c) => c.id === updated.customerId) ?? null;

    res.json({ booking: withRawStatus(updated), events, notifications, customer });
  }),
);

// ============================================================
// OVERDUE RESERVATION EXTENSION (HONEST API CHECK + AUDIT LOG)
// ============================================================
app.post(
  '/api/bookings/:id/extend',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      newDate: z.string().min(8).max(64),
      note: z
        .string()
        .trim()
        .min(5, 'يرجى كتابة سبب تمديد واضح (5 أحرف على الأقل).')
        .max(1000),
      targetField: z.enum(['pickupAt', 'dropoffAt']).optional(),
      idempotencyKey: z.string().min(6).max(128).optional(),
      expectedFingerprint: z.string().max(64).optional(),
      actor: z.string().max(120).optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'بيانات طلب التمديد غير صالحة.',
      });
      return;
    }

    const idx = store.bookings.findIndex(
      (b) => b.id === req.params.id || b.bookingNumber === req.params.id,
    );
    if (idx === -1) {
      res.status(404).json({ error: 'الحجز غير موجود.' });
      return;
    }

    const current = store.bookings[idx];
    const now = new Date();
    const nowIso = now.toISOString();
    const actor = parsed.data.actor?.trim() || 'مدير العمليات';
    const headerKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key'].trim()
        : '';
    const idempotencyKey =
      parsed.data.idempotencyKey?.trim() ||
      headerKey ||
      `ext_${crypto.randomBytes(6).toString('hex')}`;

    // Idempotency check: prevent duplicate extension submissions from double-clicks or retries
    const duplicate = (current.extensions ?? []).find(
      (e) => e.idempotencyKey && e.idempotencyKey === idempotencyKey,
    );
    if (duplicate) {
      const events = store.bookingEvents.filter((e) => e.bookingId === current.id);
      const notifications = store.notifications.filter((n) => n.bookingId === current.id);
      const customer = store.customers.find((c) => c.id === current.customerId) ?? null;
      res.json({
        ok: true,
        deduplicated: true,
        mode: duplicate.syncState ?? 'pending_official_confirmation',
        officialApiSupported: false,
        booking: withRawStatus(current),
        extension: duplicate,
        events,
        notifications,
        customer,
        message: 'تم تسجيل طلب التمديد مسبقاً (تم منع التكرار تلقائياً).',
      });
      return;
    }

    if (inFlightExtensionBookings.has(current.id)) {
      res.status(409).json({
        error: 'يوجد طلب تمديد قيد المعالجة لهذا الحجز حالياً. يرجى الانتظار.',
      });
      return;
    }

    // Version conflict check against stale UI state
    if (
      parsed.data.expectedFingerprint &&
      current.dataFingerprint &&
      parsed.data.expectedFingerprint !== current.dataFingerprint
    ) {
      res.status(409).json({
        error: 'تم تحديث بيانات الحجز مؤخراً من المصدر. يرجى مراجعة أحدث نسخة قبل إرسال طلب التمديد.',
        latestBooking: withRawStatus(current),
      });
      return;
    }

    // Strict eligibility check (excludes completed, FINISHED_BY_DRIVER, cancelled, rejected, CREATED)
    const eligibility = getBookingExtensionEligibility(current, now);
    if (!eligibility.eligible) {
      res.status(400).json({
        error: eligibility.reason ?? 'هذا الحجز غير مؤهل لتمديد الموعد.',
      });
      return;
    }

    const parsedNewDate = new Date(parsed.data.newDate);
    if (Number.isNaN(parsedNewDate.getTime())) {
      res.status(400).json({ error: 'صيغة الموعد الجديد غير صالحة.' });
      return;
    }
    const newDateIso = parsedNewDate.toISOString();
    const targetField = parsed.data.targetField ?? eligibility.targetField;
    const currentTargetIso = targetField === 'pickupAt' ? current.pickupAt : current.dropoffAt;
    const currentTargetMs = new Date(currentTargetIso).getTime();

    if (parsedNewDate.getTime() === currentTargetMs) {
      res.status(400).json({ error: 'الموعد الجديد مطابق للموعد الحالي. اختر موعداً مختلفاً.' });
      return;
    }

    inFlightExtensionBookings.add(current.id);
    try {
      const durationHours = Math.max(
        1,
        Math.round(Math.abs(parsedNewDate.getTime() - currentTargetMs) / 3600_000),
      );
      const extRecord: BookingExtensionRecord = {
        id: `ext_${crypto.randomBytes(6).toString('hex')}`,
        extendedAt: nowIso,
        previousDropoffAt: currentTargetIso,
        // IMPORTANT: Preserve original official date untouched until Rental Gate confirms the update!
        newDropoffAt: currentTargetIso,
        requestedNewDropoffAt: newDateIso,
        targetField,
        durationHours,
        note: parsed.data.note,
        actor,
        status: 'pending',
        source: 'operator_local',
        syncState: 'pending_official_confirmation',
        idempotencyKey,
        apiResponseSummary:
          'واجهة Rental Gate الموثقة تدعم القراءة فقط (GET /reservations/filter) — تم حفظ الطلب كطلب تمديد داخلي بانتظار التأكيد الرسمي دون تعديل الموعد الرسمي.',
        recordedAt: nowIso,
      };

      const updated: Booking = {
        ...current,
        extensions: [...(current.extensions ?? []), extRecord],
      };
      updated.dataFingerprint = computeBookingFingerprint(updated);
      store.bookings[idx] = updated;

      addBookingEvent(
        updated.id,
        'extension_requested',
        `طلب تمديد داخلي (${targetField === 'pickupAt' ? 'موعد الاستلام' : 'موعد التسليم'}) بانتظار التأكيد الرسمي — السبب: ${parsed.data.note}`,
        actor,
        currentTargetIso,
        newDateIso,
      );

      const notifResult = emitUniqueNotification(store.notifications, {
        uniqueKey: `${updated.id}::extension_requested::${extRecord.id}`,
        eventType: 'extension_requested',
        severity: 'warning',
        title: `طلب تمديد حجز #${updated.bookingNumber} (معلق)`,
        message: `تم طلب موعد جديد بانتظار التأكيد الرسمي في Rental Gate. السبب: ${parsed.data.note}`,
        bookingId: updated.id,
        bookingNumber: updated.bookingNumber,
        createdAt: nowIso,
        detail: 'طلب تمديد داخلي محفوظ دون تعديل الموعد الرسمي',
      });
      store.notifications = notifResult.list;

      addAuditLog(
        'BOOKING_EXTENSION_REQUESTED',
        'booking_extensions',
        `تسجيل طلب تمديد معلق للحجز #${updated.bookingNumber} مع الحفاظ على الموعد الرسمي.`,
        actor,
        updated.id,
      );

      await persistBooking(updated);
      await persistBookingExtension(updated.id, extRecord);
      await persistLatestBookingEvent(store.bookingEvents[0]);
      await syncNotificationsSnapshot(store.notifications);
      await persistLatestAuditLog(store.auditLogs[0]);

      const events = store.bookingEvents.filter((e) => e.bookingId === updated.id);
      const notifications = store.notifications.filter((n) => n.bookingId === updated.id);
      const customer = store.customers.find((c) => c.id === updated.customerId) ?? null;

      res.status(201).json({
        ok: true,
        deduplicated: false,
        mode: 'pending_official_confirmation',
        officialApiSupported: false,
        booking: withRawStatus(updated),
        extension: extRecord,
        events,
        notifications,
        customer,
        message:
          'تم حفظ طلب التمديد الداخلي بانتظار التأكيد الرسمي في Rental Gate (الموعد الرسمي لم يتغير بعد).',
      });
    } finally {
      inFlightExtensionBookings.delete(current.id);
    }
  }),
);

// Resolve a pending extension request after official Rental Gate confirmation or rejection
app.post(
  '/api/bookings/:id/extensions/:extensionId/resolve',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      action: z.enum(['confirm', 'reject']),
      confirmedDate: z.string().max(64).optional(),
      apiReference: z.string().max(120).optional(),
      note: z.string().max(1000).optional(),
      actor: z.string().max(120).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات تحديث طلب التمديد غير صالحة.' });
      return;
    }

    const idx = store.bookings.findIndex(
      (b) => b.id === req.params.id || b.bookingNumber === req.params.id,
    );
    if (idx === -1) {
      res.status(404).json({ error: 'الحجز غير موجود.' });
      return;
    }

    const current = store.bookings[idx];
    const extList = current.extensions ?? [];
    const extIdx = extList.findIndex((e) => e.id === req.params.extensionId);
    if (extIdx === -1) {
      res.status(404).json({ error: 'سجل طلب التمديد غير موجود.' });
      return;
    }

    const targetExt = extList[extIdx];
    if (targetExt.status !== 'pending') {
      res.status(409).json({ error: 'تم البت في طلب التمديد هذا مسبقاً.' });
      return;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const actor = parsed.data.actor?.trim() || 'مدير العمليات';
    const updated: Booking = { ...current };
    let nextExt: BookingExtensionRecord;

    if (parsed.data.action === 'confirm') {
      const confirmedIso = parsed.data.confirmedDate
        ? toValidIsoOrNull(parsed.data.confirmedDate)
        : toValidIsoOrNull(targetExt.requestedNewDropoffAt ?? targetExt.newDropoffAt);
      if (!confirmedIso) {
        res.status(400).json({
          errorCode: 'INVALID_CONFIRMED_DATE',
          error: 'صيغة الموعد المؤكد غير صالحة.',
        });
        return;
      }

      const targetField = targetExt.targetField ?? 'dropoffAt';
      if (targetField === 'pickupAt') {
        updated.pickupAt = confirmedIso;
      } else {
        if (!updated.originalDropoffAt) {
          updated.originalDropoffAt = current.dropoffAt;
        }
        updated.dropoffAt = confirmedIso;
      }
      updated.extensionStatus = 'source_extended';

      nextExt = {
        ...targetExt,
        newDropoffAt: confirmedIso,
        confirmedOfficialDate: confirmedIso,
        confirmedAt: nowIso,
        status: 'confirmed',
        syncState: 'synced_official',
        apiReference: parsed.data.apiReference?.trim() || targetExt.apiReference,
        apiResponseSummary:
          parsed.data.note?.trim() || 'تم تأكيد التعديل الرسمي ومطابقة الموعد.',
      };

      const nextExtensions = [...extList];
      nextExtensions[extIdx] = nextExt;
      updated.extensions = nextExtensions;
      updated.dataFingerprint = computeBookingFingerprint(updated);
      store.bookings[idx] = updated;

      const stillOverdue = isBookingOverdue(updated, now);

      addBookingEvent(
        updated.id,
        'extension_confirmed',
        `تم تأكيد تمديد الحجز #${updated.bookingNumber} رسمياً إلى ${confirmedIso}.`,
        actor,
        targetExt.previousDropoffAt,
        confirmedIso,
      );
      if (!stillOverdue) {
        addBookingEvent(
          updated.id,
          'overdue_resolved',
          `تم إنهاء حالة التأخر للحجز #${updated.bookingNumber} بعد تأكيد الموعد الجديد.`,
          actor,
          'overdue',
          'on_schedule',
        );
      }

      store.notifications = reconcileBookingNotifications(
        store.notifications,
        updated,
        nowIso,
        store.settings.schedule.reminderLeadMinutes,
        store.settings.schedule.primaryTimezone,
      );
      store.notifications = emitUniqueNotification(store.notifications, {
        uniqueKey: `${updated.id}::extension_confirmed::${nextExt.id}`,
        eventType: 'extension_confirmed',
        severity: 'info',
        title: `تأكيد تمديد الحجز #${updated.bookingNumber}`,
        message: `تم تأكيد الموعد الجديد رسمياً (${confirmedIso}).`,
        bookingId: updated.id,
        bookingNumber: updated.bookingNumber,
        createdAt: nowIso,
      }).list;
      store.notifications = emitUniqueNotification(store.notifications, {
        uniqueKey: `${updated.id}::booking_date_changed::${nextExt.id}`,
        eventType: 'booking_date_changed',
        severity: 'info',
        title: `تغيير موعد الحجز #${updated.bookingNumber}`,
        message: `الموعد المحدّث للحجز أصبح ${confirmedIso} مع حفظ الحالة الرسمية الأصلية.`,
        bookingId: updated.id,
        bookingNumber: updated.bookingNumber,
        createdAt: nowIso,
      }).list;
      store.notifications = emitUniqueNotification(store.notifications, {
        uniqueKey: `${updated.id}::${stillOverdue ? 'overdue_remains_active' : 'overdue_resolved'}::${nextExt.id}`,
        eventType: stillOverdue ? 'overdue_remains_active' : 'overdue_resolved',
        severity: stillOverdue ? 'warning' : 'info',
        title: stillOverdue
          ? `الحجز #${updated.bookingNumber} لا يزال متأخراً`
          : `انتهى تأخر الحجز #${updated.bookingNumber}`,
        message: stillOverdue
          ? `رغم تأكيد التمديد، الموعد المؤكد لا يزال في الماضي.`
          : `أصبح الحجز ضمن الموعد بعد إعادة حساب حالة التأخر.`,
        bookingId: updated.id,
        bookingNumber: updated.bookingNumber,
        createdAt: nowIso,
      }).list;
    } else {
      nextExt = {
        ...targetExt,
        status: 'rejected',
        syncState: 'rejected',
        apiResponseSummary: parsed.data.note?.trim() || 'تم رفض طلب التمديد مع بقاء الموعد الرسمي دون تغيير.',
      };
      const nextExtensions = [...extList];
      nextExtensions[extIdx] = nextExt;
      updated.extensions = nextExtensions;
      updated.dataFingerprint = computeBookingFingerprint(updated);
      store.bookings[idx] = updated;

      addBookingEvent(
        updated.id,
        'extension_rejected',
        `تم رفض طلب تمديد الحجز #${updated.bookingNumber}. الموعد الرسمي محفوظ دون تغيير.`,
        actor,
        targetExt.requestedNewDropoffAt,
        targetExt.previousDropoffAt,
      );
      store.notifications = emitUniqueNotification(store.notifications, {
        uniqueKey: `${updated.id}::extension_rejected::${nextExt.id}`,
        eventType: 'extension_rejected',
        severity: 'warning',
        title: `رُفض طلب تمديد الحجز #${updated.bookingNumber}`,
        message: nextExt.apiResponseSummary ?? 'بقي الموعد الرسمي كما هو.',
        bookingId: updated.id,
        bookingNumber: updated.bookingNumber,
        createdAt: nowIso,
      }).list;
    }

    addAuditLog(
      parsed.data.action === 'confirm' ? 'BOOKING_EXTENSION_CONFIRMED' : 'BOOKING_EXTENSION_REJECTED',
      'booking_extensions',
      `${parsed.data.action === 'confirm' ? 'تأكيد' : 'رفض'} طلب التمديد للحجز #${updated.bookingNumber}.`,
      actor,
      updated.id,
    );

    await persistBooking(updated);
    await persistBookingExtension(updated.id, nextExt);
    await persistLatestBookingEvent(store.bookingEvents[0]);
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);

    const events = store.bookingEvents.filter((e) => e.bookingId === updated.id);
    const notifications = store.notifications.filter((n) => n.bookingId === updated.id);
    const customer = store.customers.find((c) => c.id === updated.customerId) ?? null;

    res.json({
      ok: true,
      booking: withRawStatus(updated),
      extension: nextExt,
      events,
      notifications,
      customer,
    });
  }),
);

// ============================================================
// SAVED FILTERS & VIEWS
// ============================================================
app.get('/api/filters', requireAuthIfEnforced, (_req, res) => {
  res.json({ filters: store.savedFilters, views: store.savedViews });
});

app.post(
  '/api/filters',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const rangeSchema = z.object({
      from: z.string().max(40).optional(),
      to: z.string().max(40).optional(),
    });
    const filterQuerySchema = z.object({
      combinator: z.enum(['AND', 'OR']),
      conditions: z
        .array(
          z.object({
            id: z.string().max(64),
            field: z.enum([
              'bookingNumber',
              'customerName',
              'customerPhone',
              'customerNationalId',
              'bookingStatus',
              'pickupExecutionStatus',
              'dropoffExecutionStatus',
              'extensionStatus',
              'vehicleBranch',
              'paymentStatus',
            ]),
            operator: z.enum(['contains', 'equals', 'not_equals']),
            value: z.string().max(120),
          }),
        )
        .max(20),
      createdRange: rangeSchema,
      pickupRange: rangeSchema,
      dropoffRange: rangeSchema,
    });
    const schema = z.object({
      name: z.string().min(2).max(80),
      shared: z.boolean().default(false),
      query: filterQuerySchema,
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات الفلتر أو اسمه غير صالحة (حرفان على الأقل).' });
      return;
    }
    const nowIso = new Date().toISOString();
    const filter = {
      id: `flt_${crypto.randomBytes(3).toString('hex')}`,
      name: parsed.data.name.trim(),
      shared: parsed.data.shared,
      query: parsed.data.query as AdvancedFilterQuery,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.savedFilters.unshift(filter);
    addAuditLog('FILTER_SAVED', 'saved_filters', `حفظ الفلتر "${filter.name}".`, 'مدير العمليات', filter.id);
    await persistSavedFilter(filter);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.status(201).json({ filter });
  }),
);

app.delete(
  '/api/filters/:id',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const idx = store.savedFilters.findIndex((f) => f.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'الفلتر غير موجود.' });
      return;
    }
    const [removed] = store.savedFilters.splice(idx, 1);
    addAuditLog('FILTER_DELETED', 'saved_filters', `حذف الفلتر "${removed.name}".`, 'مدير العمليات', removed.id);
    await deleteSavedFilter(removed.id);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true });
  }),
);

// ============================================================
// CUSTOMERS & SAFE DEDUPLICATION / MERGE
// ============================================================
app.get('/api/customers', requireAuthIfEnforced, (req, res) => {
  const now = new Date();
  const search = convertArabicDigits(String(req.query.search || '')).trim().toLowerCase();

  const enriched = store.customers
    .map((c) => {
      const custBookings = store.bookings.filter((b) => b.customerId === c.id);
      const sorted = [...custBookings].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const completed = custBookings.filter((b) => b.bookingStatus === 'completed').length;
      const cancelled = custBookings.filter((b) => b.bookingStatus === 'cancelled').length;
      const rejected = custBookings.filter((b) => b.bookingStatus === 'rejected').length;
      const active = custBookings.filter(
        (b) =>
          !isCreatedBooking(b) &&
          b.bookingStatus !== 'cancelled' &&
          b.bookingStatus !== 'rejected' &&
          b.bookingStatus !== 'completed',
      ).length;
      const overdue = custBookings.filter((b) => isBookingOverdue(b, now)).length;
      const companySet = new Set<string>();
      let totalAmount = 0;
      let hasAmount = false;
      let currency: string | null = null;
      for (const b of custBookings) {
        const company = b.vehicle?.companyName?.trim() || b.vehicle?.branch?.trim();
        if (company) companySet.add(company);
        if (typeof b.payment?.totalAmount === 'number' && Number.isFinite(b.payment.totalAmount)) {
          totalAmount += b.payment.totalAmount;
          hasAmount = true;
          if (!currency && b.payment.currency) currency = b.payment.currency;
        }
      }
      const bookingIds = new Set(custBookings.map((b) => b.id));
      const events = store.bookingEvents
        .filter((ev) => bookingIds.has(ev.bookingId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 60);

      return {
        ...c,
        stats: {
          totalBookings: custBookings.length,
          active,
          completed,
          cancelled,
          rejected,
          overdue,
          totalAmount: hasAmount ? Number(totalAmount.toFixed(2)) : null,
          currency,
          companies: Array.from(companySet),
          firstBookingAt: sorted[0]?.createdAt ?? null,
          lastBookingAt: sorted[sorted.length - 1]?.createdAt ?? null,
        },
        bookings: custBookings,
        events,
      };
    })
    .filter((c) => {
      if (!search) return true;
      return convertArabicDigits(
        `${c.fullName} ${c.phoneRaw} ${c.phoneNormalized} ${c.nationalId ?? ''} ${c.email ?? ''}`,
      )
        .toLowerCase()
        .includes(search);
    });

  const duplicates: Array<{
    primary: Customer;
    duplicate: Customer;
    matchReason: 'national_id' | 'normalized_phone';
  }> = [];
  for (let i = 0; i < store.customers.length; i++) {
    for (let j = i + 1; j < store.customers.length; j++) {
      const a = store.customers[i];
      const b = store.customers[j];
      if (a.nationalId && b.nationalId && a.nationalId === b.nationalId) {
        duplicates.push({ primary: a, duplicate: b, matchReason: 'national_id' });
      } else if (a.phoneNormalized && b.phoneNormalized && a.phoneNormalized === b.phoneNormalized) {
        duplicates.push({ primary: a, duplicate: b, matchReason: 'normalized_phone' });
      }
    }
  }

  res.json({
    customers: enriched,
    duplicates,
    mergeHistory: store.customerMerges,
  });
});

app.post(
  '/api/customers/merge',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      primaryCustomerId: z.string().min(1),
      duplicateCustomerId: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'معرفات العملاء غير صالحة.' });
      return;
    }

    const { primaryCustomerId, duplicateCustomerId } = parsed.data;
    if (primaryCustomerId === duplicateCustomerId) {
      res.status(400).json({ error: 'لا يمكن دمج العميل مع نفسه.' });
      return;
    }

    const primary = store.customers.find((c) => c.id === primaryCustomerId);
    const dupIdx = store.customers.findIndex((c) => c.id === duplicateCustomerId);
    if (!primary || dupIdx === -1) {
      res.status(404).json({ error: 'أحد سجلات العملاء غير موجود.' });
      return;
    }
    const duplicate = store.customers[dupIdx];

    let matchReason: 'national_id' | 'normalized_phone' | null = null;
    if (primary.nationalId && duplicate.nationalId && primary.nationalId === duplicate.nationalId) {
      matchReason = 'national_id';
    } else if (
      primary.phoneNormalized &&
      duplicate.phoneNormalized &&
      primary.phoneNormalized === duplicate.phoneNormalized
    ) {
      matchReason = 'normalized_phone';
    }

    if (!matchReason) {
      res.status(422).json({
        error: 'تم رفض الدمج: لا يُسمح بالدمج بناءً على تشابه الأسماء فقط؛ يجب تطابق رقم الهوية أو الجوال الموحد.',
      });
      return;
    }

    const transferredBookings: Booking[] = [];
    for (const b of store.bookings) {
      if (b.customerId === duplicate.id) {
        b.customerId = primary.id;
        transferredBookings.push(b);
      }
    }
    primary.mergedFromIds = [...(primary.mergedFromIds ?? []), duplicate.id];
    if (!primary.nationalId && duplicate.nationalId) primary.nationalId = duplicate.nationalId;
    if (!primary.email && duplicate.email) primary.email = duplicate.email;
    primary.updatedAt = new Date().toISOString();

    store.customers.splice(dupIdx, 1);

    const mergeRec = {
      id: `mrg_${crypto.randomBytes(3).toString('hex')}`,
      primaryCustomerId: primary.id,
      mergedCustomerId: duplicate.id,
      matchReason,
      mergedBy: 'مدير العمليات',
      mergedAt: new Date().toISOString(),
      transferredBookingsCount: transferredBookings.length,
    };
    store.customerMerges.unshift(mergeRec);
    addAuditLog(
      'CUSTOMER_MERGED',
      'customers',
      `تم دمج العميل (${duplicate.fullName}) في (${primary.fullName}) بسبب تطابق ${matchReason === 'national_id' ? 'رقم الهوية' : 'رقم الجوال الموحد'} ونقل ${transferredBookings.length} حجز.`,
      'مدير العمليات',
      primary.id,
    );

    await persistCustomer(primary);
    for (const b of transferredBookings) {
      await persistBooking(b);
    }
    await deleteCustomerById(duplicate.id);
    await persistCustomerMerge(mergeRec);
    await persistLatestAuditLog(store.auditLogs[0]);

    res.json({ ok: true, merge: mergeRec });
  }),
);

// ============================================================
// RENTAL GATE INTEGRATION & ENCRYPTED TOKEN MANAGEMENT
// ============================================================
app.get('/api/integration', requireAuthIfEnforced, (_req, res) => {
  res.json({
    ...store.integration,
    encryptionAlgorithm: 'AES-256-GCM',
    encryptionKeySource: isEncryptionKeyFromEnv() ? 'environment' : 'ephemeral_memory',
    databaseMode: getDatabaseMode(),
  });
});

app.post(
  '/api/integration/test',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      baseUrl: z.string().min(8).optional(),
      candidateToken: z.string().optional(),
      authScheme: z.enum(['Bearer', 'API-Key']).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات اختبار الاتصال غير صالحة.' });
      return;
    }

    const rawBaseUrl = parsed.data.baseUrl?.trim() || store.integration.baseUrl;
    const urlCheck = validateRentalGateBaseUrl(rawBaseUrl);
    if (!urlCheck.valid || !urlCheck.normalized) {
      res.status(400).json({ error: urlCheck.error ?? 'عنوان Rental Gate API غير صالح.' });
      return;
    }

    const authScheme = parsed.data.authScheme ?? store.integration.authScheme;
    const candidateToken = parsed.data.candidateToken?.trim();
    let tokenToTest = candidateToken;
    if (!tokenToTest && store.encryptedCredential) {
      tokenToTest = tryDecryptSecret(store.encryptedCredential) ?? undefined;
      if (!tokenToTest) {
        res.status(422).json({
          error: 'تعذر فك تشفير التوكن المحفوظ (ربما تغيّر TOKEN_ENCRYPTION_KEY). يرجى إعادة إدخال التوكن.',
        });
        return;
      }
    }
    if (!tokenToTest) {
      res.status(400).json({ error: 'لا يوجد توكن محفوظ أو مُدخل للاختبار.' });
      return;
    }

    const result = await probeRentalGateConnection({
      baseUrl: urlCheck.normalized,
      token: tokenToTest,
      authScheme,
      timeoutMs: store.settings.sync.timeoutMs,
    });

    if (!candidateToken) {
      store.integration.lastTestedAt = result.testedAt;
      store.integration.lastTestResult = result;
      if (result.success) {
        store.integration.tokenStatus = 'valid';
        store.integration.lastSuccessfulConnectionAt = result.testedAt;
        syncRentalGateHealthCheck('healthy', result.latencyMs, undefined, urlCheck.normalized, authScheme);
      } else if (result.httpStatus === 401 || result.httpStatus === 403) {
        store.integration.tokenStatus = result.httpStatus === 401 ? 'expired' : 'invalid';
        pushAuthError({
          timestamp: result.testedAt,
          httpStatus: result.httpStatus,
          message:
            result.failureReason ??
            (result.httpStatus === 401 ? 'انتهت صلاحية التوكن' : 'تم رفض صلاحيات التوكن'),
          endpoint: result.endpointTested,
        });
        syncRentalGateHealthCheck('down', result.latencyMs, result.failureReason, urlCheck.normalized, authScheme);
      } else {
        syncRentalGateHealthCheck('degraded', result.latencyMs, result.failureReason, urlCheck.normalized, authScheme);
      }
      await persistIntegration(store.integration, null);
      await persistHealthChecks(store.healthChecks);
    }

    addAuditLog(
      result.success ? 'INTEGRATION_TEST_OK' : 'INTEGRATION_TEST_FAILED',
      'api_integrations',
      `اختبار اتصال Rental Gate (${result.httpStatus || 'NET'}، ${result.latencyMs}ms): ${result.success ? 'نجاح' : result.failureReason}`,
    );
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ result });
  }),
);

app.post(
  '/api/integration/token',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      baseUrl: z.string().min(8).optional(),
      token: z.string().optional(),
      authScheme: z.enum(['Bearer', 'API-Key']).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    const targetUrl = parsed.data.baseUrl?.trim() || store.integration.baseUrl;
    const urlCheck = validateRentalGateBaseUrl(targetUrl);
    if (!urlCheck.valid || !urlCheck.normalized) {
      res.status(400).json({ error: urlCheck.error });
      return;
    }

    const authScheme = parsed.data.authScheme ?? store.integration.authScheme;
    const incomingToken = parsed.data.token?.trim() || '';
    const isReplacingToken = incomingToken.length > 0;

    let tokenToVerify = incomingToken;
    if (isReplacingToken) {
      if (incomingToken.length < 6) {
        res.status(400).json({ error: 'التوكن المدخل قصير جداً.' });
        return;
      }
    } else if (store.encryptedCredential && store.integration.hasToken) {
      const decrypted = tryDecryptSecret(store.encryptedCredential);
      if (!decrypted) {
        res.status(422).json({
          error: 'تعذر فك تشفير التوكن المحفوظ (ربما تغيّر TOKEN_ENCRYPTION_KEY). أدخل التوكن لإعادة الحفظ.',
        });
        return;
      }
      tokenToVerify = decrypted;
    } else {
      res.status(400).json({ error: 'يرجى إدخال توكن Rental Gate قبل الحفظ.' });
      return;
    }

    const testResult = await probeRentalGateConnection({
      baseUrl: urlCheck.normalized,
      token: tokenToVerify,
      authScheme,
      timeoutMs: store.settings.sync.timeoutMs,
    });

    if (!testResult.success) {
      pushAuthError({
        timestamp: testResult.testedAt,
        httpStatus: testResult.httpStatus || undefined,
        message: isReplacingToken
          ? `رفض التوكن البديل (${maskToken(incomingToken)}): ${testResult.failureReason} — تم الاحتفاظ بالتوكن السابق.`
          : `فشل التحقق من إعدادات الاتصال المحدثة: ${testResult.failureReason}`,
        endpoint: testResult.endpointTested,
      });
      addAuditLog(
        isReplacingToken ? 'TOKEN_REPLACE_REJECTED' : 'INTEGRATION_CONFIG_REJECTED',
        'api_credentials',
        isReplacingToken
          ? 'فشل اختبار التوكن الجديد؛ تم رفض الاستبدال والإبقاء على التوكن السابق النشط.'
          : 'فشل اختبار إعدادات التكامل الجديدة؛ تم الإبقاء على الإعدادات السابقة.',
      );
      await persistIntegration(store.integration, null);
      await persistLatestAuditLog(store.auditLogs[0]);
      res.status(422).json({
        replaced: false,
        preservedPreviousToken: store.integration.hasToken,
        error:
          testResult.failureReason ??
          (isReplacingToken
            ? 'فشل التحقق من التوكن الجديد — تم الاحتفاظ بالتوكن السابق.'
            : 'فشل التحقق من عنوان API أو آلية المصادقة — لم يتم تغيير الإعدادات.'),
        testResult,
        integration: store.integration,
      });
      return;
    }

    if (isReplacingToken) {
      store.encryptedCredential = encryptSecret(incomingToken);
      store.integration.hasToken = true;
      store.integration.maskedToken = maskToken(incomingToken);
      store.integration.tokenUpdatedAt = testResult.testedAt;
    }
    store.integration.baseUrl = urlCheck.normalized;
    store.integration.authScheme = authScheme;
    store.integration.tokenStatus = 'valid';
    store.integration.lastTestedAt = testResult.testedAt;
    store.integration.lastSuccessfulConnectionAt = testResult.testedAt;
    store.integration.lastTestResult = testResult;
    syncRentalGateHealthCheck('healthy', testResult.latencyMs, undefined, urlCheck.normalized, authScheme);

    addAuditLog(
      isReplacingToken ? 'TOKEN_REPLACED_ATOMIC' : 'INTEGRATION_CONFIG_UPDATED',
      'api_credentials',
      isReplacingToken
        ? `تم تشفير واستبدال توكن Rental Gate بنجاح (${store.integration.maskedToken}).`
        : `تم تحديث إعدادات اتصال Rental Gate (${urlCheck.normalized} · ${authScheme}).`,
    );

    await persistIntegration(store.integration, isReplacingToken ? store.encryptedCredential : null);
    await persistHealthChecks(store.healthChecks);
    await persistLatestAuditLog(store.auditLogs[0]);

    res.json({
      replaced: true,
      updatedConfigOnly: !isReplacingToken,
      testResult,
      integration: store.integration,
    });
  }),
);

app.delete(
  '/api/integration/token',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    store.encryptedCredential = null;
    store.integration.hasToken = false;
    store.integration.maskedToken = null;
    store.integration.tokenStatus = 'not_configured';
    store.integration.tokenExpiresAt = undefined;
    store.integration.tokenUpdatedAt = undefined;
    store.integration.lastTestedAt = undefined;
    store.integration.lastSuccessfulConnectionAt = undefined;
    store.integration.lastTestResult = undefined;
    syncRentalGateHealthCheck(
      'degraded',
      0,
      'لم يتم تهيئة توكن Rental Gate بعد.',
      store.integration.baseUrl,
      store.integration.authScheme,
    );
    addAuditLog('TOKEN_CLEARED', 'api_credentials', 'تم حذف توكن Rental Gate المحفوظ من الخادم.');
    await persistIntegration(store.integration, null);
    await persistHealthChecks(store.healthChecks);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, integration: store.integration });
  }),
);

// ============================================================
// SYNC ENGINE & RECONCILIATION ROUTES
// ============================================================
app.get('/api/sync', requireAuthIfEnforced, (_req, res) => {
  res.json({
    jobs: store.syncJobs.slice(0, 30),
    checkpoints: store.syncCheckpoints,
    activeSyncLock: store.activeSyncLock,
    reconciliations: store.reconciliations.slice(0, 15),
    missingBookings: store.bookings.filter((b) => Boolean(b.missingFromSourceAt)),
  });
});

app.post(
  '/api/sync/trigger',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      type: z.enum(['latest', 'month', 'year', 'single', 'manual_now']),
      targetParam: z.string().max(64).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'نوع المزامنة غير صالح.' });
      return;
    }

    const syncType = parsed.data.type;
    const mode: 'all' | 'month' | 'year' | 'single' =
      syncType === 'month' || syncType === 'year' || syncType === 'single' ? syncType : 'all';

    const outcome = await runUpstreamBookingsSync({
      mode,
      jobType: syncType,
      targetParam: parsed.data.targetParam,
    });
    res.status(outcome.httpStatus).json(outcome.body);
  }),
);

app.post(
  '/api/sync/:jobId/pause',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const job = pauseSyncJob(String(req.params.jobId));
    if (!job) {
      res.status(404).json({ error: 'لا توجد عملية سحب جارية بهذا المعرف لإيقافها.' });
      return;
    }
    await persistSyncJob(job);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ job });
  }),
);

app.post(
  '/api/sync/:jobId/resume',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const job = resumeSyncJob(String(req.params.jobId));
    if (!job) {
      res.status(409).json({ error: 'تعذر استكمال العملية (غير متوقفة أو يوجد سحب آخر نشط).' });
      return;
    }
    await persistSyncJob(job);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ job });
  }),
);

app.get(
  '/api/data-quality/duplicates',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const dbAudit = await auditDatabaseDuplicates();
    const knownRaw = new Set([
      'CREATED', 'IN_PROGRESS', 'STARTED', 'FINISHED', 'FINISHED_BY_DRIVER',
      'CANCELLED', 'CANCELED', 'DECLINED', 'REJECTED', 'CONFIRMED', 'PENDING',
      'ACTIVE', 'COMPLETED', 'EXPIRED', 'PICKED_UP', 'مسحوبة', 'مسحوبه',
    ]);
    const unknownStatuses: Record<string, number> = {};
    let missingFromSourceCount = 0;
    for (const b of store.bookings) {
      if (b.missingFromSourceAt) missingFromSourceCount++;
      const rs = (b.rawStatus ?? '').trim().toUpperCase();
      if (rs && !knownRaw.has(rs)) {
        unknownStatuses[rs] = (unknownStatuses[rs] || 0) + 1;
      }
    }
    res.status(dbAudit.degraded ? 503 : 200).json({
      ...dbAudit,
      inMemoryBookings: store.bookings.length,
      inMemoryCustomers: store.customers.length,
      missingFromSourceCount,
      unknownRawStatuses: unknownStatuses,
      checkedAt: new Date().toISOString(),
    });
  }),
);

app.post(
  '/api/reconcile',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const token = store.encryptedCredential ? tryDecryptSecret(store.encryptedCredential) : null;
    if (token && store.integration.hasToken) {
      const fetchResult = await fetchAllReservationsFromRentalGate({
        baseUrl: store.integration.baseUrl,
        token,
        authScheme: store.integration.authScheme,
        timeoutMs: Math.max(store.settings.sync.timeoutMs, 15000),
      });
      if (!fetchResult.ok) {
        res.status(
          fetchResult.httpStatus === 401 ||
          fetchResult.httpStatus === 403 ||
          fetchResult.httpStatus === 429
            ? fetchResult.httpStatus
            : 502,
        ).json({
          ok: false,
          mode: 'live_api_failed',
          error: fetchResult.error ?? 'تعذّر جلب بيانات Rental Gate لإجراء المطابقة الفعلية.',
          hint: fetchResult.hint,
        });
        return;
      }
      const report = reconcileAgainstSourceRecords(fetchResult.reservations, store.bookings, {
        countSource: fetchResult.countSource,
        truncated: Boolean(fetchResult.truncated),
        expectedTotalFromApi: fetchResult.totalElementsExpected,
      });
      await persistReconciliation(report.record);
      await syncNotificationsSnapshot(store.notifications);
      await persistLatestAuditLog(store.auditLogs[0]);
      res.json({
        mode: 'live_api',
        countSource: report.record.countSource,
        passSummaries: fetchResult.passSummaries,
        record: report.record,
        exactMatches: report.exactMatches,
        fieldDiscrepancies: report.fieldDiscrepancies,
        onlyInSource: report.onlyInSource,
        onlyInLocal: report.onlyInLocal,
        truncated: Boolean(fetchResult.truncated),
        warnings: fetchResult.warnings,
      });
      return;
    }

    const record = runReconciliation();
    await persistReconciliation(record);
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({
      mode: 'local_only',
      note: 'لم يتم إعداد توكن Rental Gate؛ تم تنفيذ فحص سلامة محلي فقط دون مطابقة المصدر.',
      record,
    });
  }),
);

// ============================================================
// NOTIFICATIONS CENTER
// ============================================================
app.get('/api/notifications', requireAuthIfEnforced, (_req, res) => {
  const excludedIds = getExcludedNotificationBookingIdSet();
  const visible = store.notifications.filter(
    (n) => !(n.bookingId && excludedIds.has(n.bookingId)),
  );
  res.json({
    notifications: visible.slice(0, 80),
    unreadCount: visible.filter((n) => !n.readAt && !n.cancelledAt).length,
  });
});

app.post(
  '/api/notifications/:id/read',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const notif = store.notifications.find((n) => n.id === req.params.id);
    if (!notif) {
      res.status(404).json({ error: 'التنبيه غير موجود.' });
      return;
    }
    const nowIso = new Date().toISOString();
    notif.readAt = notif.readAt ?? nowIso;
    notif.acknowledgedAt = nowIso;
    await syncNotificationsSnapshot(store.notifications);
    res.json({ notification: notif });
  }),
);

app.post(
  '/api/notifications/:id/unread',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const notif = store.notifications.find((n) => n.id === req.params.id);
    if (!notif) {
      res.status(404).json({ error: 'التنبيه غير موجود.' });
      return;
    }
    notif.readAt = undefined;
    notif.acknowledgedAt = undefined;
    await syncNotificationsSnapshot(store.notifications);
    res.json({ notification: notif });
  }),
);

app.delete(
  '/api/notifications/:id',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const idx = store.notifications.findIndex((n) => n.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'التنبيه غير موجود.' });
      return;
    }
    const [removed] = store.notifications.splice(idx, 1);
    addAuditLog('notifications.delete', 'system', `تم حذف الإشعار: ${removed.title}`);
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, deletedId: removed.id });
  }),
);

app.post(
  '/api/notifications/bulk',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      action: z.enum(['read', 'unread', 'delete', 'clear_read']),
      ids: z.array(z.string().min(1)).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'طلب الإجراء الجماعي غير صالح.' });
      return;
    }

    const { action, ids } = parsed.data;
    const nowIso = new Date().toISOString();
    const idSet = new Set(ids ?? []);
    let affected = 0;

    if (action === 'clear_read') {
      const before = store.notifications.length;
      store.notifications = store.notifications.filter((n) => !n.readAt && !n.cancelledAt);
      affected = before - store.notifications.length;
      if (affected > 0) {
        addAuditLog('notifications.clear_read', 'system', `تم مسح ${affected} إشعار مقروء/ملغى.`);
        await syncNotificationsSnapshot(store.notifications);
        await persistLatestAuditLog(store.auditLogs[0]);
      }
      res.json({ ok: true, affected });
      return;
    }

    if (idSet.size === 0) {
      res.status(400).json({ error: 'يرجى تحديد إشعار واحد على الأقل.' });
      return;
    }

    if (action === 'delete') {
      const before = store.notifications.length;
      store.notifications = store.notifications.filter((n) => !idSet.has(n.id));
      affected = before - store.notifications.length;
      if (affected > 0) {
        addAuditLog('notifications.bulk_delete', 'system', `تم حذف ${affected} إشعار بشكل دائم.`);
        await persistLatestAuditLog(store.auditLogs[0]);
      }
    } else if (action === 'read') {
      for (const n of store.notifications) {
        if (idSet.has(n.id) && !n.readAt) {
          n.readAt = nowIso;
          n.acknowledgedAt = nowIso;
          affected++;
        }
      }
    } else if (action === 'unread') {
      for (const n of store.notifications) {
        if (idSet.has(n.id) && (n.readAt || n.acknowledgedAt)) {
          n.readAt = undefined;
          n.acknowledgedAt = undefined;
          affected++;
        }
      }
    }

    await syncNotificationsSnapshot(store.notifications);
    res.json({ ok: true, affected });
  }),
);

app.post(
  '/api/notifications/read-all',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const nowIso = new Date().toISOString();
    for (const n of store.notifications) {
      if (!n.cancelledAt && !n.readAt) {
        n.readAt = nowIso;
        n.acknowledgedAt = nowIso;
      }
    }
    await syncNotificationsSnapshot(store.notifications);
    res.json({ ok: true });
  }),
);

// ============================================================
// SYSTEM HEALTH, INCIDENTS, AUDIT LOGS & BACKUP/RESTORE
// ============================================================
app.get('/api/health', requireAuthIfEnforced, (_req, res) => {
  res.json({
    checks: store.healthChecks,
    incidents: store.incidents,
    auditLogs: store.auditLogs.slice(0, 60),
    databaseMode: getDatabaseMode(),
  });
});

app.get('/api/perf/metrics', requireAuthIfEnforced, (_req, res) => {
  res.json({
    server: getServerPerfSnapshot(),
    databasePool: getPoolStats(),
    databaseMode: getDatabaseMode(),
    rentalGateCircuitBreaker: getRentalGateCircuitState(),
    bookingsInMemory: store.bookings.length,
    customersInMemory: store.customers.length,
    serverless: isServerless(),
  });
});

app.post(
  '/api/health/run',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const nowIso = new Date().toISOString();
    let apiStatus: 'healthy' | 'degraded' | 'down' = 'healthy';
    let apiLatency = 85;
    let apiFailure: string | undefined;

    if (store.encryptedCredential && store.integration.hasToken) {
      const decrypted = tryDecryptSecret(store.encryptedCredential);
      if (!decrypted) {
        apiStatus = 'down';
        apiFailure = 'تعذر فك تشفير توكن Rental Gate — يرجى إعادة حفظه.';
      } else {
        const probe = await probeRentalGateConnection({
          baseUrl: store.integration.baseUrl,
          token: decrypted,
          authScheme: store.integration.authScheme,
          timeoutMs: store.settings.sync.timeoutMs,
        });
        apiLatency = probe.latencyMs;
        if (!probe.success) {
          apiStatus = probe.httpStatus === 401 || probe.httpStatus === 403 ? 'down' : 'degraded';
          apiFailure = probe.failureReason;
        }
      }
    } else {
      apiStatus = 'degraded';
      apiLatency = 0;
      apiFailure = 'لم يتم تهيئة توكن Rental Gate بعد — أضفه من الإعدادات ثم تكامل Rental Gate.';
    }

    const dbConfigured = isDatabaseConfigured();
    const dbPing = dbConfigured ? await pingDatabase() : null;

    for (const item of store.healthChecks) {
      item.checkedAt = nowIso;
      if (item.service === 'rental_gate_api') {
        item.status = apiStatus;
        item.latencyMs = apiLatency;
        item.failureReason = apiFailure;
      } else if (item.service === 'database') {
        if (dbConfigured && dbPing) {
          item.latencyMs = dbPing.latencyMs;
          item.status = dbPing.connected ? 'healthy' : 'down';
          item.failureReason = dbPing.error;
          item.technicalDetails = dbPing.connected
            ? `PostgreSQL متصل فعلياً (SELECT 1 خلال ${dbPing.latencyMs}ms)`
            : 'تعذر الاتصال بقاعدة البيانات PostgreSQL';
        } else {
          item.latencyMs = 1;
          item.status = 'healthy';
          item.failureReason = undefined;
          item.technicalDetails = 'وضع التشغيل المحلي في الذاكرة (اضبط DATABASE_URL للربط مع PostgreSQL)';
        }
      } else if (item.service === 'sync_engine') {
        item.latencyMs = 9;
        item.status = store.syncJobs[0]?.status === 'failed' ? 'degraded' : 'healthy';
      } else if (item.service === 'authentication') {
        item.status = isEncryptionKeyFromEnv() ? 'healthy' : 'degraded';
        item.failureReason = isEncryptionKeyFromEnv()
          ? undefined
          : 'TOKEN_ENCRYPTION_KEY غير مضبوط — يُنصح بتعيينه للإنتاج على Vercel.';
      }
    }
    addAuditLog('HEALTH_CHECK_RUN', 'system_health_checks', 'تم تنفيذ فحص شامل لصحة مكونات TOP GUN الثمانية.');
    await persistHealthChecks(store.healthChecks);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ checks: store.healthChecks, databaseMode: getDatabaseMode() });
  }),
);

app.patch(
  '/api/incidents/:id',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      status: z.enum(['open', 'investigating', 'resolved']),
      resolutionNotes: z.string().max(500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات تحديث الحادثة غير صالحة.' });
      return;
    }
    const inc = store.incidents.find((i) => i.id === req.params.id);
    if (!inc) {
      res.status(404).json({ error: 'الحادثة غير موجودة.' });
      return;
    }
    inc.status = parsed.data.status;
    if (parsed.data.resolutionNotes !== undefined) inc.resolutionNotes = parsed.data.resolutionNotes;
    if (inc.status === 'resolved') inc.resolvedAt = new Date().toISOString();
    addAuditLog('INCIDENT_UPDATED', 'incidents', `تحديث حالة الحادثة ${inc.id} إلى ${inc.status}.`, 'مدير العمليات', inc.id);
    await persistIncident(inc);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ incident: inc });
  }),
);

// ============================================================
// SETTINGS & BACKUP / RESTORE
// ============================================================
app.get('/api/settings', requireAuthIfEnforced, (_req, res) => {
  res.json({ settings: store.settings });
});

app.put(
  '/api/settings',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      general: z
        .object({
          systemName: z.string().min(2).max(40).optional(),
          theme: z.enum(['dark', 'light']).optional(),
          primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
          fontSize: z.enum(['sm', 'md', 'lg']).optional(),
          tableDensity: z.enum(['compact', 'comfortable']).optional(),
          glassIntensity: z.enum(['subtle', 'medium', 'high']).optional(),
          reduceMotion: z.boolean().optional(),
          defaultPageSize: z.number().int().min(10).max(500).optional(),
          dashboardCardOrder: z.array(z.string()).optional(),
          dashboardHiddenCards: z.array(z.string()).optional(),
        })
        .optional(),
      schedule: z
        .object({
          reminderLeadMinutes: z.number().int().min(1).max(120).optional(),
          weekStartDay: z.union([z.literal(0), z.literal(1), z.literal(6)]).optional(),
          primaryTimezone: z.string().min(3).optional(),
          secondaryTimezone: z.string().min(3).optional(),
          timezoneDisplay: z.enum(['both', 'riyadh', 'cairo']).optional(),
          clockFormat: z.enum(['12h', '24h']).optional(),
          localAutoExtensionEnabled: z.boolean().optional(),
          localAutoExtensionGraceMinutes: z.number().int().min(5).max(240).optional(),
        })
        .optional(),
      calling: z
        .object({
          dialPrefix: z.string().max(4).optional(),
          saudiLocalPrefix: z.string().max(4).optional(),
          internationalPrefix: z.string().max(4).optional(),
          supportedCountries: z.array(z.string()).optional(),
        })
        .optional(),
      sync: z
        .object({
          intervalSeconds: z.number().int().min(15).max(3600).optional(),
          batchSize: z.number().int().min(10).max(500).optional(),
          maxRetries: z.number().int().min(1).max(10).optional(),
          timeoutMs: z.number().int().min(1000).max(60000).optional(),
          retryBackoffBaseMs: z.number().int().min(200).max(10000).optional(),
          autoSyncEnabled: z.boolean().optional(),
        })
        .optional(),
      notifications: z
        .object({
          soundEnabled: z.boolean().optional(),
          desktopEnabled: z.boolean().optional(),
          webPushEnabled: z.boolean().optional(),
          refreshIntervalSeconds: z.number().int().min(5).max(300).optional(),
        })
        .optional(),
      monitor: z
        .object({
          visibleCards: z.array(z.string()).optional(),
          cardOrder: z.array(z.string()).optional(),
          cardSize: z.enum(['compact', 'normal', 'large']).optional(),
          upcomingCount: z.number().int().min(3).max(20).optional(),
          radarRangeHours: z.number().int().min(1).max(168).optional(),
          radarSpeed: z.enum(['slow', 'normal', 'fast']).optional(),
          radarEffectsEnabled: z.boolean().optional(),
        })
        .optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'إحدى قيم الإعدادات غير صالحة.' });
      return;
    }

    if (parsed.data.schedule?.primaryTimezone && !isValidTimeZone(parsed.data.schedule.primaryTimezone)) {
      res.status(400).json({
        errorCode: 'INVALID_TIMEZONE',
        error: 'المنطقة الزمنية الأساسية غير صالحة (استخدم صيغة IANA مثل Asia/Riyadh).',
      });
      return;
    }
    if (parsed.data.schedule?.secondaryTimezone && !isValidTimeZone(parsed.data.schedule.secondaryTimezone)) {
      res.status(400).json({
        errorCode: 'INVALID_TIMEZONE',
        error: 'المنطقة الزمنية الثانوية غير صالحة (استخدم صيغة IANA مثل Africa/Cairo).',
      });
      return;
    }

    if (parsed.data.general) store.settings.general = { ...store.settings.general, ...parsed.data.general };
    if (parsed.data.schedule) store.settings.schedule = { ...store.settings.schedule, ...parsed.data.schedule };
    if (parsed.data.calling) store.settings.calling = { ...store.settings.calling, ...parsed.data.calling };
    if (parsed.data.sync) store.settings.sync = { ...store.settings.sync, ...parsed.data.sync };
    if (parsed.data.notifications) {
      store.settings.notifications = { ...store.settings.notifications, ...parsed.data.notifications };
    }
    if (parsed.data.monitor) {
      const baseMonitor = store.settings.monitor ?? {
        visibleCards: ['overdue', 'todayPickups', 'todayDropoffs', 'pending', 'autoExtended', 'upcoming', 'extensions', 'systemStatus'],
        cardOrder: ['overdue', 'todayPickups', 'todayDropoffs', 'pending', 'autoExtended', 'upcoming', 'extensions', 'systemStatus'],
        cardSize: 'normal' as const,
        upcomingCount: 6,
        radarRangeHours: 24,
        radarSpeed: 'normal' as const,
        radarEffectsEnabled: true,
      };
      store.settings.monitor = { ...baseMonitor, ...parsed.data.monitor };
    }

    addAuditLog('SETTINGS_UPDATED', 'system_settings', 'تم تحديث إعدادات TOP GUN التشغيلية فوراً دون إعادة نشر.');
    await persistSettings(store.settings);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ settings: store.settings });
  }),
);

app.get(
  '/api/system/backup',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const snapshot = {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      bookings: store.bookings,
      customers: store.customers,
      savedFilters: store.savedFilters,
      settings: store.settings,
    };
    addAuditLog('BACKUP_EXPORTED', 'system', `تم تصدير نسخة احتياطية (${store.bookings.length} حجز، ${store.customers.length} عميل).`);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json(snapshot);
  }),
);

app.post(
  '/api/system/restore',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const bookingRecordSchema = z
      .object({
        id: z.string().min(1).max(120),
        bookingNumber: z.string().min(1).max(80),
        customerId: z.string().min(1).max(120),
        customerName: z.string().min(1).max(200),
        customerPhone: z.string().min(1).max(60),
        bookingStatus: z.enum(['created', 'pending', 'confirmed', 'active', 'completed', 'rejected', 'cancelled']),
        pickupAt: z.string().min(4).max(60),
        dropoffAt: z.string().min(4).max(60),
        createdAt: z.string().min(4).max(60),
        sourceUpdatedAt: z.string().min(4).max(60),
      })
      .passthrough();
    const customerRecordSchema = z
      .object({
        id: z.string().min(1).max(120),
        fullName: z.string().min(1).max(200),
        phoneRaw: z.string().min(1).max(60),
        phoneNormalized: z.string().min(1).max(60),
      })
      .passthrough();
    const schema = z.object({
      bookings: z.array(bookingRecordSchema).min(1).max(5000),
      customers: z.array(customerRecordSchema).min(1).max(5000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ملف النسخة الاحتياطية غير صالح أو يفتقد حقولاً أساسية.' });
      return;
    }
    store.bookings = parsed.data.bookings as unknown as Booking[];
    store.customers = parsed.data.customers as unknown as Customer[];
    addAuditLog('BACKUP_RESTORED', 'system', `تمت استعادة البيانات من النسخة الاحتياطية (${store.bookings.length} حجز).`);
    await persistRestoreBackup(store.customers, store.bookings);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, bookingsCount: store.bookings.length, customersCount: store.customers.length });
  }),
);

// Explicit JSON 404 handler for unknown /api routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    errorCode: 'NOT_FOUND',
    error: `نقطة النهاية غير موجودة: ${req.method} ${req.originalUrl}`,
  });
});

// Global error handler — classifies known errors cleanly and logs structured context without leaking secrets
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const requestId = typeof res.locals.requestId === 'string' ? res.locals.requestId : undefined;
  const errObj = (err && typeof err === 'object' ? err : {}) as {
    type?: string;
    code?: string | number;
    name?: string;
    status?: number;
  };

  if (errObj.type === 'entity.parse.failed') {
    res.status(400).json({
      errorCode: 'INVALID_JSON',
      error: 'صيغة JSON المرسلة غير صالحة.',
      requestId,
    });
    return;
  }

  if (errObj.type === 'entity.too.large') {
    res.status(413).json({
      errorCode: 'PAYLOAD_TOO_LARGE',
      error: 'حجم البيانات المرسلة أكبر من الحد المسموح به.',
      requestId,
    });
    return;
  }

  logger.error('unhandled_api_error', {
    requestId,
    method: req.method,
    path: req.path,
    error: err,
  });

  if (res.headersSent) return;

  const pgCode = typeof errObj.code === 'string' ? errObj.code : '';
  if (pgCode === '22P02' || pgCode === '22007' || errObj.name === 'RangeError') {
    res.status(400).json({
      errorCode: pgCode || 'INVALID_INPUT',
      error: 'بيانات الطلب أو التاريخ غير صالحة.',
      requestId,
    });
    return;
  }
  if (pgCode === '23505' || pgCode === '23503') {
    res.status(409).json({
      errorCode: pgCode,
      error: 'تعارض في البيانات — قد يكون السجل موجوداً مسبقاً أو مرتبطاً بسجل آخر.',
      requestId,
    });
    return;
  }
  if (pgCode === '57014' || pgCode === 'ETIMEDOUT' || errObj.name === 'AbortError') {
    res.status(504).json({
      errorCode: pgCode || 'TIMEOUT',
      error: 'استغرق تنفيذ الطلب وقتاً أطول من المعتاد. يرجى المحاولة مرة أخرى.',
      requestId,
    });
    return;
  }
  if (pgCode === 'ECONNREFUSED' || pgCode === 'ENOTFOUND' || pgCode === '57P01' || pgCode === '53300') {
    res.status(503).json({
      errorCode: pgCode,
      error: 'تعذّر الاتصال بقاعدة البيانات مؤقتاً. يرجى المحاولة بعد قليل.',
      requestId,
    });
    return;
  }

  res.status(500).json({
    errorCode: 'INTERNAL_SERVER_ERROR',
    error: 'حدث خطأ داخلي في الخادم. يرجى المحاولة مرة أخرى.',
    requestId,
  });
});

export default app;
