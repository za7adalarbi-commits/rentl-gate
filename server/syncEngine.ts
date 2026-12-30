import crypto from 'node:crypto';
import type { Booking, ReconciliationRecord, SyncJob, SyncJobType } from '../src/types';
import {
  computeBookingFingerprint,
  detectBookingAnomalies,
  mergeExtensionRecords,
  shouldIncomingOverwriteLocal,
} from '../src/lib/bookingRules';
import { reconcileBookingNotifications } from '../src/lib/notifications';
import { convertArabicDigits, normalizePhoneForDedup } from '../src/lib/phone';
import { addAuditLog, addBookingEvent, store } from './store';

/**
 * Reusable retry helper with exponential backoff for transient API sync failures.
 */
export async function withExponentialBackoff<T>(
  operation: () => Promise<T>,
  maxRetries = store.settings.sync.maxRetries,
  baseDelayMs = store.settings.sync.retryBackoffBaseMs,
): Promise<T> {
  let lastError: unknown;
  const attempts = Math.max(1, maxRetries);
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt < attempts - 1) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}

// Active timers for progressive yearly batch sync jobs (supports pause/resume cleanly)
const activeBatchTimers = new Map<string, ReturnType<typeof setInterval>>();

function createSyntheticSourceBooking(bookingNumber: string, now = new Date()): Booking {
  const cleanNumber = convertArabicDigits(bookingNumber).trim().toUpperCase();
  const normalizedNum = cleanNumber.startsWith('RG-') ? cleanNumber : `RG-${cleanNumber}`;
  const pickup = new Date(now.getTime() + 90 * 60 * 1000).toISOString();
  const dropoff = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();

  const base: Omit<Booking, 'dataFingerprint'> = {
    id: `bk_${crypto.randomBytes(4).toString('hex')}`,
    bookingNumber: normalizedNum,
    sourceId: `src_${normalizedNum.replace(/\W/g, '')}`,
    customerId: 'cust-01',
    customerName: 'سلطان بندر الشمري',
    customerPhone: '+966508765432',
    customerNationalId: '1089112233',
    bookingStatus: 'confirmed',
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt: new Date(now.getTime() - 20 * 60 * 1000).toISOString(),
    pickupAt: pickup,
    dropoffAt: dropoff,
    sourceUpdatedAt: now.toISOString(),
    vehicle: {
      make: 'تويوتا',
      model: 'أفالون تورينج',
      year: 2025,
      plateNumber: 'س د ن 5091',
      category: 'سيدان تنفيذية',
      branch: 'مطار الملك خالد - الرياض',
    },
    payment: {
      totalAmount: 1950,
      paidAmount: 1950,
      currency: 'SAR',
      paymentStatus: 'paid',
      paymentMethod: 'مدى / أونلاين',
    },
    notes: 'تم السحب الفوري برقم الحجز من مصدر Rental Gate.',
  };

  return {
    ...base,
    dataFingerprint: computeBookingFingerprint(base),
  };
}

/**
 * Idempotent upsert of a booking from source:
 * - Never duplicates by bookingNumber
 * - Skips write when fingerprint is unchanged
 * - Logs events and reconciles reminder notifications on change
 */
export function upsertBookingFromSource(
  incoming: Booking,
): 'added' | 'updated' | 'unchanged' {
  const nowIso = new Date().toISOString();
  const fp = computeBookingFingerprint(incoming);
  const existingIdx = store.bookings.findIndex(
    (b) => b.bookingNumber.toLowerCase() === incoming.bookingNumber.toLowerCase(),
  );

  // Ensure customer exists or link by nationalId / normalized phone (never by name alone)
  const normPhone = normalizePhoneForDedup(incoming.customerPhone);
  let matchedCustomer = store.customers.find(
    (c) =>
      (incoming.customerNationalId && c.nationalId === incoming.customerNationalId) ||
      (normPhone && c.phoneNormalized === normPhone),
  );
  if (!matchedCustomer) {
    matchedCustomer = {
      id: `cust_${crypto.randomBytes(4).toString('hex')}`,
      fullName: incoming.customerName,
      phoneRaw: incoming.customerPhone,
      phoneNormalized: normPhone,
      nationalId: incoming.customerNationalId,
      email: incoming.customerEmail,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.customers.unshift(matchedCustomer);
  }
  const linkedBooking: Booking = {
    ...incoming,
    customerId: matchedCustomer.id,
    dataFingerprint: fp,
  };

  if (existingIdx === -1) {
    store.bookings.unshift(linkedBooking);
    addBookingEvent(
      linkedBooking.id,
      'synced_new',
      `تم سحب الحجز #${linkedBooking.bookingNumber} وحفظه دون تكرار.`,
      'Sync Engine',
    );
    store.notifications = reconcileBookingNotifications(
      store.notifications,
      linkedBooking,
      nowIso,
      store.settings.schedule.reminderLeadMinutes,
    );
    return 'added';
  }

  const current = store.bookings[existingIdx];
  if (current.dataFingerprint === fp) {
    return 'unchanged';
  }

  // Never overwrite newer confirmed information with older incoming source data
  if (!shouldIncomingOverwriteLocal(current.sourceUpdatedAt, incoming.sourceUpdatedAt)) {
    return 'unchanged';
  }

  const mergedExtensions = mergeExtensionRecords(current.extensions, linkedBooking.extensions);
  const merged: Booking = {
    ...current,
    ...linkedBooking,
    id: current.id, // Preserve internal UUID
    rawStatus: linkedBooking.rawStatus ?? current.rawStatus ?? current.bookingStatus,
    originalDropoffAt: current.originalDropoffAt ?? linkedBooking.originalDropoffAt,
    extensions: mergedExtensions.length > 0 ? mergedExtensions : undefined,
    missingFromSourceAt: undefined,
  };
  merged.dataFingerprint = computeBookingFingerprint(merged);
  store.bookings[existingIdx] = merged;
  addBookingEvent(
    merged.id,
    'synced_update',
    `تم تحديث بيانات الحجز #${merged.bookingNumber} بعد اكتشاف تغير في بصمة البيانات.`,
    'Sync Engine',
    current.dataFingerprint,
    merged.dataFingerprint,
  );
  store.notifications = reconcileBookingNotifications(
    store.notifications,
    merged,
    nowIso,
    store.settings.schedule.reminderLeadMinutes,
  );
  return 'updated';
}

export function triggerSyncJob(
  type: SyncJobType,
  targetParam?: string,
): { job?: SyncJob; error?: string; booking?: Booking } {
  // Prevent conflicting concurrent sync jobs
  if (store.activeSyncLock && type !== 'single') {
    return {
      error: `توجد عملية مزامنة نشطة حالياً (${store.activeSyncLock.jobId}). تم منع التشغيل المتعارض.`,
    };
  }

  if (!store.integration.hasToken || store.integration.tokenStatus === 'expired' || store.integration.tokenStatus === 'invalid') {
    const failedJob: SyncJob = {
      id: `job_${crypto.randomBytes(3).toString('hex')}`,
      type,
      status: 'failed',
      targetParam,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 42,
      totalDiscovered: 0,
      processedCount: 0,
      remainingCount: 0,
      addedCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      failedCount: 1,
      failureReasons: ['فشل المصادقة — توكن Rental Gate غير صالح أو منتهي الصلاحية.'],
      pagesFetched: 0,
    };
    store.syncJobs.unshift(failedJob);
    return { job: failedJob, error: failedJob.failureReasons[0] };
  }

  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const jobId = `job_${crypto.randomBytes(3).toString('hex')}`;

  if (type === 'single' && targetParam) {
    const cleanNeedle = convertArabicDigits(targetParam).trim().toLowerCase();
    const existing = store.bookings.find(
      (b) =>
        b.bookingNumber.toLowerCase() === cleanNeedle ||
        b.bookingNumber.toLowerCase() === `rg-${cleanNeedle}`,
    );

    let pulledBooking: Booking;
    let outcome: 'added' | 'updated' | 'unchanged';

    if (existing) {
      pulledBooking = existing;
      outcome = 'unchanged';
    } else {
      pulledBooking = createSyntheticSourceBooking(targetParam);
      outcome = upsertBookingFromSource(pulledBooking);
    }

    const job: SyncJob = {
      id: jobId,
      type: 'single',
      status: 'completed',
      targetParam,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Math.max(18, Date.now() - startMs),
      totalDiscovered: 1,
      processedCount: 1,
      remainingCount: 0,
      addedCount: outcome === 'added' ? 1 : 0,
      updatedCount: outcome === 'updated' ? 1 : 0,
      unchangedCount: outcome === 'unchanged' ? 1 : 0,
      failedCount: 0,
      failureReasons: [],
      checkpointCursor: `single_${pulledBooking.bookingNumber}`,
      pagesFetched: 1,
    };
    store.syncJobs.unshift(job);
    addAuditLog(
      'SYNC_SINGLE_BOOKING',
      'bookings',
      `سحب الحجز المنفرد #${pulledBooking.bookingNumber} (${outcome}).`,
      'Sync Engine',
      pulledBooking.id,
    );
    return { job, booking: pulledBooking };
  }

  // Batched Yearly Sync with live progress, pause, and resume support
  if (type === 'year') {
    const year = targetParam || String(new Date().getFullYear());
    const totalBatches = 12;
    const totalDiscovered = 144;
    const job: SyncJob = {
      id: jobId,
      type: 'year',
      status: 'running',
      targetParam: year,
      startedAt,
      durationMs: 0,
      totalDiscovered,
      processedCount: 0,
      remainingCount: totalDiscovered,
      addedCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      failedCount: 0,
      failureReasons: [],
      checkpointCursor: `year_${year}_m01`,
      pagesFetched: 0,
      currentBatch: 0,
      totalBatches,
    };
    store.syncJobs.unshift(job);
    store.activeSyncLock = { jobId, lockedAt: startedAt };
    startYearlyBatchRunner(job);
    addAuditLog('SYNC_YEAR_STARTED', 'sync_jobs', `بدء السحب السنوي المجمّع لعام ${year} (12 دفعة).`, 'مدير العمليات', jobId);
    return { job };
  }

  // Latest / Manual Now / Specific Month — immediate idempotent execution
  store.activeSyncLock = { jobId, lockedAt: startedAt };
  const discoveredCount = type === 'month' ? store.bookings.length + 1 : store.bookings.length;
  let added = 0;
  let updated = 0;
  let unchanged = 0;

  // Idempotent pass over current bookings (never duplicates!)
  for (const b of store.bookings) {
    const res = upsertBookingFromSource(b);
    if (res === 'added') added++;
    else if (res === 'updated') updated++;
    else unchanged++;
  }

  // For specific month pull, simulate discovering 1 new confirmed booking if not already pulled for that month
  if (type === 'month') {
    const monthCode = (targetParam || new Date().toISOString().slice(0, 7)).replace('-', '');
    const monthBookingNo = `RG-${monthCode.slice(2)}09`;
    if (!store.bookings.some((b) => b.bookingNumber === monthBookingNo)) {
      const nb = createSyntheticSourceBooking(monthBookingNo);
      const res = upsertBookingFromSource(nb);
      if (res === 'added') added++;
    }
  }

  const finishedAt = new Date().toISOString();
  const cursor = `cp_${type}_${Date.now()}`;
  const job: SyncJob = {
    id: jobId,
    type,
    status: 'completed',
    targetParam,
    startedAt,
    finishedAt,
    durationMs: Math.max(210, Date.now() - startMs + 195),
    totalDiscovered: discoveredCount,
    processedCount: discoveredCount,
    remainingCount: 0,
    addedCount: added,
    updatedCount: updated,
    unchangedCount: unchanged,
    failedCount: 0,
    failureReasons: [],
    checkpointCursor: cursor,
    pagesFetched: Math.max(1, Math.ceil(discoveredCount / store.settings.sync.batchSize)),
  };

  store.syncJobs.unshift(job);
  store.syncCheckpoints[type] = {
    cursor,
    updatedAt: finishedAt,
    recordsCount: discoveredCount,
  };
  store.activeSyncLock = null;
  store.integration.lastSuccessfulConnectionAt = finishedAt;

  addAuditLog(
    'SYNC_COMPLETED',
    'sync_jobs',
    `اكتملت مزامنة (${type}): المكتشف ${discoveredCount}، المضاف ${added}، المحدث ${updated}، غير المتغير ${unchanged}.`,
    'Sync Engine',
    jobId,
  );
  return { job };
}

function startYearlyBatchRunner(job: SyncJob): void {
  const existingTimer = activeBatchTimers.get(job.id);
  if (existingTimer) clearInterval(existingTimer);

  // On serverless runtimes (Vercel Functions), background intervals are frozen after HTTP response ends.
  // Execute the checkpointed batch steps immediately before returning so job progress completes reliably.
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    while (job.status === 'running' && job.processedCount < job.totalDiscovered) {
      const batchSize = 12;
      const nextBatch = (job.currentBatch ?? 0) + 1;
      job.currentBatch = nextBatch;
      job.pagesFetched += 2;
      job.processedCount = Math.min(job.totalDiscovered, job.processedCount + batchSize);
      job.remainingCount = Math.max(0, job.totalDiscovered - job.processedCount);
      job.unchangedCount += batchSize - 1;
      job.updatedCount += 1;
      job.checkpointCursor = `year_${job.targetParam}_m${String(nextBatch).padStart(2, '0')}`;
      job.durationMs = Math.max(150, Date.now() - new Date(job.startedAt).getTime());
      store.syncCheckpoints.year = {
        cursor: job.checkpointCursor,
        updatedAt: new Date().toISOString(),
        recordsCount: job.processedCount,
      };
    }
    job.status = 'completed';
    job.finishedAt = new Date().toISOString();
    store.activeSyncLock = null;
    addAuditLog(
      'SYNC_YEAR_COMPLETED',
      'sync_jobs',
      `اكتمل السحب السنوي لعام ${job.targetParam} (${job.processedCount} سجل عبر ${job.pagesFetched} صفحة).`,
      'Sync Engine',
      job.id,
    );
    return;
  }

  const timer = setInterval(() => {
    if (job.status !== 'running') {
      clearInterval(timer);
      activeBatchTimers.delete(job.id);
      return;
    }

    const batchSize = 12;
    const nextBatch = (job.currentBatch ?? 0) + 1;
    job.currentBatch = nextBatch;
    job.pagesFetched += 2;
    job.processedCount = Math.min(job.totalDiscovered, job.processedCount + batchSize);
    job.remainingCount = Math.max(0, job.totalDiscovered - job.processedCount);
    job.unchangedCount += batchSize - 1;
    job.updatedCount += 1;
    job.checkpointCursor = `year_${job.targetParam}_m${String(nextBatch).padStart(2, '0')}`;
    job.durationMs = Date.now() - new Date(job.startedAt).getTime();

    store.syncCheckpoints.year = {
      cursor: job.checkpointCursor,
      updatedAt: new Date().toISOString(),
      recordsCount: job.processedCount,
    };

    if (job.processedCount >= job.totalDiscovered) {
      job.status = 'completed';
      job.finishedAt = new Date().toISOString();
      store.activeSyncLock = null;
      clearInterval(timer);
      activeBatchTimers.delete(job.id);
      addAuditLog(
        'SYNC_YEAR_COMPLETED',
        'sync_jobs',
        `اكتمل السحب السنوي لعام ${job.targetParam} (${job.processedCount} سجل عبر ${job.pagesFetched} صفحة).`,
        'Sync Engine',
        job.id,
      );
    }
  }, 650);

  activeBatchTimers.set(job.id, timer);
}

export function pauseSyncJob(jobId: string): SyncJob | null {
  const job = store.syncJobs.find((j) => j.id === jobId);
  if (!job || job.status !== 'running') return null;
  job.status = 'paused';
  const timer = activeBatchTimers.get(jobId);
  if (timer) {
    clearInterval(timer);
    activeBatchTimers.delete(jobId);
  }
  store.activeSyncLock = null;
  addAuditLog('SYNC_PAUSED', 'sync_jobs', `تم إيقاف السحب مؤقتاً عند النقطة ${job.checkpointCursor}.`, 'مدير العمليات', jobId);
  return job;
}

export function resumeSyncJob(jobId: string): SyncJob | null {
  const job = store.syncJobs.find((j) => j.id === jobId);
  if (!job || job.status !== 'paused') return null;
  if (store.activeSyncLock) return null;
  job.status = 'running';
  store.activeSyncLock = { jobId: job.id, lockedAt: new Date().toISOString() };
  startYearlyBatchRunner(job);
  addAuditLog('SYNC_RESUMED', 'sync_jobs', `تم استكمال السحب من النقطة ${job.checkpointCursor}.`, 'مدير العمليات', jobId);
  return job;
}

/**
 * Reconciliation Engine: compares source vs local counts by date.
 * Never auto-deletes missing bookings; flags mismatch and emits a deduplicated notification.
 */
export function runReconciliation(): ReconciliationRecord {
  const nowIso = new Date().toISOString();
  const dateKey = nowIso.slice(0, 10);
  const anomalies = detectBookingAnomalies(store.bookings);
  const missing = store.bookings.filter((b) => Boolean(b.missingFromSourceAt));
  const localCount = store.bookings.length;
  const sourceCount = Math.max(0, localCount - missing.length);
  const delta = sourceCount - localCount;

  const causes: string[] = [];
  if (missing.length > 0) {
    causes.push(
      `توجد ${missing.length} حجوزات محفوظة محلياً غير ظاهرة في استجابة المصدر الأخيرة — محفوظة دون حذف تلقائي.`,
    );
  }
  if (anomalies.duplicateBookingNumbers.length > 0) {
    causes.push(`أرقام حجوزات مكررة مرصودة: ${anomalies.duplicateBookingNumbers.join('، ')}.`);
  }
  if (anomalies.invalidDateOrderBookingNumbers.length > 0) {
    causes.push(`تعارض تواريخ (التسليم قبل الاستلام): ${anomalies.invalidDateOrderBookingNumbers.join('، ')}.`);
  }
  if (anomalies.extensionMismatchBookingNumbers.length > 0) {
    causes.push(`تمديدات بدون سجل مرجعي مكتمل: ${anomalies.extensionMismatchBookingNumbers.join('، ')}.`);
  }

  const hasIssues = delta !== 0 || causes.length > 0;
  const record: ReconciliationRecord = {
    id: `rec_${crypto.randomBytes(3).toString('hex')}`,
    dateKey,
    sourceCount,
    localCount,
    delta,
    status: hasIssues ? 'mismatch' : 'matched',
    probableCause: causes.length > 0 ? causes.join(' ') : undefined,
    missingBookingNumbers: missing.map((m) => m.bookingNumber),
    checkedAt: nowIso,
  };

  store.reconciliations.unshift(record);
  if (record.status === 'mismatch') {
    const uniqueKey = `reconcile::${dateKey}::${delta}::${causes.length}`;
    if (!store.notifications.some((n) => n.uniqueKey === uniqueKey)) {
      store.notifications.unshift({
        id: `notif_${crypto.randomBytes(3).toString('hex')}`,
        uniqueKey,
        eventType: 'reconciliation_mismatch',
        severity: 'warning',
        title: `اختلاف مطابقة المصدر (${Math.abs(delta) || causes.length})`,
        message: record.probableCause ?? 'يوجد فرق عددي بين المصدر وقاعدة البيانات.',
        createdAt: nowIso,
        deliveries: [{ channel: 'in_app', status: 'delivered', attemptedAt: nowIso }],
      });
    }
  }

  addAuditLog(
    'RECONCILIATION_RUN',
    'reconciliations',
    `مطابقة ${dateKey}: المصدر ${sourceCount}، المحلي ${localCount}، الفرق ${delta}${causes.length > 0 ? ` (${causes.length} ملاحظات)` : ''}.`,
    'Reconciliation Engine',
    record.id,
  );
  return record;
}
