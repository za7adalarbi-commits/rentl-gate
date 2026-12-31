import crypto from 'node:crypto';
import type { Booking, Customer, ReconciliationDiscrepancy, ReconciliationRecord, SyncJob } from '../src/types.ts';
import {
  computeBookingFingerprint,
  detectBookingAnomalies,
  isBookingOverdue,
  isCancelledOrRejectedBooking,
  isCancelledRawStatus,
  isConfirmedRawStatus,
  isDriverDeliveredStatus,
  isExcludedFromOverdue,
  isPickedUpRawStatus,
  isRejectedRawStatus,
  isVerifiedPickupOrActiveRental,
  mergeExtensionRecords,
  resolveOperationalClassification,
  shouldIncomingOverwriteLocal,
} from '../src/lib/bookingRules.ts';
import {
  emitImmediatePendingNotification,
  emitUniqueNotification,
  reconcileBookingNotifications,
} from '../src/lib/notifications.ts';
import { normalizePhoneForDedup } from '../src/lib/phone.ts';
import { addAuditLog, addBookingEvent, bumpBookingsGeneration, store } from './store.ts';

export interface SyncLookupIndexes {
  bookingIndexByNum: Map<string, number>;
  bookingIndexBySrc: Map<string, number>;
  customerByNationalId: Map<string, Customer>;
  customerByPhone: Map<string, Customer>;
}

export function buildSyncLookupIndexes(): SyncLookupIndexes {
  const bookingIndexByNum = new Map<string, number>();
  const bookingIndexBySrc = new Map<string, number>();
  for (let i = 0; i < store.bookings.length; i++) {
    const b = store.bookings[i];
    if (!b) continue;
    const numKey = typeof b.bookingNumber === 'string' ? b.bookingNumber.trim().toLowerCase() : '';
    if (numKey) bookingIndexByNum.set(numKey, i);
    const srcKey = typeof b.sourceId === 'string' ? b.sourceId.trim().toLowerCase() : '';
    if (srcKey) bookingIndexBySrc.set(srcKey, i);
  }
  const customerByNationalId = new Map<string, Customer>();
  const customerByPhone = new Map<string, Customer>();
  for (const c of store.customers) {
    if (c.nationalId) customerByNationalId.set(c.nationalId, c);
    if (c.phoneNormalized) customerByPhone.set(c.phoneNormalized, c);
  }
  return { bookingIndexByNum, bookingIndexBySrc, customerByNationalId, customerByPhone };
}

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

/**
 * Idempotent upsert of a booking from source:
 * - Never duplicates by bookingNumber OR sourceId
 * - Skips write when fingerprint is unchanged
 * - Logs explicit status_changed events and reconciles reminder notifications on change
 */
export interface UpsertBookingOptions {
  /** True during the very first full synchronization so historical pending records never emit false "new reservation" alerts. */
  isInitialSync?: boolean;
  /** Optional clock override for deterministic tests. */
  nowIso?: string;
}

export function upsertBookingFromSource(
  incoming: Booking,
  indexes?: SyncLookupIndexes,
  options?: UpsertBookingOptions,
): 'added' | 'updated' | 'unchanged' {
  // Never ingest or overwrite cancelled/rejected records during sync; existing historical DB records remain untouched.
  if (isCancelledOrRejectedBooking(incoming)) {
    return 'unchanged';
  }
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const incomingNumKey = typeof incoming?.bookingNumber === 'string' ? incoming.bookingNumber.trim().toLowerCase() : '';
  const incomingSrcKey = typeof incoming?.sourceId === 'string' ? incoming.sourceId.trim().toLowerCase() : '';
  if (!incomingNumKey && !incomingSrcKey) {
    return 'unchanged';
  }
  let existingIdx = -1;
  if (indexes) {
    const byNum = incomingNumKey ? indexes.bookingIndexByNum.get(incomingNumKey) : undefined;
    if (byNum !== undefined && store.bookings[byNum]) {
      existingIdx = byNum;
    } else if (incomingSrcKey.length > 0) {
      const bySrc = indexes.bookingIndexBySrc.get(incomingSrcKey);
      if (bySrc !== undefined && store.bookings[bySrc]) {
        existingIdx = bySrc;
      }
    }
  } else {
    existingIdx = store.bookings.findIndex((b) => {
      if (!b) return false;
      const bNum = typeof b.bookingNumber === 'string' ? b.bookingNumber.trim().toLowerCase() : '';
      const bSrc = typeof b.sourceId === 'string' ? b.sourceId.trim().toLowerCase() : '';
      return (
        (incomingNumKey.length > 0 && bNum === incomingNumKey) ||
        (incomingSrcKey.length > 0 && bSrc === incomingSrcKey)
      );
    });
  }

  // Ensure customer exists or link by nationalId / normalized phone (never by name alone)
  const normPhone = normalizePhoneForDedup(incoming.customerPhone);
  let matchedCustomer: Customer | undefined;
  if (indexes) {
    matchedCustomer =
      (incoming.customerNationalId ? indexes.customerByNationalId.get(incoming.customerNationalId) : undefined) ??
      (normPhone ? indexes.customerByPhone.get(normPhone) : undefined);
  } else {
    matchedCustomer = store.customers.find(
      (c) =>
        (incoming.customerNationalId && c.nationalId === incoming.customerNationalId) ||
        (normPhone && c.phoneNormalized === normPhone),
    );
  }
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
    if (indexes) {
      if (matchedCustomer.nationalId) indexes.customerByNationalId.set(matchedCustomer.nationalId, matchedCustomer);
      if (matchedCustomer.phoneNormalized) indexes.customerByPhone.set(matchedCustomer.phoneNormalized, matchedCustomer);
    }
  }
  const incomingRawStatus = (incoming.rawStatus ?? incoming.officialStatus ?? '').trim();
  const driverDeliveredIncoming = isDriverDeliveredStatus(incomingRawStatus);
  const pickedUpIncoming = isPickedUpRawStatus(incomingRawStatus);
  const cancelledIncoming = isCancelledRawStatus(incomingRawStatus) || incoming.bookingStatus === 'cancelled';
  const rejectedIncoming = isRejectedRawStatus(incomingRawStatus) || incoming.bookingStatus === 'rejected';
  const confirmedIncoming =
    !driverDeliveredIncoming &&
    !pickedUpIncoming &&
    !cancelledIncoming &&
    !rejectedIncoming &&
    incoming.bookingStatus !== 'created' &&
    incomingRawStatus.toUpperCase() !== 'CREATED' &&
    incoming.bookingStatus !== 'active' &&
    incoming.bookingStatus !== 'completed' &&
    incoming.pickupExecutionStatus !== 'completed' &&
    !incoming.actualPickupAt &&
    (incoming.bookingStatus === 'confirmed' || isConfirmedRawStatus(incomingRawStatus));
  const effectiveBookingStatus = driverDeliveredIncoming
    ? 'completed'
    : pickedUpIncoming
      ? 'active'
      : confirmedIncoming
        ? 'confirmed'
        : incoming.bookingStatus;
  const effectivePickupStatus = driverDeliveredIncoming || pickedUpIncoming
    ? 'completed'
    : incoming.pickupExecutionStatus;
  const effectiveDropoffStatus = driverDeliveredIncoming
    ? 'completed'
    : incoming.dropoffExecutionStatus;
  const linkedBooking: Booking = {
    ...incoming,
    bookingStatus: effectiveBookingStatus,
    rawStatus: incomingRawStatus || undefined, // Strictly preserve unmodified official Rental Gate status
    officialStatus: incomingRawStatus || undefined,
    operationalClassification: resolveOperationalClassification({
      rawStatus: incomingRawStatus || undefined,
      officialStatus: incomingRawStatus || undefined,
      bookingStatus: effectiveBookingStatus,
      pickupExecutionStatus: effectivePickupStatus,
      actualPickupAt: incoming.actualPickupAt,
    }),
    isDriverDeliveredCompleted: driverDeliveredIncoming || undefined,
    pickupExecutionStatus: effectivePickupStatus,
    dropoffExecutionStatus: effectiveDropoffStatus,
    customerId: matchedCustomer.id,
    dataFingerprint: '',
  };
  linkedBooking.dataFingerprint = computeBookingFingerprint(linkedBooking);

  if (existingIdx === -1) {
    // Push when using O(1) indexes to keep existing numeric indices valid in O(1); unshift otherwise.
    if (indexes) {
      const nextIdx = store.bookings.length;
      store.bookings.push(linkedBooking);
      indexes.bookingIndexByNum.set(incomingNumKey, nextIdx);
      if (incomingSrcKey) indexes.bookingIndexBySrc.set(incomingSrcKey, nextIdx);
    } else {
      store.bookings.unshift(linkedBooking);
    }
    bumpBookingsGeneration();
    addBookingEvent(
      linkedBooking.id,
      'synced_new',
      driverDeliveredIncoming
        ? `تم سحب الحجز #${linkedBooking.bookingNumber} بحالة رسمية (${incomingRawStatus}) وتصنيفه تلقائياً كمكتمل بعد التسليم من السائق.`
        : `تم سحب الحجز #${linkedBooking.bookingNumber} وحفظه دون تكرار.`,
      'Sync Engine',
      undefined,
      incomingRawStatus || undefined,
    );
    const isNewPending =
      !isExcludedFromOverdue(linkedBooking) &&
      !isVerifiedPickupOrActiveRental(linkedBooking) &&
      linkedBooking.bookingStatus === 'pending';
    // On subsequent/incremental syncs, a genuinely new pending reservation emits an immediate notification
    // regardless of its scheduled date. On initial synchronization, never spam historical pending records.
    if (isNewPending && !options?.isInitialSync) {
      store.notifications = emitImmediatePendingNotification(store.notifications, linkedBooking, {
        reason: 'new',
        nowIso,
        timeZone: store.settings.schedule.primaryTimezone,
      }).list;
    }
    store.notifications = reconcileBookingNotifications(
      store.notifications,
      linkedBooking,
      nowIso,
      store.settings.schedule.reminderLeadMinutes,
      store.settings.schedule.primaryTimezone,
    );
    return 'added';
  }

  const current = store.bookings[existingIdx];
  const currentAlreadyDriverCompleted =
    current.bookingStatus === 'completed' && isDriverDeliveredStatus(current.rawStatus);
  const currentAlreadyPickedUp =
    pickedUpIncoming &&
    current.pickupExecutionStatus === 'completed' &&
    current.operationalClassification === 'PICKED_UP';
  const currentAlreadyAwaitingPickup =
    confirmedIncoming &&
    current.bookingStatus === 'confirmed' &&
    current.operationalClassification === 'AWAITING_PICKUP';
  if (
    current.dataFingerprint === linkedBooking.dataFingerprint &&
    (!driverDeliveredIncoming || currentAlreadyDriverCompleted) &&
    (!pickedUpIncoming || currentAlreadyPickedUp) &&
    (!confirmedIncoming || currentAlreadyAwaitingPickup)
  ) {
    return 'unchanged';
  }

  const isOlderIncoming = !shouldIncomingOverwriteLocal(current.sourceUpdatedAt, incoming.sourceUpdatedAt);
  const hasMissingBackfill =
    (!current.vehicle?.companyName && Boolean(linkedBooking.vehicle?.companyName)) ||
    (!current.payment?.baseAmount && linkedBooking.payment?.baseAmount !== undefined) ||
    (!current.payment?.extensionFee && linkedBooking.payment?.extensionFee !== undefined) ||
    (!current.payment?.discountAmount && linkedBooking.payment?.discountAmount !== undefined) ||
    (!current.payment?.taxAmount && linkedBooking.payment?.taxAmount !== undefined) ||
    (!current.payment?.remainingAmount && linkedBooking.payment?.remainingAmount !== undefined) ||
    (!current.cancellation?.reason && Boolean(linkedBooking.cancellation?.reason)) ||
    (!current.rejection?.reason && Boolean(linkedBooking.rejection?.reason)) ||
    (!current.actualPickupAt && Boolean(linkedBooking.actualPickupAt)) ||
    (!current.actualDropoffAt && Boolean(linkedBooking.actualDropoffAt));

  // Never overwrite newer confirmed information with older incoming source data, unless backfilling previously missing official fields.
  if (isOlderIncoming && !hasMissingBackfill) {
    return 'unchanged';
  }

  const mergedExtensions = mergeExtensionRecords(current.extensions, linkedBooking.extensions);
  const incomingHasName = Boolean(linkedBooking.customerName && linkedBooking.customerName !== 'غير متوفر');
  const nextRawStatus = linkedBooking.rawStatus ?? current.rawStatus ?? current.bookingStatus;
  const isDriverDeliveredNow = isDriverDeliveredStatus(nextRawStatus);
  const isPickedUpNow = isPickedUpRawStatus(nextRawStatus);
  const isConfirmedNow =
    !isDriverDeliveredNow &&
    !isPickedUpNow &&
    !isCancelledRawStatus(nextRawStatus) &&
    !isRejectedRawStatus(nextRawStatus) &&
    linkedBooking.bookingStatus !== 'cancelled' &&
    linkedBooking.bookingStatus !== 'rejected' &&
    linkedBooking.bookingStatus !== 'created' &&
    linkedBooking.bookingStatus !== 'active' &&
    linkedBooking.bookingStatus !== 'completed' &&
    linkedBooking.pickupExecutionStatus !== 'completed' &&
    !(linkedBooking.actualPickupAt ?? current.actualPickupAt) &&
    (linkedBooking.bookingStatus === 'confirmed' || isConfirmedRawStatus(nextRawStatus));

  // Reconcile any pending local extension requests against verified official Rental Gate dates
  let autoConfirmedExtCount = 0;
  const reconciledExtensions = mergedExtensions.map((ext) => {
    if (ext.status !== 'pending' || !ext.requestedNewDropoffAt) return ext;
    const field = ext.targetField ?? 'dropoffAt';
    const officialDateIso = field === 'pickupAt' ? linkedBooking.pickupAt : linkedBooking.dropoffAt;
    const officialMs = new Date(officialDateIso).getTime();
    const requestedMs = new Date(ext.requestedNewDropoffAt).getTime();
    if (Number.isFinite(officialMs) && Number.isFinite(requestedMs) && Math.abs(officialMs - requestedMs) <= 15 * 60 * 1000) {
      autoConfirmedExtCount++;
      return {
        ...ext,
        status: 'confirmed' as const,
        syncState: 'synced_official' as const,
        newDropoffAt: officialDateIso,
        confirmedOfficialDate: officialDateIso,
        confirmedAt: nowIso,
        apiResponseSummary: 'تم التحقق من مطابقة الموعد الجديد في مزامنة Rental Gate الرسمية.',
      };
    }
    return ext;
  });

  const mergeOptionalMeta = <T extends object>(prev?: T, next?: T): T | undefined => {
    if (!prev && !next) return undefined;
    const out: Record<string, unknown> = { ...((prev ?? {}) as Record<string, unknown>) };
    if (next) {
      for (const [k, v] of Object.entries(next as Record<string, unknown>)) {
        if (v !== undefined && v !== null && v !== '') {
          out[k] = v;
        }
      }
    }
    return Object.keys(out).length > 0 ? (out as T) : undefined;
  };

  const mergedCancellation = mergeOptionalMeta(current.cancellation, linkedBooking.cancellation);
  const mergedRejection = mergeOptionalMeta(current.rejection, linkedBooking.rejection);
  const mergedVehicle = mergeOptionalMeta(current.vehicle, linkedBooking.vehicle);
  const mergedPayment = mergeOptionalMeta(current.payment, linkedBooking.payment);
  const mergedRawTimestamps = mergeOptionalMeta(current.rawTimestamps, linkedBooking.rawTimestamps);

  const merged: Booking = {
    ...current,
    ...(isOlderIncoming ? {} : linkedBooking),
    id: current.id, // Preserve internal UUID
    bookingNumber: (!isOlderIncoming && linkedBooking.bookingNumber?.trim()) || current.bookingNumber,
    sourceId: (!isOlderIncoming && linkedBooking.sourceId?.trim()) || current.sourceId,
    createdAt: (!isOlderIncoming && linkedBooking.createdAt?.trim()) || current.createdAt,
    pickupAt: (!isOlderIncoming && linkedBooking.pickupAt?.trim()) || current.pickupAt,
    dropoffAt: (!isOlderIncoming && linkedBooking.dropoffAt?.trim()) || current.dropoffAt,
    sourceUpdatedAt: (!isOlderIncoming && linkedBooking.sourceUpdatedAt?.trim()) || current.sourceUpdatedAt,
    bookingStatus: isOlderIncoming
      ? current.bookingStatus
      : isDriverDeliveredNow
        ? 'completed'
        : isPickedUpNow
          ? 'active'
          : isConfirmedNow
            ? 'confirmed'
            : linkedBooking.bookingStatus,
    customerName: incomingHasName && !isOlderIncoming ? linkedBooking.customerName : current.customerName,
    customerPhone: (!isOlderIncoming ? linkedBooking.customerPhone : '') || current.customerPhone,
    customerNationalId: (!isOlderIncoming ? linkedBooking.customerNationalId : undefined) ?? current.customerNationalId,
    customerEmail: (!isOlderIncoming ? linkedBooking.customerEmail : undefined) ?? current.customerEmail,
    pickupLocation: (!isOlderIncoming && linkedBooking.pickupLocation?.trim()) || current.pickupLocation,
    returnLocation: (!isOlderIncoming && linkedBooking.returnLocation?.trim()) || current.returnLocation,
    vehicle: mergedVehicle,
    payment: mergedPayment,
    notes: (!isOlderIncoming ? linkedBooking.notes : undefined) ?? current.notes,
    cancellation: mergedCancellation,
    rejection: mergedRejection,
    rawTimestamps: mergedRawTimestamps,
    actualPickupAt: (!isOlderIncoming ? linkedBooking.actualPickupAt : undefined) ?? current.actualPickupAt,
    actualDropoffAt: (!isOlderIncoming ? linkedBooking.actualDropoffAt : undefined) ?? current.actualDropoffAt,
    rawStatus: isOlderIncoming ? current.rawStatus : nextRawStatus, // Preserve original official status verbatim
    officialStatus: isOlderIncoming ? (current.officialStatus ?? current.rawStatus) : nextRawStatus,
    operationalClassification: isOlderIncoming
      ? (current.operationalClassification ?? resolveOperationalClassification(current))
      : resolveOperationalClassification({
          rawStatus: nextRawStatus,
          officialStatus: nextRawStatus,
          bookingStatus: isDriverDeliveredNow
            ? 'completed'
            : isPickedUpNow
              ? 'active'
              : isConfirmedNow
                ? 'confirmed'
                : linkedBooking.bookingStatus,
          pickupExecutionStatus: isDriverDeliveredNow || isPickedUpNow ? 'completed' : linkedBooking.pickupExecutionStatus,
          actualPickupAt: linkedBooking.actualPickupAt ?? current.actualPickupAt,
        }),
    isDriverDeliveredCompleted: isOlderIncoming ? current.isDriverDeliveredCompleted : (isDriverDeliveredNow || undefined),
    pickupExecutionStatus: isOlderIncoming
      ? current.pickupExecutionStatus
      : isDriverDeliveredNow || isPickedUpNow
        ? 'completed'
        : linkedBooking.pickupExecutionStatus,
    dropoffExecutionStatus: isOlderIncoming ? current.dropoffExecutionStatus : (isDriverDeliveredNow ? 'completed' : linkedBooking.dropoffExecutionStatus),
    originalDropoffAt: current.originalDropoffAt ?? linkedBooking.originalDropoffAt ?? (autoConfirmedExtCount > 0 ? current.dropoffAt : undefined),
    extensions: reconciledExtensions.length > 0 ? reconciledExtensions : undefined,
    extensionStatus:
      autoConfirmedExtCount > 0
        ? 'source_extended'
        : current.extensionStatus !== 'none'
          ? current.extensionStatus
          : linkedBooking.extensionStatus,
    missingFromSourceAt: undefined,
    sourceOrderIndex: linkedBooking.sourceOrderIndex ?? current.sourceOrderIndex,
    sourcePass: linkedBooking.sourcePass ?? current.sourcePass,
  };
  merged.dataFingerprint = computeBookingFingerprint(merged);
  store.bookings[existingIdx] = merged;
  bumpBookingsGeneration();
  if (indexes) {
    indexes.bookingIndexByNum.set(merged.bookingNumber.trim().toLowerCase(), existingIdx);
    if (merged.sourceId) indexes.bookingIndexBySrc.set(merged.sourceId.trim().toLowerCase(), existingIdx);
  }

  const prevRaw = current.rawStatus ?? current.bookingStatus;
  const nextRaw = merged.rawStatus ?? merged.bookingStatus;
  if (isDriverDeliveredNow && !currentAlreadyDriverCompleted) {
    addBookingEvent(
      merged.id,
      'status_changed',
      `تم التحقق من التسليم من قبل السائق (${nextRaw}) وتصنيف الحجز #${merged.bookingNumber} تلقائياً كمكتمل مع الاحتفاظ بالحالة الرسمية الأصلية.`,
      'Sync Engine',
      prevRaw,
      nextRaw,
    );
  } else if (prevRaw !== nextRaw || current.bookingStatus !== merged.bookingStatus) {
    addBookingEvent(
      merged.id,
      'status_changed',
      `تغيّرت حالة الحجز #${merged.bookingNumber} من ${prevRaw} إلى ${nextRaw}.`,
      'Sync Engine',
      prevRaw,
      nextRaw,
    );
  } else {
    addBookingEvent(
      merged.id,
      'synced_update',
      `تم تحديث بيانات الحجز #${merged.bookingNumber} بعد اكتشاف تغير في بصمة البيانات.`,
      'Sync Engine',
      current.dataFingerprint,
      merged.dataFingerprint,
    );
  }

  const wasPending =
    !isExcludedFromOverdue(current) &&
    !isVerifiedPickupOrActiveRental(current) &&
    current.bookingStatus === 'pending';
  const isNowPending =
    !isExcludedFromOverdue(merged) &&
    !isVerifiedPickupOrActiveRental(merged) &&
    merged.bookingStatus === 'pending';
  if (!isOlderIncoming && !wasPending && isNowPending) {
    // Transition from another status into pending triggers one immediate notification regardless of scheduled date.
    store.notifications = emitImmediatePendingNotification(store.notifications, merged, {
      reason: 'transition',
      previousStatus: prevRaw,
      nowIso,
      timeZone: store.settings.schedule.primaryTimezone,
    }).list;
  }

  store.notifications = reconcileBookingNotifications(
    store.notifications,
    merged,
    nowIso,
    store.settings.schedule.reminderLeadMinutes,
    store.settings.schedule.primaryTimezone,
  );

  // Emit deduplicated notifications if a pending extension was officially confirmed by sync
  if (autoConfirmedExtCount > 0) {
    const nowDate = new Date(nowIso);
    const stillOverdue = isBookingOverdue(merged, nowDate);
    for (const ext of reconciledExtensions) {
      if (ext.status === 'confirmed' && ext.confirmedAt === nowIso) {
        addBookingEvent(
          merged.id,
          'extension_confirmed',
          `تم تأكيد طلب تمديد الحجز #${merged.bookingNumber} تلقائياً بعد تطابق الموعد الرسمي في Rental Gate.`,
          'Sync Engine',
          ext.previousDropoffAt,
          ext.confirmedOfficialDate ?? ext.newDropoffAt,
        );
        store.notifications = emitUniqueNotification(store.notifications, {
          uniqueKey: `${merged.id}::extension_confirmed::${ext.id}`,
          eventType: 'extension_confirmed',
          severity: 'info',
          title: `تم تأكيد تمديد الحجز #${merged.bookingNumber}`,
          message: `تم التحقق من الموعد الجديد رسمياً في Rental Gate.`,
          bookingId: merged.id,
          bookingNumber: merged.bookingNumber,
          createdAt: nowIso,
        }).list;
        store.notifications = emitUniqueNotification(store.notifications, {
          uniqueKey: `${merged.id}::booking_date_changed::${ext.id}`,
          eventType: 'booking_date_changed',
          severity: 'info',
          title: `تغيّر موعد الحجز #${merged.bookingNumber}`,
          message: `تم تحديث الموعد الرسمي إلى ${ext.confirmedOfficialDate ?? ext.newDropoffAt}.`,
          bookingId: merged.id,
          bookingNumber: merged.bookingNumber,
          createdAt: nowIso,
        }).list;
        store.notifications = emitUniqueNotification(store.notifications, {
          uniqueKey: `${merged.id}::${stillOverdue ? 'overdue_remains_active' : 'overdue_resolved'}::${ext.id}`,
          eventType: stillOverdue ? 'overdue_remains_active' : 'overdue_resolved',
          severity: stillOverdue ? 'warning' : 'info',
          title: stillOverdue
            ? `الحجز #${merged.bookingNumber} لا يزال متأخراً`
            : `انتهى تأخر الحجز #${merged.bookingNumber}`,
          message: stillOverdue
            ? `رغم تأكيد التمديد، الموعد الجديد لا يزال متجاوزاً للوقت الحالي.`
            : `أصبح الحجز #${merged.bookingNumber} ضمن الموعد النظامي بعد تأكيد التمديد.`,
          bookingId: merged.id,
          bookingNumber: merged.bookingNumber,
          createdAt: nowIso,
        }).list;
      }
    }
  }
  return 'updated';
}

export function triggerSyncJob(): { error: string } {
  return {
    error: 'تم استبدال المحاكاة المحلية بالمزامنة المباشرة من Rental Gate API عبر runUpstreamBookingsSync.',
  };
}

export function pauseSyncJob(jobId: string): SyncJob | null {
  const job = store.syncJobs.find((j) => j.id === jobId);
  if (!job || job.status !== 'running') return null;
  job.status = 'paused';
  store.activeSyncLock = null;
  addAuditLog('SYNC_PAUSED', 'sync_jobs', `تم إيقاف السحب مؤقتاً عند النقطة ${job.checkpointCursor}.`, 'مدير العمليات', jobId);
  return job;
}

export function resumeSyncJob(_jobId: string): SyncJob | null {
  // Resuming legacy fabricated batch runners is disabled; trigger a real upstream pull via /api/bookings/sync.
  return null;
}

export interface FieldDiscrepancy {
  bookingNumber: string;
  field: string;
  apiValue: string;
  localValue: string;
}

export interface LiveReconciliationReport {
  record: ReconciliationRecord;
  exactMatches: number;
  fieldDiscrepancies: FieldDiscrepancy[];
  onlyInSource: string[];
  onlyInLocal: string[];
}

/**
 * Compares live Rental Gate API records directly against local TOP GUN records field-by-field.
 * Never auto-deletes missing bookings; flags discrepancies honestly for review.
 */
export function reconcileAgainstSourceRecords(
  sourceRecords: Booking[],
  localRecords: Booking[],
  options?: {
    countSource?: 'api_verified' | 'local_calculated' | 'incomplete';
    truncated?: boolean;
    expectedTotalFromApi?: number;
  },
): LiveReconciliationReport {
  const nowIso = new Date().toISOString();
  const dateKey = nowIso.slice(0, 10);
  const localByKey = new Map<string, Booking>();
  const localCountByNum = new Map<string, number>();
  const apiStatusCounts: Record<string, number> = {};
  const localStatusCounts: Record<string, number> = {};

  // Compare only active/operational records; historical cancelled/rejected records are intentionally excluded from sync.
  const activeLocalRecords = localRecords.filter((b) => !isCancelledOrRejectedBooking(b));
  const activeSourceRecords = sourceRecords.filter((b) => !isCancelledOrRejectedBooking(b));

  for (const b of activeLocalRecords) {
    const numKey = b.bookingNumber.trim().toLowerCase();
    localCountByNum.set(numKey, (localCountByNum.get(numKey) ?? 0) + 1);
    localByKey.set(numKey, b);
    if (b.sourceId) localByKey.set(`src:${b.sourceId.trim().toLowerCase()}`, b);
    const st = (b.rawStatus ?? b.officialStatus ?? b.bookingStatus ?? 'UNKNOWN').trim();
    localStatusCounts[st] = (localStatusCounts[st] ?? 0) + 1;
  }

  let duplicateCount = 0;
  const discrepancies: ReconciliationDiscrepancy[] = [];
  for (const [numKey, count] of localCountByNum.entries()) {
    if (count > 1) {
      duplicateCount += count - 1;
      if (discrepancies.length < 250) {
        discrepancies.push({
          bookingNumber: numKey.toUpperCase(),
          type: 'duplicate',
          field: 'bookingNumber',
          sourceValue: '1',
          localValue: String(count),
        });
      }
    }
  }

  const fieldDiscrepancies: FieldDiscrepancy[] = [];
  const onlyInSource: string[] = [];
  const matchedLocalIds = new Set<string>();
  let exactMatches = 0;
  let statusMismatches = 0;
  let dateMismatches = 0;
  let financialMismatches = 0;
  let companyMismatches = 0;

  for (const src of activeSourceRecords) {
    const srcStatus = (src.rawStatus ?? src.officialStatus ?? src.bookingStatus ?? 'UNKNOWN').trim();
    apiStatusCounts[srcStatus] = (apiStatusCounts[srcStatus] ?? 0) + 1;

    const local =
      localByKey.get(src.bookingNumber.trim().toLowerCase()) ??
      (src.sourceId ? localByKey.get(`src:${src.sourceId.trim().toLowerCase()}`) : undefined);
    if (!local) {
      onlyInSource.push(src.bookingNumber);
      if (discrepancies.length < 250) {
        discrepancies.push({
          bookingNumber: src.bookingNumber,
          type: 'missing_local',
          field: 'record',
          sourceValue: srcStatus,
          localValue: 'غير موجود',
        });
      }
      continue;
    }
    matchedLocalIds.add(local.id);
    const diffsBefore = fieldDiscrepancies.length;
    let recStatusDiff = false;
    let recDateDiff = false;
    let recFinDiff = false;
    let recCompDiff = false;

    const compare = (
      field: string,
      a: string,
      l: string,
      category: ReconciliationDiscrepancy['type'] = 'other',
    ) => {
      if (a !== l) {
        if (category === 'status') recStatusDiff = true;
        else if (category === 'date') recDateDiff = true;
        else if (category === 'financial') recFinDiff = true;
        else if (category === 'company') recCompDiff = true;

        if (fieldDiscrepancies.length < 250) {
          fieldDiscrepancies.push({ bookingNumber: src.bookingNumber, field, apiValue: a, localValue: l });
        }
        if (discrepancies.length < 250) {
          discrepancies.push({ bookingNumber: src.bookingNumber, type: category, field, sourceValue: a, localValue: l });
        }
      }
    };

    compare('rawStatus', String(src.rawStatus ?? src.bookingStatus), String(local.rawStatus ?? local.bookingStatus), 'status');
    compare('customerName', src.customerName || '', local.customerName || '', 'other');
    compare('customerPhone', src.customerPhone || '', local.customerPhone || '', 'other');
    compare('companyName', src.vehicle?.companyName || '', local.vehicle?.companyName || '', 'company');
    compare('createdAt', (src.createdAt || '').slice(0, 16), (local.createdAt || '').slice(0, 16), 'date');
    compare('pickupAt', (src.pickupAt || '').slice(0, 16), (local.pickupAt || '').slice(0, 16), 'date');
    compare('dropoffAt', (src.dropoffAt || '').slice(0, 16), (local.dropoffAt || '').slice(0, 16), 'date');
    compare('actualPickupAt', (src.actualPickupAt || '').slice(0, 16), (local.actualPickupAt || '').slice(0, 16), 'date');
    compare('actualDropoffAt', (src.actualDropoffAt || '').slice(0, 16), (local.actualDropoffAt || '').slice(0, 16), 'date');
    compare('baseAmount', String(src.payment?.baseAmount ?? ''), String(local.payment?.baseAmount ?? ''), 'financial');
    compare('extensionFee', String(src.payment?.extensionFee ?? ''), String(local.payment?.extensionFee ?? ''), 'financial');
    compare('discountAmount', String(src.payment?.discountAmount ?? ''), String(local.payment?.discountAmount ?? ''), 'financial');
    compare('taxAmount', String(src.payment?.taxAmount ?? ''), String(local.payment?.taxAmount ?? ''), 'financial');
    compare('totalAmount', String(src.payment?.totalAmount ?? ''), String(local.payment?.totalAmount ?? ''), 'financial');
    compare('paidAmount', String(src.payment?.paidAmount ?? ''), String(local.payment?.paidAmount ?? ''), 'financial');
    compare('remainingAmount', String(src.payment?.remainingAmount ?? ''), String(local.payment?.remainingAmount ?? ''), 'financial');
    compare('paymentStatus', String(src.payment?.paymentStatusRaw ?? src.payment?.paymentStatus ?? ''), String(local.payment?.paymentStatusRaw ?? local.payment?.paymentStatus ?? ''), 'financial');
    compare('paymentMethod', String(src.payment?.paymentMethod ?? ''), String(local.payment?.paymentMethod ?? ''), 'financial');
    compare('cancellationReason', src.cancellation?.reason ?? '', local.cancellation?.reason ?? '', 'other');
    compare('rejectionReason', src.rejection?.reason ?? '', local.rejection?.reason ?? '', 'other');

    if (recStatusDiff) statusMismatches++;
    if (recDateDiff) dateMismatches++;
    if (recFinDiff) financialMismatches++;
    if (recCompDiff) companyMismatches++;
    if (fieldDiscrepancies.length === diffsBefore) exactMatches++;
  }

  const onlyInLocal = activeLocalRecords
    .filter((b) => !matchedLocalIds.has(b.id))
    .map((b) => b.bookingNumber);

  const effectiveSourceCount =
    typeof options?.expectedTotalFromApi === 'number' && options.expectedTotalFromApi >= activeSourceRecords.length
      ? options.expectedTotalFromApi
      : activeSourceRecords.length;
  const delta = effectiveSourceCount - activeLocalRecords.length;
  const isTruncated = Boolean(options?.truncated);
  const countSource: ReconciliationRecord['countSource'] = isTruncated
    ? 'incomplete'
    : options?.countSource ?? 'api_verified';

  const causes: string[] = [];
  if (isTruncated) {
    causes.push('استجابة Rental Gate غير مكتملة (تم إيقاف السحب مبكراً أو تجاوز المهلة).');
  }
  if (onlyInSource.length > 0) {
    causes.push(`يوجد ${onlyInSource.length} حجز في Rental Gate غير محفوظ محلياً بعد.`);
  }
  if (onlyInLocal.length > 0) {
    causes.push(`يوجد ${onlyInLocal.length} حجز محلي غير ظاهر في الاستجابة الأخيرة (محفوظ دون حذف).`);
  }
  if (duplicateCount > 0) {
    causes.push(`تم رصد ${duplicateCount} سجل مكرر محلياً.`);
  }
  if (fieldDiscrepancies.length > 0) {
    causes.push(`تم رصد ${fieldDiscrepancies.length} اختلاف حقل بين API وقاعدة البيانات.`);
  }

  const hasIssues = delta !== 0 || causes.length > 0 || isTruncated;
  const record: ReconciliationRecord = {
    id: `rec_${crypto.randomBytes(3).toString('hex')}`,
    dateKey,
    sourceCount: effectiveSourceCount,
    localCount: activeLocalRecords.length,
    delta,
    status: hasIssues ? 'mismatch' : 'matched',
    countSource,
    probableCause: causes.length > 0 ? causes.join(' ') : undefined,
    missingBookingNumbers: onlyInLocal,
    missingCount: onlyInSource.length,
    duplicateCount,
    exactMatches,
    statusMismatches,
    dateMismatches,
    financialMismatches,
    companyMismatches,
    apiStatusCounts,
    localStatusCounts,
    truncated: isTruncated,
    discrepancies,
    checkedAt: nowIso,
  };

  store.reconciliations.unshift(record);
  if (record.status === 'mismatch') {
    const uniqueKey = `reconcile::${dateKey}::${delta}::${fieldDiscrepancies.length}::${duplicateCount}`;
    if (!store.notifications.some((n) => n.uniqueKey === uniqueKey)) {
      store.notifications.unshift({
        id: `notif_${crypto.randomBytes(3).toString('hex')}`,
        uniqueKey,
        eventType: 'reconciliation_mismatch',
        severity: 'warning',
        title: `اختلاف مطابقة المصدر (${Math.abs(delta) || fieldDiscrepancies.length || duplicateCount})`,
        message: record.probableCause ?? 'يوجد فرق بين بيانات المصدر وقاعدة البيانات.',
        createdAt: nowIso,
        deliveries: [{ channel: 'in_app', status: 'delivered', attemptedAt: nowIso }],
      });
    }
  }

  addAuditLog(
    'RECONCILIATION_RUN',
    'reconciliations',
    `مطابقة فعلية ${dateKey}: المصدر ${effectiveSourceCount}، المحلي ${activeLocalRecords.length}، مطابق ${exactMatches}، اختلافات ${fieldDiscrepancies.length}، مكرر ${duplicateCount}.`,
    'Reconciliation Engine',
    record.id,
  );
  return { record, exactMatches, fieldDiscrepancies, onlyInSource, onlyInLocal };
}

/**
 * Local integrity audit fallback when no upstream API snapshot is supplied.
 * Explicitly flags local anomalies without fabricating upstream counts.
 */
export function runReconciliation(): ReconciliationRecord {
  const nowIso = new Date().toISOString();
  const dateKey = nowIso.slice(0, 10);
  const activeBookings = store.bookings.filter((b) => !isCancelledOrRejectedBooking(b));
  const anomalies = detectBookingAnomalies(activeBookings);
  const missing = activeBookings.filter((b) => Boolean(b.missingFromSourceAt));
  const localCount = activeBookings.length;
  const sourceCount = Math.max(0, localCount - missing.length);
  const delta = sourceCount - localCount;
  const localStatusCounts: Record<string, number> = {};
  for (const b of activeBookings) {
    const st = (b.rawStatus ?? b.officialStatus ?? b.bookingStatus ?? 'UNKNOWN').trim();
    localStatusCounts[st] = (localStatusCounts[st] ?? 0) + 1;
  }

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
    countSource: 'local_calculated',
    probableCause: causes.length > 0 ? causes.join(' ') : undefined,
    missingBookingNumbers: missing.map((m) => m.bookingNumber),
    duplicateCount: anomalies.duplicateBookingNumbers.length,
    localStatusCounts,
    checkedAt: nowIso,
  };

  store.reconciliations.unshift(record);
  addAuditLog(
    'RECONCILIATION_RUN',
    'reconciliations',
    `فحص سلامة محلي ${dateKey}: المحلي ${localCount}، ملاحظات ${causes.length}.`,
    'Reconciliation Engine',
    record.id,
  );
  return record;
}
