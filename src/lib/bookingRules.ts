import type {
  Booking,
  BookingSectionKey,
  DashboardMetrics,
  PriorityActionItem,
  SystemSettings,
} from '../types';
import { formatCallNumber } from './phone';
import {
  formatArabicDuration,
  formatZonedDateTime,
  isInZonedWeek,
  isSameZonedDay,
  isSameZonedMonth,
} from './time';

export const BOOKING_STATUS_LABELS: Record<Booking['bookingStatus'], string> = {
  created: 'تم الإنشاء',
  pending: 'معلق',
  confirmed: 'مؤكد',
  active: 'قيد التنفيذ',
  completed: 'مكتمل',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
};

export const EXECUTION_STATUS_LABELS: Record<Booking['pickupExecutionStatus'], string> = {
  not_started: 'لم يبدأ',
  in_progress: 'جاري التنفيذ',
  completed: 'مكتمل',
  missed: 'متأخر / فائت',
};

export const EXTENSION_STATUS_LABELS: Record<Booking['extensionStatus'], string> = {
  none: 'بدون تمديد',
  source_extended: 'ممتد من المصدر',
  local_rule_extended: 'ممتد بقاعدة محلية',
};

export function isTerminalExcludedFromOverdue(booking: Booking): boolean {
  return (
    booking.bookingStatus === 'cancelled' ||
    booking.bookingStatus === 'rejected' ||
    booking.bookingStatus === 'completed'
  );
}

/**
 * Overdue Pickup:
 * Pickup timestamp passed AND pickup is NOT completed AND booking is neither cancelled, rejected, nor completed.
 */
export function isPickupOverdue(booking: Booking, now: Date): boolean {
  if (isTerminalExcludedFromOverdue(booking)) return false;
  if (booking.pickupExecutionStatus === 'completed') return false;
  return new Date(booking.pickupAt).getTime() < now.getTime();
}

/**
 * Overdue Dropoff:
 * Dropoff timestamp passed AND dropoff is NOT completed AND booking is neither cancelled, rejected, nor completed.
 */
export function isDropoffOverdue(booking: Booking, now: Date): boolean {
  if (isTerminalExcludedFromOverdue(booking)) return false;
  if (booking.dropoffExecutionStatus === 'completed') return false;
  return new Date(booking.dropoffAt).getTime() < now.getTime();
}

export function isBookingOverdue(booking: Booking, now: Date): boolean {
  return isPickupOverdue(booking, now) || isDropoffOverdue(booking, now);
}

export function isBookingAutoExtended(booking: Booking): boolean {
  return (
    booking.extensionStatus === 'source_extended' ||
    booking.extensionStatus === 'local_rule_extended'
  );
}

export function matchesBookingSection(
  booking: Booking,
  section: BookingSectionKey,
  now: Date,
  timeZone = 'Asia/Riyadh',
  weekStartDay: 0 | 1 | 6 = 0,
): boolean {
  switch (section) {
    case 'all':
      return true;
    case 'created':
      return booking.bookingStatus === 'created';
    case 'pending':
      return booking.bookingStatus === 'pending';
    case 'overdue':
      return isBookingOverdue(booking, now);
    case 'overdue_pickup':
      return isPickupOverdue(booking, now);
    case 'overdue_dropoff':
      return isDropoffOverdue(booking, now);
    case 'auto_extended':
      return isBookingAutoExtended(booking);
    case 'rejected':
      return booking.bookingStatus === 'rejected';
    case 'cancelled':
      return booking.bookingStatus === 'cancelled';
    case 'today':
      return (
        isSameZonedDay(booking.pickupAt, now, timeZone) ||
        isSameZonedDay(booking.dropoffAt, now, timeZone) ||
        isSameZonedDay(booking.createdAt, now, timeZone)
      );
    case 'week':
      return (
        isInZonedWeek(booking.pickupAt, now, timeZone, weekStartDay) ||
        isInZonedWeek(booking.dropoffAt, now, timeZone, weekStartDay)
      );
    case 'month':
      return (
        isSameZonedMonth(booking.pickupAt, now, timeZone) ||
        isSameZonedMonth(booking.dropoffAt, now, timeZone)
      );
    default:
      return true;
  }
}

export function computeDashboardMetrics(
  bookings: Booking[],
  unreadNotifications: number,
  now: Date,
  timeZone = 'Asia/Riyadh',
  weekStartDay: 0 | 1 | 6 = 0,
): DashboardMetrics {
  let active = 0;
  let upcoming = 0;
  let completed = 0;
  let created = 0;
  let pending = 0;
  let overdue = 0;
  let overduePickup = 0;
  let overdueDropoff = 0;
  let attention = 0;
  let todayPickups = 0;
  let todayDropoffs = 0;
  let autoExtended = 0;
  let rejected = 0;
  let cancelled = 0;
  let todayBookings = 0;
  let weekBookings = 0;
  let monthBookings = 0;
  const nowMs = now.getTime();

  for (const b of bookings) {
    if (b.bookingStatus === 'active') active++;
    if (b.bookingStatus === 'completed') completed++;
    if (b.bookingStatus === 'created') created++;
    if (b.bookingStatus === 'pending') pending++;
    if (b.bookingStatus === 'rejected') rejected++;
    if (b.bookingStatus === 'cancelled') cancelled++;
    if (isBookingAutoExtended(b)) autoExtended++;

    if (
      !isTerminalExcludedFromOverdue(b) &&
      b.pickupExecutionStatus !== 'completed' &&
      new Date(b.pickupAt).getTime() > nowMs
    ) {
      upcoming++;
    }

    const pOver = isPickupOverdue(b, now);
    const dOver = isDropoffOverdue(b, now);
    if (pOver) overduePickup++;
    if (dOver) overdueDropoff++;
    if (pOver || dOver) overdue++;

    const hasPendingExt = (b.extensions ?? []).some((ext) => ext.status === 'pending');
    if (pOver || dOver || b.bookingStatus === 'pending' || Boolean(b.dataIntegrityIssue) || hasPendingExt) {
      attention++;
    }

    if (
      !isTerminalExcludedFromOverdue(b) &&
      isSameZonedDay(b.pickupAt, now, timeZone)
    ) {
      todayPickups++;
    }
    if (
      !isTerminalExcludedFromOverdue(b) &&
      isSameZonedDay(b.dropoffAt, now, timeZone)
    ) {
      todayDropoffs++;
    }

    if (matchesBookingSection(b, 'today', now, timeZone, weekStartDay)) todayBookings++;
    if (matchesBookingSection(b, 'week', now, timeZone, weekStartDay)) weekBookings++;
    if (matchesBookingSection(b, 'month', now, timeZone, weekStartDay)) monthBookings++;
  }

  return {
    total: bookings.length,
    active,
    upcoming,
    completed,
    created,
    pending,
    overdue,
    overduePickup,
    overdueDropoff,
    attention,
    todayPickups,
    todayDropoffs,
    autoExtended,
    rejected,
    cancelled,
    todayBookings,
    weekBookings,
    monthBookings,
    unreadNotifications,
  };
}

/**
 * Builds the Command Center "المطلوب الآن" priority action list strictly following the 7-tier hierarchy:
 * 1. Overdue Pickup
 * 2. Overdue Dropoff
 * 3. Upcoming Schedule (within 60 minutes)
 * 4. Pending Booking
 * 5. New / Created Booking
 * 6. Data Integrity Error
 * 7. Integration Issue
 */
export function buildPriorityActionQueue(
  bookings: Booking[],
  now: Date,
  integrationIssues: Array<{ id: string; title: string; detail: string; timestamp: string }> = [],
  upcomingWindowMinutes = 60,
): PriorityActionItem[] {
  const items: PriorityActionItem[] = [];
  const nowMs = now.getTime();
  const upcomingWindowMs = upcomingWindowMinutes * 60 * 1000;

  for (const b of bookings) {
    if (b.dataIntegrityIssue) {
      items.push({
        id: `data-${b.id}`,
        tier: 6,
        tierLabel: 'خطأ بيانات',
        requiredAction: `مراجعة الحقل: ${b.dataIntegrityIssue}`,
        booking: b,
        deltaMs: 0,
        isOverdue: false,
        targetTimestamp: b.sourceUpdatedAt,
      });
    }

    if (isTerminalExcludedFromOverdue(b)) continue;

    const pickupMs = new Date(b.pickupAt).getTime();
    const dropoffMs = new Date(b.dropoffAt).getTime();

    if (isPickupOverdue(b, now)) {
      items.push({
        id: `overdue-pickup-${b.id}`,
        tier: 1,
        tierLabel: 'استلام متأخر',
        requiredAction: 'التواصل الفوري مع العميل وتأكيد الاستلام',
        booking: b,
        deltaMs: pickupMs - nowMs,
        isOverdue: true,
        targetTimestamp: b.pickupAt,
      });
      continue;
    }

    if (isDropoffOverdue(b, now)) {
      items.push({
        id: `overdue-dropoff-${b.id}`,
        tier: 2,
        tierLabel: 'تسليم متأخر',
        requiredAction: 'متابعة إعادة المركبة أو تسجيل التمديد',
        booking: b,
        deltaMs: dropoffMs - nowMs,
        isOverdue: true,
        targetTimestamp: b.dropoffAt,
      });
      continue;
    }

    // Tier 3: Upcoming pickup or dropoff within window
    const pickupDelta = pickupMs - nowMs;
    const dropoffDelta = dropoffMs - nowMs;
    if (
      b.pickupExecutionStatus !== 'completed' &&
      pickupDelta >= 0 &&
      pickupDelta <= upcomingWindowMs
    ) {
      items.push({
        id: `upcoming-pickup-${b.id}`,
        tier: 3,
        tierLabel: 'موعد استلام قريب',
        requiredAction: 'تجهيز المركبة والتأكيد مع العميل قبل الموعد',
        booking: b,
        deltaMs: pickupDelta,
        isOverdue: false,
        targetTimestamp: b.pickupAt,
      });
      continue;
    }

    if (
      b.dropoffExecutionStatus !== 'completed' &&
      dropoffDelta >= 0 &&
      dropoffDelta <= upcomingWindowMs
    ) {
      items.push({
        id: `upcoming-dropoff-${b.id}`,
        tier: 3,
        tierLabel: 'موعد تسليم قريب',
        requiredAction: 'التحضير لاستلام المركبة وفحص الحالة',
        booking: b,
        deltaMs: dropoffDelta,
        isOverdue: false,
        targetTimestamp: b.dropoffAt,
      });
      continue;
    }

    if (b.bookingStatus === 'pending') {
      items.push({
        id: `pending-${b.id}`,
        tier: 4,
        tierLabel: 'حجز معلق',
        requiredAction: 'مراجعة حالة الحجز واعتماده أو التواصل مع العميل',
        booking: b,
        deltaMs: pickupDelta,
        isOverdue: false,
        targetTimestamp: b.pickupAt,
      });
      continue;
    }

    if (b.bookingStatus === 'created') {
      items.push({
        id: `created-${b.id}`,
        tier: 5,
        tierLabel: 'حجز جديد',
        requiredAction: 'التحقق من بيانات العميل وتأكيد الموعد',
        booking: b,
        deltaMs: pickupDelta,
        isOverdue: false,
        targetTimestamp: b.pickupAt,
      });
    }
  }

  for (const issue of integrationIssues) {
    items.push({
      id: `integration-${issue.id}`,
      tier: 7,
      tierLabel: 'مشكلة تكامل',
      requiredAction: 'فحص إعدادات تكامل Rental Gate وتحديث التوكن',
      issueTitle: issue.title,
      issueDetail: issue.detail,
      deltaMs: 0,
      isOverdue: false,
      targetTimestamp: issue.timestamp,
    });
  }

  // Sort by tier ascending, then most urgent (most overdue or soonest upcoming)
  return items.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    return a.deltaMs - b.deltaMs;
  });
}

/**
 * Generates a clean, ready-to-paste operational draft for a booking.
 */
export function buildBookingDraft(
  booking: Booking,
  timeZone = 'Asia/Riyadh',
  callingConfig?: SystemSettings['calling'],
  now: Date = new Date(),
): string {
  const callInfo = formatCallNumber(booking.customerPhone, callingConfig);
  const statusLabel = BOOKING_STATUS_LABELS[booking.bookingStatus];
  const pickupFormatted = formatZonedDateTime(booking.pickupAt, timeZone);
  const dropoffFormatted = formatZonedDateTime(booking.dropoffAt, timeZone);
  const overduePickup = isPickupOverdue(booking, now);
  const overdueDropoff = isDropoffOverdue(booking, now);

  const lines = [
    `TOP GUN — ملخص حجز #${booking.bookingNumber}`,
    `العميل: ${booking.customerName}`,
    `الجوال: ${booking.customerPhone} (اتصال مباشر: ${callInfo.dialString || '—'})`,
    `الحالة: ${statusLabel} | الاستلام: ${EXECUTION_STATUS_LABELS[booking.pickupExecutionStatus]} | التسليم: ${EXECUTION_STATUS_LABELS[booking.dropoffExecutionStatus]}`,
    `موعد الاستلام (${timeZone}): ${pickupFormatted}`,
    `موعد التسليم (${timeZone}): ${dropoffFormatted}`,
  ];

  if (booking.vehicle?.make || booking.vehicle?.model) {
    lines.push(
      `المركبة: ${[booking.vehicle.make, booking.vehicle.model, booking.vehicle.year].filter(Boolean).join(' ')}${booking.vehicle.plateNumber ? ` (${booking.vehicle.plateNumber})` : ''}`,
    );
  }

  if (overduePickup) {
    lines.push(
      `تنبيه: متأخر عن موعد الاستلام منذ ${formatArabicDuration(now.getTime() - new Date(booking.pickupAt).getTime())}`,
    );
  } else if (overdueDropoff) {
    lines.push(
      `تنبيه: متأخر عن موعد التسليم منذ ${formatArabicDuration(now.getTime() - new Date(booking.dropoffAt).getTime())}`,
    );
  }

  return lines.join('\n');
}

/**
 * Deterministic fingerprint for detecting booking changes without redundant DB writes.
 * Covers core identity, schedule, raw API status, extensions, discounts, payment, and integrity flags.
 */
export function computeBookingFingerprint(booking: Partial<Booking>): string {
  const canonical = JSON.stringify({
    bookingNumber: booking.bookingNumber,
    customerName: booking.customerName,
    customerPhone: booking.customerPhone,
    customerNationalId: booking.customerNationalId,
    customerEmail: booking.customerEmail,
    bookingStatus: booking.bookingStatus,
    rawStatus: booking.rawStatus,
    pickupExecutionStatus: booking.pickupExecutionStatus,
    dropoffExecutionStatus: booking.dropoffExecutionStatus,
    extensionStatus: booking.extensionStatus,
    extensions: booking.extensions,
    discounts: booking.discounts,
    pickupAt: booking.pickupAt,
    dropoffAt: booking.dropoffAt,
    originalDropoffAt: booking.originalDropoffAt,
    pickupLocation: booking.pickupLocation,
    returnLocation: booking.returnLocation,
    vehicle: booking.vehicle,
    payment: booking.payment,
    notes: booking.notes,
    dataIntegrityIssue: booking.dataIntegrityIssue,
  });
  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fp_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Deduplicates extension records while keeping chronological ordering.
 * Uses id first, or composite key of source + previous/new dropoff timestamps + duration.
 */
export function mergeExtensionRecords(
  existing: Booking['extensions'],
  incoming: Booking['extensions'],
): NonNullable<Booking['extensions']> {
  const seen = new Map<string, NonNullable<Booking['extensions']>[number]>();
  for (const item of [...(existing ?? []), ...(incoming ?? [])]) {
    const key =
      item.apiReference ||
      item.id ||
      `${item.source}:${item.previousDropoffAt}:${item.newDropoffAt}:${item.durationHours}`;
    const prev = seen.get(key);
    if (!prev || item.recordedAt.localeCompare(prev.recordedAt) >= 0) {
      seen.set(key, item);
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.extendedAt.localeCompare(b.extendedAt));
}

/**
 * Only confirmed or operator-recorded extensions should advance the active return date.
 */
export function shouldIncomingOverwriteLocal(
  currentSourceUpdatedAt: string,
  incomingSourceUpdatedAt: string,
): boolean {
  const currentMs = new Date(currentSourceUpdatedAt).getTime();
  const incomingMs = new Date(incomingSourceUpdatedAt).getTime();
  if (Number.isNaN(currentMs) || Number.isNaN(incomingMs)) return true;
  return incomingMs >= currentMs;
}

export interface DataAnomalySummary {
  duplicateBookingNumbers: string[];
  invalidDateOrderBookingNumbers: string[];
  extensionMismatchBookingNumbers: string[];
  missingFromSourceBookingNumbers: string[];
}

export function detectBookingAnomalies(bookings: Booking[]): DataAnomalySummary {
  const seenNumbers = new Map<string, number>();
  const invalidDateOrderBookingNumbers: string[] = [];
  const extensionMismatchBookingNumbers: string[] = [];
  const missingFromSourceBookingNumbers: string[] = [];

  for (const b of bookings) {
    const normKey = b.bookingNumber.trim().toLowerCase();
    seenNumbers.set(normKey, (seenNumbers.get(normKey) ?? 0) + 1);

    const pickupMs = new Date(b.pickupAt).getTime();
    const dropoffMs = new Date(b.dropoffAt).getTime();
    if (!Number.isNaN(pickupMs) && !Number.isNaN(dropoffMs) && dropoffMs < pickupMs) {
      invalidDateOrderBookingNumbers.push(b.bookingNumber);
    }

    const hasConfirmedExt = (b.extensions ?? []).some(
      (ext) => ext.status === 'confirmed' || ext.status === 'local_recorded',
    );
    if (b.extensionStatus !== 'none' && !b.originalDropoffAt && !hasConfirmedExt) {
      extensionMismatchBookingNumbers.push(b.bookingNumber);
    }

    if (b.missingFromSourceAt) {
      missingFromSourceBookingNumbers.push(b.bookingNumber);
    }
  }

  const duplicateBookingNumbers = Array.from(seenNumbers.entries())
    .filter(([, count]) => count > 1)
    .map(([key]) => key.toUpperCase());

  return {
    duplicateBookingNumbers,
    invalidDateOrderBookingNumbers,
    extensionMismatchBookingNumbers,
    missingFromSourceBookingNumbers,
  };
}
