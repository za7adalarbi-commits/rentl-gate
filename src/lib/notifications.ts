import type { Booking, NotificationEventType, SystemNotification } from '../types.ts';
import {
  getEffectiveReturnDateIso,
  isBookingEligibleForPendingNotification,
  isBookingEligibleForPickupNotification,
  isBookingEligibleForReturnNotification,
  isCancelledOrRejectedBooking,
  isHistoricalOverdue,
  isPreviousDayOverdue,
  isTerminalExcludedFromOverdue,
} from './bookingRules.ts';
import { isStrictlyCreatedReservation } from './createdReservations.ts';
import { formatZonedDateTime } from './time.ts';

/**
 * Builds a deterministic unique notification key so reminders and alerts are never duplicated.
 */
export function buildNotificationUniqueKey(
  bookingId: string,
  eventType: NotificationEventType,
  scheduleIso: string,
): string {
  return `${bookingId}::${eventType}::${scheduleIso}`;
}

/**
 * Plans scheduled smart notifications for a booking strictly using:
 * - Official status & operational eligibility (never date-only)
 * - Pickup (استلام): TODAY ONLY (full calendar date === currentOperatingDate in `timeZone`)
 * - Return (تسليم): TODAY ONLY using latest verified extension date (=== currentOperatingDate in `timeZone`)
 * - Pending (معلقة): TODAY AND ALL FUTURE DATES (>= currentOperatingDate in `timeZone`)
 * Cancelled, rejected, completed, CREATED, and previous-day reservations produce zero scheduled notifications.
 * "مسحوبة" (PICKED_UP) bookings never produce pickup notifications.
 * Note: immediate new-pending / transition-to-pending notifications are emitted separately via `emitImmediatePendingNotification`.
 */
export function planBookingReminders(
  booking: Booking,
  leadMinutes = 5,
  now?: Date,
  timeZone = 'Asia/Riyadh',
): Array<{
  uniqueKey: string;
  eventType: NotificationEventType;
  scheduledFor: string;
  title: string;
  message: string;
  severity: 'critical' | 'warning' | 'info';
}> {
  if (
    isCancelledOrRejectedBooking(booking) ||
    isTerminalExcludedFromOverdue(booking) ||
    isStrictlyCreatedReservation(booking)
  ) {
    return [];
  }

  const refNow = now ?? new Date();
  if (isPreviousDayOverdue(booking, refNow, timeZone) || isHistoricalOverdue(booking, refNow, timeZone)) {
    // Do NOT trigger current-day notifications for overdue reservations from ANY previous calendar day.
    return [];
  }

  const planned: Array<{
    uniqueKey: string;
    eventType: NotificationEventType;
    scheduledFor: string;
    title: string;
    message: string;
    severity: 'critical' | 'warning' | 'info';
  }> = [];

  const leadMs = leadMinutes * 60 * 1000;

  if (isBookingEligibleForPickupNotification(booking, refNow, timeZone)) {
    const pickupMs = new Date(booking.pickupAt).getTime();
    if (Number.isFinite(pickupMs)) {
      const prePickupIso = new Date(pickupMs - leadMs).toISOString();
      planned.push({
        uniqueKey: buildNotificationUniqueKey(booking.id, 'pickup_in_5m', prePickupIso),
        eventType: 'pickup_in_5m',
        scheduledFor: prePickupIso,
        title: `استلام خلال ${leadMinutes} دقائق — #${booking.bookingNumber}`,
        message: `العميل ${booking.customerName} لديه موعد استلام قريب جداً.`,
        severity: 'warning',
      });
      planned.push({
        uniqueKey: buildNotificationUniqueKey(booking.id, 'pickup_due', booking.pickupAt),
        eventType: 'pickup_due',
        scheduledFor: booking.pickupAt,
        title: `حان موعد الاستلام — #${booking.bookingNumber}`,
        message: `موعد استلام حجز العميل ${booking.customerName} الآن.`,
        severity: 'critical',
      });
    }
  }

  if (isBookingEligibleForReturnNotification(booking, refNow, timeZone)) {
    const effectiveReturnIso = getEffectiveReturnDateIso(booking);
    const dropoffMs = new Date(effectiveReturnIso).getTime();
    if (Number.isFinite(dropoffMs)) {
      const preDropoffIso = new Date(dropoffMs - leadMs).toISOString();
      planned.push({
        uniqueKey: buildNotificationUniqueKey(booking.id, 'dropoff_in_5m', preDropoffIso),
        eventType: 'dropoff_in_5m',
        scheduledFor: preDropoffIso,
        title: `تسليم خلال ${leadMinutes} دقائق — #${booking.bookingNumber}`,
        message: `العميل ${booking.customerName} لديه موعد تسليم قريب جداً.`,
        severity: 'warning',
      });
      planned.push({
        uniqueKey: buildNotificationUniqueKey(booking.id, 'dropoff_due', effectiveReturnIso),
        eventType: 'dropoff_due',
        scheduledFor: effectiveReturnIso,
        title: `حان موعد التسليم — #${booking.bookingNumber}`,
        message: `موعد تسليم مركبة العميل ${booking.customerName} الآن.`,
        severity: 'critical',
      });
    }
  }

  if (isBookingEligibleForPendingNotification(booking, refNow, timeZone)) {
    const pickupMs = new Date(booking.pickupAt).getTime();
    if (Number.isFinite(pickupMs)) {
      const formattedSchedule = formatZonedDateTime(booking.pickupAt, timeZone);
      planned.push({
        uniqueKey: buildNotificationUniqueKey(booking.id, 'pending_booking', booking.pickupAt),
        eventType: 'pending_booking',
        scheduledFor: booking.pickupAt,
        title: `حجز معلق — #${booking.bookingNumber}`,
        message: `الحجز المعلق للعميل ${booking.customerName} مجدول بتاريخ ${formattedSchedule} وبانتظار الاعتماد.`,
        severity: 'warning',
      });
    }
  }

  return planned;
}

/**
 * Reconciles notifications when a booking's schedule changes or gets cancelled:
 * - Cancels obsolete pending reminders for the booking.
 * - Prevents duplicate creation using uniqueKey.
 */
export function reconcileBookingNotifications(
  existing: SystemNotification[],
  booking: Booking,
  nowIso: string,
  leadMinutes = 5,
  timeZone = 'Asia/Riyadh',
): SystemNotification[] {
  const nowDate = new Date(nowIso);
  const desired = planBookingReminders(
    booking,
    leadMinutes,
    Number.isNaN(nowDate.getTime()) ? undefined : nowDate,
    timeZone,
  );
  const desiredKeys = new Set(desired.map((d) => d.uniqueKey));
  const existingKeys = new Set(existing.map((n) => n.uniqueKey));

  // Cancel stale scheduled reminders for this booking if schedule changed or booking was cancelled.
  // Never cancel preserved immediate new-pending event notifications (key contains ::pending_immediate::).
  const updated = existing.map((n) => {
    const isImmediatePendingEvent = n.uniqueKey.includes('::pending_immediate::');
    const isScheduledType =
      !isImmediatePendingEvent &&
      (n.eventType === 'pickup_in_5m' ||
        n.eventType === 'pickup_due' ||
        n.eventType === 'dropoff_in_5m' ||
        n.eventType === 'dropoff_due' ||
        n.eventType === 'pending_booking');
    if (
      n.bookingId === booking.id &&
      isScheduledType &&
      !n.cancelledAt &&
      !desiredKeys.has(n.uniqueKey)
    ) {
      return { ...n, cancelledAt: nowIso };
    }
    return n;
  });

  // Add new unique reminders that don't already exist (avoid duplicating an active immediate pending notification for the same schedule)
  for (const item of desired) {
    if (existingKeys.has(item.uniqueKey)) continue;
    if (
      item.eventType === 'pending_booking' &&
      existing.some(
        (n) =>
          n.bookingId === booking.id &&
          !n.cancelledAt &&
          n.uniqueKey.includes('::pending_immediate::') &&
          n.scheduledFor === item.scheduledFor,
      )
    ) {
      continue;
    }
    updated.unshift({
      id: `notif_${Math.random().toString(36).slice(2, 10)}`,
      uniqueKey: item.uniqueKey,
      eventType: item.eventType,
      severity: item.severity,
      title: item.title,
      message: item.message,
      bookingId: booking.id,
      bookingNumber: booking.bookingNumber,
      scheduledFor: item.scheduledFor,
      createdAt: nowIso,
      deliveries: [
        {
          channel: 'in_app',
          status: 'delivered',
          attemptedAt: nowIso,
          detail: 'مجدول داخل مركز الإشعارات',
        },
      ],
    });
  }

  return updated;
}

export interface EmitNotificationInput {
  uniqueKey: string;
  eventType: NotificationEventType;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  message: string;
  bookingId?: string;
  bookingNumber?: string;
  scheduledFor?: string;
  createdAt?: string;
  detail?: string;
}

/**
 * Emits a notification strictly once per uniqueKey.
 * Safe for repeated syncs, retries, and idempotent operational transitions.
 */
export function emitUniqueNotification(
  existing: SystemNotification[],
  input: EmitNotificationInput,
): { list: SystemNotification[]; created: boolean; notification?: SystemNotification } {
  if (existing.some((n) => n.uniqueKey === input.uniqueKey)) {
    return { list: existing, created: false };
  }
  const nowIso = input.createdAt ?? new Date().toISOString();
  const notification: SystemNotification = {
    id: `notif_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`,
    uniqueKey: input.uniqueKey,
    eventType: input.eventType,
    severity: input.severity,
    title: input.title,
    message: input.message,
    bookingId: input.bookingId,
    bookingNumber: input.bookingNumber,
    scheduledFor: input.scheduledFor,
    createdAt: nowIso,
    deliveries: [
      {
        channel: 'in_app',
        status: 'delivered',
        attemptedAt: nowIso,
        detail: input.detail ?? 'تم تسجيل الحدث في مركز الإشعارات',
      },
    ],
  };
  return { list: [notification, ...existing], created: true, notification };
}

/**
 * Emits an immediate notification whenever a genuinely new reservation enters the official pending status
 * OR an existing reservation transitions from another status into pending.
 * Exception to scheduled-date rules: fires REGARDLESS of whether the scheduled date is past, today, or future.
 * Strictly deduplicated by deterministic event key across refreshes, sync jobs, tabs, and server instances.
 */
export function emitImmediatePendingNotification(
  existing: SystemNotification[],
  booking: Booking,
  options: {
    reason: 'new' | 'transition';
    previousStatus?: string;
    nowIso?: string;
    timeZone?: string;
  },
): { list: SystemNotification[]; created: boolean; notification?: SystemNotification } {
  const timeZone = options.timeZone ?? 'Asia/Riyadh';
  const nowIso = options.nowIso ?? new Date().toISOString();
  const rawLabel = (booking.officialStatus ?? booking.rawStatus ?? booking.bookingStatus).trim();
  const schedulePart = booking.pickupAt ? formatZonedDateTime(booking.pickupAt, timeZone) : 'غير محدد';
  const eventToken =
    options.reason === 'new'
      ? `new::${rawLabel}`
      : `transition::${(options.previousStatus ?? 'unknown').trim()}->${rawLabel}::${booking.sourceUpdatedAt || booking.createdAt || 'event'}`;
  const uniqueKey = `${booking.id}::pending_immediate::${eventToken}`;

  return emitUniqueNotification(existing, {
    uniqueKey,
    eventType: 'pending_booking',
    severity: 'warning',
    title:
      options.reason === 'new'
        ? `حجز معلق جديد — #${booking.bookingNumber}`
        : `تحوّل الحجز إلى معلق — #${booking.bookingNumber}`,
    message:
      options.reason === 'new'
        ? `تم تسجيل حجز جديد بحالة معلقة (${rawLabel}) للعميل ${booking.customerName} — الموعد المجدول: ${schedulePart}.`
        : `تغيّرت حالة حجز العميل ${booking.customerName} إلى (${rawLabel}) — الموعد المجدول: ${schedulePart}.`,
    bookingId: booking.id,
    bookingNumber: booking.bookingNumber,
    scheduledFor: booking.pickupAt || undefined,
    createdAt: nowIso,
    detail:
      options.reason === 'new'
        ? 'إشعار فوري عند اكتشاف حجز معلق جديد'
        : 'إشعار فوري عند التحوّل إلى حالة معلقة',
  });
}
