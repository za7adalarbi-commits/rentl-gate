import type { Booking, NotificationEventType, SystemNotification } from '../types';
import { isTerminalExcludedFromOverdue } from './bookingRules';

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
 * Plans all scheduled notifications for a booking (5 min before pickup, at pickup, 5 min before dropoff, at dropoff).
 * Cancelled and rejected bookings produce zero future reminders.
 */
export function planBookingReminders(
  booking: Booking,
  leadMinutes = 5,
): Array<{
  uniqueKey: string;
  eventType: NotificationEventType;
  scheduledFor: string;
  title: string;
  message: string;
  severity: 'critical' | 'warning' | 'info';
}> {
  if (isTerminalExcludedFromOverdue(booking)) {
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

  if (booking.pickupExecutionStatus !== 'completed') {
    const pickupMs = new Date(booking.pickupAt).getTime();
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

  if (booking.dropoffExecutionStatus !== 'completed') {
    const dropoffMs = new Date(booking.dropoffAt).getTime();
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
      uniqueKey: buildNotificationUniqueKey(booking.id, 'dropoff_due', booking.dropoffAt),
      eventType: 'dropoff_due',
      scheduledFor: booking.dropoffAt,
      title: `حان موعد التسليم — #${booking.bookingNumber}`,
      message: `موعد تسليم مركبة العميل ${booking.customerName} الآن.`,
      severity: 'critical',
    });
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
): SystemNotification[] {
  const desired = planBookingReminders(booking, leadMinutes);
  const desiredKeys = new Set(desired.map((d) => d.uniqueKey));
  const existingKeys = new Set(existing.map((n) => n.uniqueKey));

  // Cancel stale scheduled reminders for this booking if schedule changed or booking was cancelled
  const updated = existing.map((n) => {
    const isScheduledType =
      n.eventType === 'pickup_in_5m' ||
      n.eventType === 'pickup_due' ||
      n.eventType === 'dropoff_in_5m' ||
      n.eventType === 'dropoff_due';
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

  // Add new unique reminders that don't already exist
  for (const item of desired) {
    if (!existingKeys.has(item.uniqueKey)) {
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
  }

  return updated;
}
