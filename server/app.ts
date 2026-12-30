import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type {
  AdvancedFilterQuery,
  Booking,
  BookingSectionKey,
  BookingStatus,
  Customer,
  ExecutionStatus,
} from '../src/types';
import {
  buildPriorityActionQueue,
  computeBookingFingerprint,
  computeDashboardMetrics,
  matchesBookingSection,
} from '../src/lib/bookingRules';
import {
  CREATED_RAW_STATUS,
  CREATED_RESERVATIONS_SOURCE_URL,
  deduplicateReservationsByBookingId,
  filterCreatedReservations,
  isStrictlyCreatedReservation,
} from '../src/lib/createdReservations';
import { matchesAdvancedFilter, matchesQuickSearch } from '../src/lib/filters';
import { reconcileBookingNotifications } from '../src/lib/notifications';
import { convertArabicDigits } from '../src/lib/phone';
import { toZonedDateKey } from '../src/lib/plainArabic';
import {
  encryptSecret,
  generateSessionToken,
  hashPassword,
  isEncryptionKeyFromEnv,
  maskToken,
  timingSafeEqualStrings,
  tryDecryptSecret,
  verifyPassword,
} from './crypto';
import { pingDatabase } from './db';
import {
  getAdminPasscode,
  getAllowedCorsOrigins,
  getCronSecret,
  isDatabaseConfigured,
  isProduction,
} from './env';
import { logger } from './logger';
import {
  createPersistentSession,
  deleteCustomerById,
  deletePersistentSession,
  deleteSavedFilter,
  ensureStoreHydrated,
  getDatabaseMode,
  persistBooking,
  persistClaimedAdminHash,
  persistCustomer,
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
  syncNotificationsSnapshot,
  validatePersistentSession,
} from './persistence';
import {
  fetchCreatedReservationsFromRentalGate,
  probeRentalGateConnection,
  validateRentalGateBaseUrl,
} from './rentalGateClient';
import { addAuditLog, addBookingEvent, store } from './store';
import {
  pauseSyncJob,
  resumeSyncJob,
  runReconciliation,
  triggerSyncJob,
  upsertBookingFromSource,
} from './syncEngine';

function withRawStatus(booking: Booking): Booking {
  return {
    ...booking,
    rawStatus: booking.rawStatus ?? booking.bookingStatus,
  };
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
  const proto = (req.headers['x-forwarded-proto'] as string | undefined) || req.protocol || 'https';
  const sameOrigin = host ? `${proto}://${host.split(',')[0].trim()}` : null;

  if (origin) {
    const isAllowed = origin === sameOrigin || allowedOrigins.has(origin);
    if (isAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, X-Requested-With');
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

// Structured request logging for /api routes (no sensitive headers or payloads)
app.use('/api', (req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    if (req.path === '/health/ping') return;
    logger.info('api_request', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - started,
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

// Session auth helpers (Bearer token held in client memory, never localStorage)
function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

const requireAuthIfEnforced = asyncHandler(async (req, res, next) => {
  if (!store.auth.lockEnforced) {
    next();
    return;
  }
  const token = getBearerToken(req);
  const session = await validatePersistentSession(token);
  if (!session) {
    res.status(401).json({ error: 'يتطلب هذا الإجراء تسجيل الدخول ببطاقة مشغل صالحة.' });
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
  const outcome = triggerSyncJob('latest');
  if (outcome.job) {
    await persistSyncJob(outcome.job);
    await persistSyncCheckpoints();
    await persistLatestAuditLog(store.auditLogs[0]);
  }
  res.json({ ok: !outcome.error, job: outcome.job ?? null, error: outcome.error ?? null });
});
app.get('/api/cron/sync', handleCronSync);
app.post('/api/cron/sync', handleCronSync);

// ============================================================
// AUTHENTICATION & SESSION ROUTES
// ============================================================
app.get(
  '/api/auth/status',
  asyncHandler(async (req, res) => {
    const token = getBearerToken(req);
    const session = await validatePersistentSession(token);
    res.json({
      authenticated: !store.auth.lockEnforced || Boolean(session),
      lockEnforced: store.auth.lockEnforced,
      hasAdminPassword: Boolean(store.auth.claimedAdminHash),
      user: session?.user ?? 'مدير العمليات',
      role: session?.role ?? 'admin',
      databaseMode: getDatabaseMode(),
      encryptionKeySource: isEncryptionKeyFromEnv() ? 'environment' : 'ephemeral_memory',
    });
  }),
);

app.post(
  '/api/auth/claim',
  asyncHandler(async (req, res) => {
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
    const passwordHash = hashPassword(parsed.data.password);
    store.auth.claimedAdminHash = passwordHash;
    store.auth.lockEnforced = true;
    await persistClaimedAdminHash(passwordHash);

    const sessionToken = generateSessionToken();
    await createPersistentSession(sessionToken, 'مدير العمليات', 'admin');
    addAuditLog('AUTH_ADMIN_CLAIMED', 'users', 'تم تفعيل حماية كلمة المرور المشفرة بـ scrypt للنظام.');
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, token: sessionToken, lockEnforced: true });
  }),
);

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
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
    const sessionToken = generateSessionToken();
    await createPersistentSession(sessionToken, 'مدير العمليات', 'admin');
    addAuditLog('AUTH_LOGIN_SUCCESS', 'sessions', 'تم تسجيل دخول مدير العمليات بنجاح.');
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ ok: true, token: sessionToken, user: 'مدير العمليات', role: 'admin' });
  }),
);

app.post(
  '/api/auth/logout',
  asyncHandler(async (req, res) => {
    const token = getBearerToken(req);
    await deletePersistentSession(token);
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
    const unread = store.notifications.filter((n) => !n.readAt && !n.cancelledAt).length;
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

    const priorityQueue = buildPriorityActionQueue(store.bookings, now, integrationIssues, 60);
    const latestSync = store.syncJobs[0] ?? null;

    const upcomingSchedules = store.bookings
      .filter(
        (b) =>
          b.bookingStatus !== 'cancelled' &&
          b.bookingStatus !== 'rejected' &&
          b.bookingStatus !== 'completed',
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
        if (b.pickupExecutionStatus !== 'completed') {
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
        if (b.dropoffExecutionStatus !== 'completed') {
          entries.push({
            bookingId: b.id,
            bookingNumber: b.bookingNumber,
            customerName: b.customerName,
            customerPhone: b.customerPhone,
            type: 'dropoff',
            scheduledAt: b.dropoffAt,
            deltaMs: new Date(b.dropoffAt).getTime() - now.getTime(),
          });
        }
        return entries;
      })
      .sort((a, b) => a.deltaMs - b.deltaMs)
      .slice(0, 6);

    const chartDays = Array.from({ length: 7 }, (_, i) => {
      const dayDate = new Date(now.getTime() + (i - 3) * 86400000);
      const key = toZonedDateKey(dayDate, tz);
      const label = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        numberingSystem: 'latn',
        weekday: 'short',
        day: '2-digit',
      }).format(dayDate);
      const pickups = store.bookings.filter((b) => toZonedDateKey(new Date(b.pickupAt), tz) === key).length;
      const dropoffs = store.bookings.filter((b) => toZonedDateKey(new Date(b.dropoffAt), tz) === key).length;
      return { dateKey: key, label, pickups, dropoffs };
    });

    const recentUpdates = [...store.bookings]
      .sort((a, b) => b.sourceUpdatedAt.localeCompare(a.sourceUpdatedAt))
      .slice(0, 6)
      .map((b) => ({
        id: b.id,
        bookingNumber: b.bookingNumber,
        customerName: b.customerName,
        bookingStatus: b.bookingStatus,
        rawStatus: b.rawStatus ?? b.bookingStatus,
        extensionStatus: b.extensionStatus,
        sourceUpdatedAt: b.sourceUpdatedAt,
      }));

    const recentExtensions = store.bookingEvents
      .filter((e) => e.eventType === 'extended')
      .slice(0, 8)
      .map((e) => {
        const b = store.bookings.find((item) => item.id === e.bookingId);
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

    const dbHealth = isDatabaseConfigured() ? (await pingDatabase()).connected ? 'healthy' : 'down' : 'healthy';

    res.json({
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
      recentAlerts: store.notifications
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
    });
  }),
);

// ============================================================
// تم الإنشاء (CREATED RESERVATIONS — STRICT statuses=CREATED)
// Source: https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED
// ============================================================
app.get('/api/reservations/created', requireAuthIfEnforced, (req, res) => {
  const startMs = Date.now();
  const now = new Date();
  const tz = store.settings.schedule.primaryTimezone;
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
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(200, Math.max(5, Number(req.query.pageSize || 25) || 25));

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
    if (toZonedDateKey(new Date(b.createdAt), tz) === todayKey) createdToday++;
    if (toZonedDateKey(new Date(b.pickupAt), tz) === todayKey) pickupToday++;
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
    if (sortBy === 'bookingNumber') return a.bookingNumber.localeCompare(b.bookingNumber) * sortDir;
    if (sortBy === 'customerName') return a.customerName.localeCompare(b.customerName) * sortDir;
    if (sortBy === 'pickupAt') return a.pickupAt.localeCompare(b.pickupAt) * sortDir;
    if (sortBy === 'dropoffAt') return a.dropoffAt.localeCompare(b.dropoffAt) * sortDir;
    return a.createdAt.localeCompare(b.createdAt) * sortDir;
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
    const startedAt = new Date().toISOString();
    const startMs = Date.now();

    if (!store.encryptedCredential || !store.integration.hasToken) {
      res.status(401).json({
        ok: false,
        errorKind: 'auth_required',
        sourceUrl: CREATED_RESERVATIONS_SOURCE_URL,
        error: 'لم يتم إعداد توكن Rental Gate في التكامل بعد.',
        hint: 'انتقل إلى الإعدادات ← تكامل Rental Gate لإضافة التوكن الآمن ثم أعد المحاولة.',
      });
      return;
    }

    const token = tryDecryptSecret(store.encryptedCredential);
    if (!token) {
      res.status(422).json({
        ok: false,
        errorKind: 'auth_required',
        sourceUrl: CREATED_RESERVATIONS_SOURCE_URL,
        error: 'تعذر فك تشفير توكن Rental Gate المحفوظ (تحقق من TOKEN_ENCRYPTION_KEY).',
        hint: 'أعد حفظ التوكن من صفحة الإعدادات ← تكامل Rental Gate.',
      });
      return;
    }

    const fetchResult = await fetchCreatedReservationsFromRentalGate({
      baseUrl: store.integration.baseUrl,
      token,
      authScheme: store.integration.authScheme,
      timeoutMs: store.settings.sync.timeoutMs,
    });

    if (!fetchResult.ok) {
      const failedJob = {
        id: `job_${crypto.randomBytes(3).toString('hex')}`,
        type: 'latest' as const,
        status: 'failed' as const,
        targetParam: 'status=CREATED',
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
        failureReasons: [fetchResult.error ?? 'فشل سحب الحجوزات المنشأة من RentalGate.'],
        pagesFetched: 0,
      };
      store.syncJobs.unshift(failedJob);
      addAuditLog(
        'CREATED_RESERVATIONS_SYNC_FAILED',
        'reservations',
        `فشل سحب حجوزات CREATED من المصدر: ${fetchResult.error ?? 'خطأ اتصال'}`,
      );
      await persistSyncJob(failedJob);
      await persistLatestAuditLog(store.auditLogs[0]);

      res.status(fetchResult.httpStatus === 401 || fetchResult.httpStatus === 403 ? fetchResult.httpStatus : 502).json({
        ok: false,
        errorKind: fetchResult.errorKind,
        httpStatus: fetchResult.httpStatus,
        sourceUrl: fetchResult.sourceUrl,
        endpointUsed: fetchResult.endpointUsed,
        latencyMs: fetchResult.latencyMs,
        error: fetchResult.error ?? 'تعذر سحب الحجوزات المنشأة من RentalGate.',
        hint: fetchResult.hint,
        syncedAt: fetchResult.fetchedAt,
      });
      return;
    }

    let added = 0;
    let updated = 0;
    let unchanged = 0;
    for (const incoming of fetchResult.reservations) {
      // Strictly upsert ONLY verified CREATED reservations without deleting existing records
      const outcome = upsertBookingFromSource(incoming);
      if (outcome === 'added') added++;
      else if (outcome === 'updated') updated++;
      else unchanged++;

      const persistedBooking = store.bookings.find(
        (b) => b.bookingNumber.toLowerCase() === incoming.bookingNumber.toLowerCase(),
      );
      if (persistedBooking) {
        const cust = store.customers.find((c) => c.id === persistedBooking.customerId);
        if (cust) await persistCustomer(cust);
        await persistBooking(persistedBooking);
      }
    }

    const finishedAt = new Date().toISOString();
    const job = {
      id: `job_${crypto.randomBytes(3).toString('hex')}`,
      type: 'latest' as const,
      status: 'completed' as const,
      targetParam: 'status=CREATED',
      startedAt,
      finishedAt,
      durationMs: Math.max(1, Date.now() - startMs),
      totalDiscovered: fetchResult.reservations.length,
      processedCount: fetchResult.reservations.length,
      remainingCount: 0,
      addedCount: added,
      updatedCount: updated,
      unchangedCount: unchanged,
      failedCount: 0,
      failureReasons: [],
      pagesFetched: 1,
    };
    store.syncJobs.unshift(job);
    store.integration.lastSuccessfulConnectionAt = finishedAt;
    addAuditLog(
      'CREATED_RESERVATIONS_SYNC_OK',
      'reservations',
      `سحب حجوزات CREATED: مكتشف ${fetchResult.reservations.length}، مضاف ${added}، محدث ${updated}، غير متغير ${unchanged}، متجاهَل (غير CREATED) ${fetchResult.skippedNonCreated}.`,
    );
    await persistSyncJob(job);
    await persistIntegration(store.integration, null);
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);

    res.json({
      ok: true,
      sourceUrl: fetchResult.sourceUrl,
      endpointUsed: fetchResult.endpointUsed,
      syncedAt: finishedAt,
      latencyMs: fetchResult.latencyMs,
      discovered: fetchResult.reservations.length,
      added,
      updated,
      unchanged,
      skippedNonCreated: fetchResult.skippedNonCreated,
      job,
    });
  }),
);

// ============================================================
// BOOKINGS — SERVER-SIDE FILTERING, SORTING, PAGINATION & SEARCH
// ============================================================
app.get('/api/bookings', requireAuthIfEnforced, (req, res) => {
  const startMs = Date.now();
  const now = new Date();
  const tz = store.settings.schedule.primaryTimezone;
  const weekStart = store.settings.schedule.weekStartDay;

  const section = (String(req.query.section || 'all') as BookingSectionKey) || 'all';
  const search = String(req.query.search || '').trim();
  const sortBy = String(req.query.sortBy || 'pickupAt');
  const sortDir = String(req.query.sortDir || 'asc') === 'desc' ? -1 : 1;
  const page = Math.max(1, Number(req.query.page || 1));
  const rawPageSize = String(req.query.pageSize || '25').trim().toLowerCase();
  const isAll = rawPageSize === 'all';
  const pageSize = isAll
    ? Math.min(500, Math.max(1, store.bookings.length))
    : Math.min(200, Math.max(5, Number(rawPageSize) || 25));

  let advancedFilter: AdvancedFilterQuery | null = null;
  if (typeof req.query.filter === 'string' && req.query.filter.trim()) {
    try {
      advancedFilter = JSON.parse(req.query.filter) as AdvancedFilterQuery;
    } catch {
      res.status(400).json({ error: 'صيغة الفلتر المتقدم غير صالحة.' });
      return;
    }
  }

  const sections: BookingSectionKey[] = [
    'all',
    'created',
    'pending',
    'overdue',
    'overdue_pickup',
    'overdue_dropoff',
    'auto_extended',
    'rejected',
    'cancelled',
    'today',
    'week',
    'month',
  ];
  const sectionCounts: Record<string, number> = {};
  for (const s of sections) {
    if (s === 'created') {
      sectionCounts[s] = deduplicateReservationsByBookingId(
        store.bookings.filter(isStrictlyCreatedReservation),
      ).length;
    } else {
      sectionCounts[s] = store.bookings.filter((b) =>
        matchesBookingSection(b, s, now, tz, weekStart),
      ).length;
    }
  }

  let list = store.bookings.filter((b) => {
    if (!matchesBookingSection(b, section, now, tz, weekStart)) return false;
    if (search && !matchesQuickSearch(b, search)) return false;
    if (advancedFilter && !matchesAdvancedFilter(b, advancedFilter)) return false;
    return true;
  });

  list = list.sort((a, b) => {
    if (sortBy === 'totalAmount') {
      const nA = a.payment?.totalAmount ?? 0;
      const nB = b.payment?.totalAmount ?? 0;
      return (nA - nB) * sortDir;
    }
    let valA = '';
    let valB = '';
    if (sortBy === 'bookingNumber') {
      valA = a.bookingNumber;
      valB = b.bookingNumber;
    } else if (sortBy === 'customerName') {
      valA = a.customerName;
      valB = b.customerName;
    } else if (sortBy === 'createdAt') {
      valA = a.createdAt;
      valB = b.createdAt;
    } else if (sortBy === 'dropoffAt') {
      valA = a.dropoffAt;
      valB = b.dropoffAt;
    } else if (sortBy === 'sourceUpdatedAt') {
      valA = a.sourceUpdatedAt;
      valB = b.sourceUpdatedAt;
    } else {
      valA = a.pickupAt;
      valB = b.pickupAt;
    }
    return valA.localeCompare(valB) * sortDir;
  });

  const total = list.length;
  const effectivePageSize = isAll ? Math.max(1, Math.min(500, total)) : pageSize;
  const totalPages = Math.max(1, Math.ceil(total / effectivePageSize));
  const safePage = Math.min(page, totalPages);
  const items = list
    .slice((safePage - 1) * effectivePageSize, safePage * effectivePageSize)
    .map(withRawStatus);
  const lastUpdatedAt =
    store.bookings.reduce<string | null>(
      (acc, b) => (!acc || b.sourceUpdatedAt > acc ? b.sourceUpdatedAt : acc),
      null,
    ) ?? now.toISOString();

  res.json({
    items,
    total,
    displayedCount: items.length,
    page: safePage,
    pageSize: isAll ? 'all' : effectivePageSize,
    totalPages,
    lastUpdatedAt,
    sectionCounts,
    queryLatencyMs: Math.max(1, Date.now() - startMs),
  });
});

app.get('/api/bookings/lookup/:bookingNumber', requireAuthIfEnforced, (req, res) => {
  const startMs = Date.now();
  const raw = convertArabicDigits(String(req.params.bookingNumber)).trim().toLowerCase();
  const found = store.bookings.find(
    (b) =>
      b.bookingNumber.toLowerCase() === raw ||
      b.bookingNumber.toLowerCase() === `rg-${raw}` ||
      b.bookingNumber.toLowerCase().endsWith(raw),
  );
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
      if (!updated.originalDropoffAt) {
        updated.originalDropoffAt = prevDropoff;
      }
      const newDropoff = new Date(
        new Date(prevDropoff).getTime() + parsed.data.extendHours * 3600 * 1000,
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
    );
    addAuditLog('BOOKING_UPDATED', 'bookings', `تحديث الحجز #${updated.bookingNumber}.`, 'مدير العمليات', updated.id);

    const newEventsCount = store.bookingEvents.length - eventCountBefore;
    await persistBooking(updated);
    for (let i = 0; i < newEventsCount; i++) {
      await persistLatestBookingEvent(store.bookingEvents[i]);
    }
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);

    res.json({ booking: withRawStatus(updated) });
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
          b.bookingStatus !== 'cancelled' &&
          b.bookingStatus !== 'rejected' &&
          b.bookingStatus !== 'completed',
      ).length;
      const overdue = custBookings.filter(
        (b) =>
          b.bookingStatus !== 'cancelled' &&
          b.bookingStatus !== 'rejected' &&
          b.bookingStatus !== 'completed' &&
          ((b.pickupExecutionStatus !== 'completed' && new Date(b.pickupAt).getTime() < now.getTime()) ||
            (b.dropoffExecutionStatus !== 'completed' && new Date(b.dropoffAt).getTime() < now.getTime())),
      ).length;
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
    encryptionKeySource: isEncryptionKeyFromEnv() ? 'Environment Variable' : 'Isolated Server Key',
  });
});

app.post(
  '/api/integration/test',
  requireAuthIfEnforced,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      baseUrl: z.string().url().optional(),
      candidateToken: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات اختبار الاتصال غير صالحة.' });
      return;
    }

    const baseUrl = parsed.data.baseUrl?.trim() || store.integration.baseUrl;
    let tokenToTest = parsed.data.candidateToken?.trim();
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
      baseUrl,
      token: tokenToTest,
      timeoutMs: store.settings.sync.timeoutMs,
    });

    if (!parsed.data.candidateToken) {
      store.integration.lastTestedAt = result.testedAt;
      store.integration.lastTestResult = result;
      if (result.success) {
        store.integration.tokenStatus = 'valid';
        store.integration.lastSuccessfulConnectionAt = result.testedAt;
      } else if (result.httpStatus === 401) {
        store.integration.tokenStatus = 'expired';
        store.integration.authErrors.unshift({
          id: `aerr_${crypto.randomBytes(3).toString('hex')}`,
          timestamp: result.testedAt,
          httpStatus: 401,
          message: result.failureReason ?? 'انتهت صلاحية التوكن',
          endpoint: result.endpointTested,
        });
      }
      await persistIntegration(store.integration, null);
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
      token: z.string().min(6, 'التوكن المدخل قصير جداً'),
      authScheme: z.enum(['Bearer', 'API-Key']).optional(),
    });
    const parsed = schema.safeParse(req.body);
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

    const testResult = await probeRentalGateConnection({
      baseUrl: urlCheck.normalized,
      token: parsed.data.token,
      timeoutMs: store.settings.sync.timeoutMs,
    });

    if (!testResult.success) {
      store.integration.authErrors.unshift({
        id: `aerr_${crypto.randomBytes(3).toString('hex')}`,
        timestamp: testResult.testedAt,
        httpStatus: testResult.httpStatus || undefined,
        message: `رفض التوكن البديل (${maskToken(parsed.data.token)}): ${testResult.failureReason} — تم الاحتفاظ بالتوكن السابق.`,
        endpoint: urlCheck.normalized,
      });
      addAuditLog(
        'TOKEN_REPLACE_REJECTED',
        'api_credentials',
        'فشل اختبار التوكن الجديد؛ تم رفض الاستبدال والإبقاء على التوكن السابق النشط.',
      );
      await persistIntegration(store.integration, null);
      await persistLatestAuditLog(store.auditLogs[0]);
      res.status(422).json({
        replaced: false,
        preservedPreviousToken: store.integration.hasToken,
        error: testResult.failureReason ?? 'فشل التحقق من التوكن الجديد — تم الاحتفاظ بالتوكن السابق.',
        testResult,
        integration: store.integration,
      });
      return;
    }

    store.encryptedCredential = encryptSecret(parsed.data.token.trim());
    store.integration.baseUrl = urlCheck.normalized;
    store.integration.hasToken = true;
    store.integration.maskedToken = maskToken(parsed.data.token);
    store.integration.tokenStatus = 'valid';
    if (parsed.data.authScheme) store.integration.authScheme = parsed.data.authScheme;
    store.integration.tokenUpdatedAt = testResult.testedAt;
    store.integration.lastTestedAt = testResult.testedAt;
    store.integration.lastSuccessfulConnectionAt = testResult.testedAt;
    store.integration.lastTestResult = testResult;

    addAuditLog(
      'TOKEN_REPLACED_ATOMIC',
      'api_credentials',
      `تم تشفير واستبدال توكن Rental Gate بنجاح (${store.integration.maskedToken}).`,
    );

    await persistIntegration(store.integration, store.encryptedCredential);
    await persistLatestAuditLog(store.auditLogs[0]);

    res.json({
      replaced: true,
      testResult,
      integration: store.integration,
    });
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

    const outcome = triggerSyncJob(parsed.data.type, parsed.data.targetParam);
    if (outcome.error && !outcome.job) {
      res.status(409).json({ error: outcome.error });
      return;
    }
    if (outcome.job) {
      await persistSyncJob(outcome.job);
      await persistSyncCheckpoints();
    }
    if (outcome.booking) {
      const cust = store.customers.find((c) => c.id === outcome.booking!.customerId);
      if (cust) await persistCustomer(cust);
      await persistBooking(outcome.booking);
    }
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json(outcome);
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

app.post(
  '/api/reconcile',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const record = runReconciliation();
    await persistReconciliation(record);
    await syncNotificationsSnapshot(store.notifications);
    await persistLatestAuditLog(store.auditLogs[0]);
    res.json({ record });
  }),
);

// ============================================================
// NOTIFICATIONS CENTER
// ============================================================
app.get('/api/notifications', requireAuthIfEnforced, (_req, res) => {
  res.json({
    notifications: store.notifications.slice(0, 80),
    unreadCount: store.notifications.filter((n) => !n.readAt && !n.cancelledAt).length,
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

app.post(
  '/api/health/run',
  requireAuthIfEnforced,
  asyncHandler(async (_req, res) => {
    const nowIso = new Date().toISOString();
    let apiStatus: 'healthy' | 'degraded' | 'down' = 'healthy';
    let apiLatency = 85;
    let apiFailure: string | undefined;

    if (store.encryptedCredential) {
      const decrypted = tryDecryptSecret(store.encryptedCredential);
      if (!decrypted) {
        apiStatus = 'down';
        apiFailure = 'تعذر فك تشفير توكن Rental Gate — يرجى إعادة حفظه.';
      } else {
        const probe = await probeRentalGateConnection({
          baseUrl: store.integration.baseUrl,
          token: decrypted,
          timeoutMs: store.settings.sync.timeoutMs,
        });
        apiLatency = probe.latencyMs;
        if (!probe.success) {
          apiStatus = probe.httpStatus === 401 ? 'down' : 'degraded';
          apiFailure = probe.failureReason;
        }
      }
    } else {
      apiStatus = 'down';
      apiFailure = 'لم يتم تهيئة توكن Rental Gate بعد.';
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
  res.status(404).json({ error: `نقطة النهاية غير موجودة: ${req.method} ${req.originalUrl}` });
});

// Global error handler — logs structured error server-side without leaking internals in production
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: 'صيغة JSON المرسلة غير صالحة.' });
    return;
  }
  logger.error('unhandled_api_error', { method: req.method, path: req.path, error: err });
  if (res.headersSent) return;
  res.status(500).json({
    error: 'حدث خطأ داخلي في الخادم. يرجى المحاولة مرة أخرى.',
  });
});

export default app;
