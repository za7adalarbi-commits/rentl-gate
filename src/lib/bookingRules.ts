import type {
  Booking,
  BookingSectionKey,
  DashboardMetrics,
  PriorityActionItem,
  SystemSettings,
} from '../types.ts';
import { formatCallNumber } from './phone.ts';
import {
  compareZonedCalendarDay,
  formatArabicDuration,
  formatZonedDateTime,
  getZonedPeriodBounds,
  isInZonedWeek,
  isSameZonedDay,
  isSameZonedMonth,
} from './time.ts';

export const REJECTION_REASON_UNAVAILABLE = 'سبب الرفض غير متوفر في البيانات الرسمية';
export const CANCELLATION_REASON_UNAVAILABLE = 'سبب الإلغاء غير متوفر في البيانات الرسمية';

export const BOOKING_STATUS_LABELS: Record<Booking['bookingStatus'], string> = {
  created: 'تم الإنشاء',
  pending: 'معلق',
  confirmed: 'مؤكد',
  active: 'قيد التنفيذ',
  completed: 'مكتمل',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
};

export const OFFICIAL_RAW_STATUS_LABELS: Record<string, string> = {
  CREATED: 'تم الإنشاء',
  IN_PROGRESS: 'بانتظار التأكيد',
  STARTED: 'نشط / بدأ الإيجار',
  PICKED_UP: 'تم الاستلام',
  'مسحوبة': 'مسحوبة',
  FINISHED: 'مكتمل',
  FINISHED_BY_DRIVER: 'تم التسليم من قبل السائق (مكتمل)',
  CANCELLED: 'ملغي',
  CANCELED: 'ملغي',
  DECLINED: 'مرفوض',
  REJECTED: 'مرفوض',
  CONFIRMED: 'مؤكد',
  PENDING: 'معلق',
  ACTIVE: 'نشط',
  COMPLETED: 'مكتمل',
  EXPIRED: 'منتهي',
};

/**
 * Returns the exact Arabic label for an official Rental Gate status code.
 * Never guesses or hides unknown status codes — returns the raw code verbatim if unmapped.
 */
export function getRawStatusLabelAr(rawStatus?: string, fallback?: Booking['bookingStatus']): string {
  const trimmed = (rawStatus ?? '').trim();
  const code = trimmed.toUpperCase();
  if (trimmed && OFFICIAL_RAW_STATUS_LABELS[trimmed]) return OFFICIAL_RAW_STATUS_LABELS[trimmed];
  if (code && OFFICIAL_RAW_STATUS_LABELS[code]) return OFFICIAL_RAW_STATUS_LABELS[code];
  if (trimmed) return trimmed;
  return fallback ? BOOKING_STATUS_LABELS[fallback] : 'غير محدد';
}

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

export type OperationalClassificationCode =
  | 'AWAITING_PICKUP'
  | 'PICKED_UP'
  | 'COMPLETED'
  | 'CREATED'
  | 'PENDING'
  | 'CONFIRMED'
  | 'ACTIVE'
  | 'CANCELLED'
  | 'REJECTED';

export type ReservationClassification =
  | 'newly_created'
  | 'pending_confirmation'
  | 'confirmed'
  | 'approved'
  | 'awaiting_pickup'
  | 'picked_up'
  | 'rental_active'
  | 'overdue_pickup'
  | 'overdue_return'
  | 'completed'
  | 'cancelled'
  | 'rejected';

export const RESERVATION_CLASSIFICATION_LABELS: Record<ReservationClassification, string> = {
  newly_created: 'تم الإنشاء (جديد)',
  pending_confirmation: 'بانتظار التأكيد',
  confirmed: 'مؤكد',
  approved: 'معتمد',
  awaiting_pickup: 'بانتظار الاستلام',
  picked_up: 'تم الاستلام (مسحوبة)',
  rental_active: 'تم تسليم المركبة / إيجار نشط',
  overdue_pickup: 'تأخر استلام',
  overdue_return: 'تأخر تسليم / إعادة',
  completed: 'مكتمل',
  cancelled: 'ملغي',
  rejected: 'مرفوض',
};

/**
 * Verified official Rental Gate status codes indicating the vehicle has been handed over/completed by the driver.
 * Preserves `rawStatus` unmodified while allowing TOP GUN's operational classification to treat it as COMPLETED.
 */
export const VERIFIED_DRIVER_DELIVERED_RAW_STATUSES = new Set<string>([
  'FINISHED_BY_DRIVER',
]);

/**
 * Verified official Rental Gate status codes indicating the vehicle has been picked up / withdrawn by the customer.
 * In particular, Arabic status "مسحوبة" means the vehicle handover has ALREADY occurred (internal PICKED_UP).
 * Preserves `rawStatus`/`officialStatus` verbatim in storage and UI.
 */
export const VERIFIED_PICKED_UP_RAW_STATUSES = new Set<string>([
  'مسحوبة',
  'مسحوبه',
  'PICKED_UP',
  'WITHDRAWN',
]);

/**
 * Verified official Rental Gate status codes indicating a confirmed reservation awaiting pickup.
 * Preserves `rawStatus`/`officialStatus` verbatim (e.g. "مؤكد") while classifying internally as AWAITING_PICKUP.
 */
export const VERIFIED_CONFIRMED_RAW_STATUSES = new Set<string>([
  'مؤكد',
  'مؤكدة',
  'مؤكده',
  'موكد',
  'موكدة',
  'CONFIRMED',
  'APPROVED',
]);

export const CANCELLED_RAW_STATUSES = new Set<string>([
  'CANCELLED',
  'CANCELED',
  'VOID',
  'EXPIRED',
  'ملغي',
  'ملغى',
  'ملغية',
  'ملغاه',
]);

export const REJECTED_RAW_STATUSES = new Set<string>([
  'DECLINED',
  'REJECTED',
  'DENIED',
  'REFUSED',
  'FAILED',
  'مرفوض',
  'مرفوضة',
  'مرفوضه',
]);

function normalizeStatusToken(rawStatus?: string | null): string {
  return (rawStatus ?? '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // strip Arabic diacritics & tatweel
    .trim()
    .replace(/[\s-]+/g, '_');
}

export function isDriverDeliveredStatus(rawStatus?: string | null): boolean {
  const code = normalizeStatusToken(rawStatus).toUpperCase();
  return code.length > 0 && VERIFIED_DRIVER_DELIVERED_RAW_STATUSES.has(code);
}

export function isPickedUpRawStatus(rawStatus?: string | null): boolean {
  const token = normalizeStatusToken(rawStatus);
  if (!token) return false;
  return (
    VERIFIED_PICKED_UP_RAW_STATUSES.has(token) ||
    VERIFIED_PICKED_UP_RAW_STATUSES.has(token.toUpperCase())
  );
}

export function isConfirmedRawStatus(rawStatus?: string | null): boolean {
  const token = normalizeStatusToken(rawStatus);
  if (!token) return false;
  return (
    VERIFIED_CONFIRMED_RAW_STATUSES.has(token) ||
    VERIFIED_CONFIRMED_RAW_STATUSES.has(token.toUpperCase())
  );
}

export function isCancelledRawStatus(rawStatus?: string | null): boolean {
  const token = normalizeStatusToken(rawStatus);
  if (!token) return false;
  return CANCELLED_RAW_STATUSES.has(token) || CANCELLED_RAW_STATUSES.has(token.toUpperCase());
}

export function isRejectedRawStatus(rawStatus?: string | null): boolean {
  const token = normalizeStatusToken(rawStatus);
  if (!token) return false;
  return REJECTED_RAW_STATUSES.has(token) || REJECTED_RAW_STATUSES.has(token.toUpperCase());
}

export function isCancelledOrRejectedRawStatus(rawStatus?: string | null): boolean {
  return isCancelledRawStatus(rawStatus) || isRejectedRawStatus(rawStatus);
}

export function isCancelledOrRejectedBooking(
  booking: Pick<Booking, 'bookingStatus' | 'rawStatus' | 'officialStatus'>,
): boolean {
  const raw = booking.officialStatus ?? booking.rawStatus;
  return (
    booking.bookingStatus === 'cancelled' ||
    booking.bookingStatus === 'rejected' ||
    isCancelledOrRejectedRawStatus(raw)
  );
}

export function isCreatedBooking(
  booking: Pick<Booking, 'bookingStatus' | 'rawStatus'>,
): boolean {
  return (
    booking.bookingStatus === 'created' ||
    (booking.rawStatus ?? '').trim().toUpperCase() === 'CREATED'
  );
}

export function isEffectivelyCompleted(
  booking: Pick<Booking, 'bookingStatus' | 'rawStatus'>,
): boolean {
  return booking.bookingStatus === 'completed' || isDriverDeliveredStatus(booking.rawStatus);
}

export function isTerminalExcludedFromOverdue(
  booking: Pick<Booking, 'bookingStatus' | 'rawStatus' | 'officialStatus'>,
): boolean {
  return isCancelledOrRejectedBooking(booking) || isEffectivelyCompleted(booking);
}

export function isExcludedFromOverdue(
  booking: Pick<Booking, 'bookingStatus' | 'rawStatus' | 'officialStatus'>,
): boolean {
  return isTerminalExcludedFromOverdue(booking) || isCreatedBooking(booking);
}

export function isVerifiedPickupOrActiveRental(
  booking: Pick<
    Booking,
    'bookingStatus' | 'rawStatus' | 'officialStatus' | 'pickupExecutionStatus' | 'actualPickupAt' | 'operationalClassification'
  >,
): boolean {
  if (isTerminalExcludedFromOverdue(booking)) return false;
  if (isPickedUpRawStatus(booking.officialStatus ?? booking.rawStatus)) return true;
  if (booking.operationalClassification === 'PICKED_UP') return true;
  if (Boolean(booking.actualPickupAt)) return true;
  return booking.pickupExecutionStatus === 'completed' || booking.bookingStatus === 'active';
}

/**
 * Resolves the internal operational classification code separately from the unmodified official Rental Gate status.
 */
export function resolveOperationalClassification(
  booking: Pick<
    Booking,
    'bookingStatus' | 'rawStatus' | 'officialStatus' | 'pickupExecutionStatus' | 'actualPickupAt'
  >,
): OperationalClassificationCode {
  const raw = booking.officialStatus ?? booking.rawStatus;
  if (booking.bookingStatus === 'cancelled' || isCancelledRawStatus(raw)) return 'CANCELLED';
  if (booking.bookingStatus === 'rejected' || isRejectedRawStatus(raw)) return 'REJECTED';
  if (isEffectivelyCompleted(booking)) return 'COMPLETED';
  if (isCreatedBooking(booking)) return 'CREATED';
  if (isPickedUpRawStatus(raw)) return 'PICKED_UP';
  if (booking.bookingStatus === 'active' || booking.pickupExecutionStatus === 'completed' || Boolean(booking.actualPickupAt)) {
    return 'ACTIVE';
  }
  if (booking.bookingStatus === 'confirmed' || isConfirmedRawStatus(raw)) return 'AWAITING_PICKUP';
  return 'PENDING';
}

/**
 * Returns the latest verified expected return timestamp for a booking.
 * Takes confirmed/active extensions into account (never pending, rejected, or failed requests).
 */
export function getEffectiveReturnDateIso(booking: Pick<Booking, 'dropoffAt' | 'extensions'>): string {
  let latestIso = booking.dropoffAt || '';
  let latestMs = latestIso ? new Date(latestIso).getTime() : NaN;

  const list = booking.extensions;
  if (Array.isArray(list) && list.length > 0) {
    for (const ext of list) {
      if (ext.status !== 'confirmed' && ext.status !== 'local_recorded') continue;
      if (ext.targetField === 'pickupAt') continue;
      const candidateIso = ext.confirmedOfficialDate || ext.newDropoffAt;
      if (!candidateIso) continue;
      const candidateMs = new Date(candidateIso).getTime();
      if (!Number.isFinite(candidateMs)) continue;
      if (!Number.isFinite(latestMs) || candidateMs > latestMs) {
        latestMs = candidateMs;
        latestIso = candidateIso;
      }
    }
  }
  return latestIso;
}

/**
 * True only when a reservation is genuinely awaiting vehicle pickup (never "مسحوبة", picked up, active, completed, cancelled, rejected, or CREATED).
 */
export function isBookingAwaitingPickup(booking: Booking): boolean {
  if (isExcludedFromOverdue(booking)) return false;
  if (isVerifiedPickupOrActiveRental(booking)) return false;
  if (booking.pickupExecutionStatus === 'completed') return false;
  const raw = booking.officialStatus ?? booking.rawStatus;
  return booking.bookingStatus === 'confirmed' || isConfirmedRawStatus(raw);
}

/**
 * True only when a reservation has been picked up / handed over and has not yet been returned/completed.
 */
export function isBookingEligibleForReturn(booking: Booking): boolean {
  if (isExcludedFromOverdue(booking)) return false;
  if (booking.dropoffExecutionStatus === 'completed' || Boolean(booking.actualDropoffAt)) return false;
  return isVerifiedPickupOrActiveRental(booking);
}

/**
 * Shared notification & radar calendar-date eligibility gate:
 * Strictly compares full calendar dates (`YYYY-MM-DD`) in the configured operating timezone.
 * Returns true ONLY when `reservationDate >= currentOperatingDate` (today or future).
 * Returns false for any previous calendar day (across month/year/timezone boundaries) or invalid/missing date.
 */
export function isNotificationDateEligible(
  reservationDate: Date | string | undefined | null,
  now: Date,
  timeZone = 'Asia/Riyadh',
): boolean {
  const cmp = compareZonedCalendarDay(reservationDate, now, timeZone);
  return cmp === 0 || cmp === 1;
}

/**
 * Smart pickup notification & radar eligibility (TODAY ONLY):
 * - Excludes cancelled, rejected, completed, CREATED, "مسحوبة", already picked up, and non-confirmed bookings.
 * - Requires the pickup full calendar date (`YYYY-MM-DD`) in `timeZone` to EQUAL the current system operating date.
 */
export function isBookingEligibleForPickupNotification(
  booking: Booking,
  now: Date,
  timeZone = 'Asia/Riyadh',
): boolean {
  if (!isBookingAwaitingPickup(booking)) return false;
  if (!booking.pickupAt) return false;
  return compareZonedCalendarDay(booking.pickupAt, now, timeZone) === 0;
}

/**
 * Smart return notification & radar eligibility (TODAY ONLY):
 * - Excludes cancelled, rejected, completed, CREATED, already returned, and bookings not yet picked up.
 * - Uses the latest verified extension date when determining the expected return date.
 * - Requires the expected return full calendar date (`YYYY-MM-DD`) in `timeZone` to EQUAL the current system operating date.
 */
export function isBookingEligibleForReturnNotification(
  booking: Booking,
  now: Date,
  timeZone = 'Asia/Riyadh',
): boolean {
  if (!isBookingEligibleForReturn(booking)) return false;
  const effectiveReturnIso = getEffectiveReturnDateIso(booking);
  if (!effectiveReturnIso) return false;
  return compareZonedCalendarDay(effectiveReturnIso, now, timeZone) === 0;
}

/**
 * Smart pending reservation notification & radar eligibility (TODAY AND FUTURE):
 * - Excludes cancelled, rejected, completed, CREATED, and already picked up / active bookings.
 * - Requires `bookingStatus === 'pending'`.
 * - Requires the scheduled pickup full calendar date (`YYYY-MM-DD`) in `timeZone` to be TODAY or a FUTURE date (`>= currentOperatingDate`).
 */
export function isBookingEligibleForPendingNotification(
  booking: Booking,
  now: Date,
  timeZone = 'Asia/Riyadh',
): boolean {
  if (isExcludedFromOverdue(booking)) return false;
  if (isVerifiedPickupOrActiveRental(booking)) return false;
  if (booking.bookingStatus !== 'pending') return false;
  return isNotificationDateEligible(booking.pickupAt, now, timeZone);
}

/**
 * True when an operationally overdue reservation's applicable deadline fell on ANY previous calendar day
 * (strictly comparing full YYYY-MM-DD in the configured operating timezone).
 * Used to suppress current-day radar & notification alerts even when no extension exists.
 */
export function isPreviousDayOverdue(
  booking: Booking,
  now: Date,
  timeZone = 'Asia/Riyadh',
): boolean {
  if (isExcludedFromOverdue(booking)) return false;
  if (isPickupOverdue(booking, now)) {
    return compareZonedCalendarDay(booking.pickupAt, now, timeZone) === -1;
  }
  if (isDropoffOverdue(booking, now)) {
    return compareZonedCalendarDay(getEffectiveReturnDateIso(booking), now, timeZone) === -1;
  }
  return false;
}

export interface BookingExtensionEligibility {
  eligible: boolean;
  overdueType: 'pickup' | 'dropoff' | 'none';
  targetField: 'pickupAt' | 'dropoffAt';
  currentTargetDate: string;
  hasPendingExtension: boolean;
  reason?: string;
}

export function getBookingExtensionEligibility(
  booking: Booking,
  now: Date,
): BookingExtensionEligibility {
  const hasPendingExtension = (booking.extensions ?? []).some((e) => e.status === 'pending');
  if (isEffectivelyCompleted(booking)) {
    return {
      eligible: false,
      overdueType: 'none',
      targetField: 'dropoffAt',
      currentTargetDate: booking.dropoffAt,
      hasPendingExtension,
      reason: 'الحجز مكتمل ولا يمكن تمديد موعده.',
    };
  }
  if (booking.bookingStatus === 'cancelled' || booking.bookingStatus === 'rejected') {
    return {
      eligible: false,
      overdueType: 'none',
      targetField: 'dropoffAt',
      currentTargetDate: booking.dropoffAt,
      hasPendingExtension,
      reason: 'لا يمكن تمديد حجز ملغي أو مرفوض.',
    };
  }
  if (isCreatedBooking(booking)) {
    return {
      eligible: false,
      overdueType: 'none',
      targetField: 'pickupAt',
      currentTargetDate: booking.pickupAt,
      hasPendingExtension,
      reason: 'حجوزات CREATED غير مصنفة كمتأخرة.',
    };
  }
  if (isPickupOverdue(booking, now)) {
    return {
      eligible: true,
      overdueType: 'pickup',
      targetField: 'pickupAt',
      currentTargetDate: booking.pickupAt,
      hasPendingExtension,
    };
  }
  if (isDropoffOverdue(booking, now)) {
    return {
      eligible: true,
      overdueType: 'dropoff',
      targetField: 'dropoffAt',
      currentTargetDate: booking.dropoffAt,
      hasPendingExtension,
    };
  }
  return {
    eligible: false,
    overdueType: 'none',
    targetField: 'dropoffAt',
    currentTargetDate: booking.dropoffAt,
    hasPendingExtension,
    reason: 'التمديد متاح للحجوزات المتأخرة فقط.',
  };
}

/**
 * Overdue Pickup:
 * Only genuinely confirmed/approved reservations awaiting pickup (never CREATED, never unconfirmed pending,
 * never already picked up/active, never terminal) whose scheduled pickup timestamp has passed.
 */
export function isPickupOverdue(booking: Booking, now: Date): boolean {
  if (!isBookingAwaitingPickup(booking)) return false;
  const pickupMs = new Date(booking.pickupAt).getTime();
  return Number.isFinite(pickupMs) && pickupMs < now.getTime();
}

/**
 * Overdue Dropoff / Return:
 * Only reservations where vehicle pickup/delivery has actually occurred (verified completed pickup or active rental),
 * return has NOT completed, booking is not CREATED/terminal, and the return deadline has passed.
 */
export function isDropoffOverdue(booking: Booking, now: Date): boolean {
  if (!isBookingEligibleForReturn(booking)) return false;
  const effectiveReturnIso = getEffectiveReturnDateIso(booking);
  if (!effectiveReturnIso) return false;
  const dropoffMs = new Date(effectiveReturnIso).getTime();
  return Number.isFinite(dropoffMs) && dropoffMs < now.getTime();
}

export function isBookingOverdue(booking: Booking, now: Date): boolean {
  return isPickupOverdue(booking, now) || isDropoffOverdue(booking, now);
}

/**
 * Formats a timestamp as `YYYY-MM` strictly in the specified IANA timezone.
 * Used to compare complete year+month without ever relying on month number alone.
 */
const zonedYmFmtCache = new Map<string, Intl.DateTimeFormat>();

export function getZonedYearMonthKey(dateInput: Date | string, timeZone = 'Asia/Riyadh'): string {
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(date.getTime())) return '';
  try {
    let fmt = zonedYmFmtCache.get(timeZone);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
      });
      zonedYmFmtCache.set(timeZone, fmt);
    }
    const parts = fmt.formatToParts(date);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    if (year && month) return `${year}-${month}`;
  } catch {
    // fallback below
  }
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export interface OverdueDeadlineInfo {
  type: 'pickup' | 'dropoff';
  deadlineIso: string;
  deadlineMs: number;
  overdueMs: number;
  daysOverdue: number;
  yearMonth: string;
}

/**
 * Returns exact overdue deadline details according to the booking's verified operational stage.
 * Returns null if the booking is not operationally overdue (completed, FINISHED_BY_DRIVER, cancelled, rejected, CREATED, or on time).
 */
export function getOverdueDeadlineInfo(
  booking: Booking,
  now: Date,
  timeZone = 'Asia/Riyadh',
): OverdueDeadlineInfo | null {
  if (isPickupOverdue(booking, now)) {
    const deadlineMs = new Date(booking.pickupAt).getTime();
    const overdueMs = Math.max(0, now.getTime() - deadlineMs);
    return {
      type: 'pickup',
      deadlineIso: booking.pickupAt,
      deadlineMs,
      overdueMs,
      daysOverdue: Math.max(1, Math.floor(overdueMs / 86_400_000)),
      yearMonth: getZonedYearMonthKey(booking.pickupAt, timeZone),
    };
  }
  if (isDropoffOverdue(booking, now)) {
    const effectiveReturnIso = getEffectiveReturnDateIso(booking);
    const deadlineMs = new Date(effectiveReturnIso).getTime();
    const overdueMs = Math.max(0, now.getTime() - deadlineMs);
    return {
      type: 'dropoff',
      deadlineIso: effectiveReturnIso,
      deadlineMs,
      overdueMs,
      daysOverdue: Math.max(1, Math.floor(overdueMs / 86_400_000)),
      yearMonth: getZonedYearMonthKey(effectiveReturnIso, timeZone),
    };
  }
  return null;
}

/**
 * True when an eligible overdue booking's applicable deadline falls in the current calendar month (YYYY-MM).
 */
export function isCurrentMonthOverdue(
  booking: Booking,
  now: Date,
  timeZone = 'Asia/Riyadh',
): boolean {
  const info = getOverdueDeadlineInfo(booking, now, timeZone);
  if (!info || !info.yearMonth) return false;
  return info.yearMonth === getZonedYearMonthKey(now, timeZone);
}

/**
 * True when an eligible overdue booking's applicable deadline occurred in ANY previous month or year.
 * Compares complete YYYY-MM strictly in the configured timezone.
 */
export function isHistoricalOverdue(
  booking: Booking,
  now: Date,
  timeZone = 'Asia/Riyadh',
): boolean {
  const info = getOverdueDeadlineInfo(booking, now, timeZone);
  if (!info || !info.yearMonth) return false;
  const currentYm = getZonedYearMonthKey(now, timeZone);
  return info.yearMonth < currentYm;
}

export interface HistoricalOverdueMonthGroup {
  yearMonth: string;
  year: number;
  month: number;
  label: string;
  count: number;
  pickupCount: number;
  dropoffCount: number;
}

export interface HistoricalOverdueSummary {
  total: number;
  pickupCount: number;
  dropoffCount: number;
  oldest: {
    booking: Booking;
    info: OverdueDeadlineInfo;
  } | null;
  byYearMonth: HistoricalOverdueMonthGroup[];
}

const AR_MONTH_NAMES = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

export function computeHistoricalOverdueSummary(
  bookings: Booking[],
  now: Date,
  timeZone = 'Asia/Riyadh',
): HistoricalOverdueSummary {
  const currentYm = getZonedYearMonthKey(now, timeZone);
  let total = 0;
  let pickupCount = 0;
  let dropoffCount = 0;
  let oldest: HistoricalOverdueSummary['oldest'] = null;
  const groups = new Map<string, HistoricalOverdueMonthGroup>();

  for (const b of bookings) {
    const info = getOverdueDeadlineInfo(b, now, timeZone);
    if (!info || !info.yearMonth || info.yearMonth >= currentYm) continue;
    total++;
    if (info.type === 'pickup') pickupCount++;
    else dropoffCount++;

    if (!oldest || info.deadlineMs < oldest.info.deadlineMs) {
      oldest = { booking: b, info };
    }

    const existing = groups.get(info.yearMonth);
    if (existing) {
      existing.count++;
      if (info.type === 'pickup') existing.pickupCount++;
      else existing.dropoffCount++;
    } else {
      const [yStr, mStr] = info.yearMonth.split('-');
      const year = Number(yStr);
      const month = Number(mStr);
      groups.set(info.yearMonth, {
        yearMonth: info.yearMonth,
        year,
        month,
        label: `${AR_MONTH_NAMES[Math.max(0, Math.min(11, month - 1))]} ${year}`,
        count: 1,
        pickupCount: info.type === 'pickup' ? 1 : 0,
        dropoffCount: info.type === 'dropoff' ? 1 : 0,
      });
    }
  }

  return {
    total,
    pickupCount,
    dropoffCount,
    oldest,
    byYearMonth: Array.from(groups.values()).sort((a, b) => a.yearMonth.localeCompare(b.yearMonth)),
  };
}

/**
 * Application-layer classification mapping official Rental Gate statuses and verified operational conditions
 * to 11 independent display categories without inventing official API statuses.
 */
export function classifyReservationCategory(
  booking: Booking,
  now: Date,
): ReservationClassification {
  const raw = booking.officialStatus ?? booking.rawStatus;
  if (booking.bookingStatus === 'cancelled' || isCancelledRawStatus(raw)) return 'cancelled';
  if (booking.bookingStatus === 'rejected' || isRejectedRawStatus(raw)) return 'rejected';
  if (isEffectivelyCompleted(booking)) return 'completed';
  if (isCreatedBooking(booking)) return 'newly_created';
  if (isPickupOverdue(booking, now)) return 'overdue_pickup';
  if (isDropoffOverdue(booking, now)) return 'overdue_return';
  if (isPickedUpRawStatus(raw)) return 'picked_up';
  if (isVerifiedPickupOrActiveRental(booking)) return 'rental_active';
  if (isBookingAwaitingPickup(booking)) {
    const rawCode = (raw ?? '').trim().toUpperCase();
    if (rawCode === 'APPROVED') return 'approved';
    return 'awaiting_pickup';
  }
  if (booking.bookingStatus === 'pending') return 'pending_confirmation';
  return 'confirmed';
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
  const isCancelled = booking.bookingStatus === 'cancelled' || isCancelledRawStatus(booking.officialStatus ?? booking.rawStatus);
  const isRejected = booking.bookingStatus === 'rejected' || isRejectedRawStatus(booking.officialStatus ?? booking.rawStatus);
  const isExcludedTerminal = isCancelled || isRejected;

  switch (section) {
    case 'rejected':
      return isRejected;
    case 'cancelled':
      return isCancelled;
    case 'all':
      return !isExcludedTerminal;
    case 'created':
      return !isExcludedTerminal && isCreatedBooking(booking);
    case 'pending':
      return !isExcludedTerminal && booking.bookingStatus === 'pending' && !isBookingAwaitingPickup(booking);
    case 'awaiting_pickup':
      return !isExcludedTerminal && isBookingAwaitingPickup(booking);
    case 'overdue':
      return !isExcludedTerminal && isBookingOverdue(booking, now);
    case 'overdue_current':
      return !isExcludedTerminal && isCurrentMonthOverdue(booking, now, timeZone);
    case 'overdue_historical':
      return !isExcludedTerminal && isHistoricalOverdue(booking, now, timeZone);
    case 'overdue_pickup':
      return !isExcludedTerminal && isPickupOverdue(booking, now);
    case 'overdue_dropoff':
      return !isExcludedTerminal && isDropoffOverdue(booking, now);
    case 'auto_extended':
      return !isExcludedTerminal && isBookingAutoExtended(booking);
    case 'today': {
      if (isExcludedTerminal) return false;
      const effReturn = getEffectiveReturnDateIso(booking);
      return (
        isSameZonedDay(booking.pickupAt, now, timeZone) ||
        isSameZonedDay(effReturn, now, timeZone) ||
        isSameZonedDay(booking.createdAt, now, timeZone)
      );
    }
    case 'week': {
      if (isExcludedTerminal) return false;
      const effReturn = getEffectiveReturnDateIso(booking);
      return (
        isInZonedWeek(booking.pickupAt, now, timeZone, weekStartDay) ||
        isInZonedWeek(effReturn, now, timeZone, weekStartDay)
      );
    }
    case 'month': {
      if (isExcludedTerminal) return false;
      const effReturn = getEffectiveReturnDateIso(booking);
      return (
        isSameZonedMonth(booking.pickupAt, now, timeZone) ||
        isSameZonedMonth(effReturn, now, timeZone)
      );
    }
    default:
      return !isExcludedTerminal;
  }
}

/**
 * Computes counts for all 14 BookingSectionKey sections in a single O(N) pass.
 * Excludes historical cancelled/rejected records from all active operational section counts
 * while keeping their DB records untouched.
 */
export function computeAllSectionCounts(
  bookings: Booking[],
  now: Date,
  timeZone = 'Asia/Riyadh',
  weekStartDay: 0 | 1 | 6 = 0,
): Record<BookingSectionKey, number> {
  const counts: Record<BookingSectionKey, number> = {
    all: 0,
    created: 0,
    pending: 0,
    awaiting_pickup: 0,
    overdue: 0,
    overdue_current: 0,
    overdue_historical: 0,
    overdue_pickup: 0,
    overdue_dropoff: 0,
    auto_extended: 0,
    rejected: 0,
    cancelled: 0,
    today: 0,
    week: 0,
    month: 0,
  };

  const { dayStartMs, dayEndMs, weekStartMs, weekEndMs, monthStartMs, monthEndMs } =
    getZonedPeriodBounds(now, timeZone, weekStartDay);

  for (let i = 0; i < bookings.length; i++) {
    const b = bookings[i];
    const raw = b.officialStatus ?? b.rawStatus;
    const isRejected = b.bookingStatus === 'rejected' || isRejectedRawStatus(raw);
    const isCancelled = b.bookingStatus === 'cancelled' || isCancelledRawStatus(raw);
    if (isRejected) {
      counts.rejected++;
      continue;
    }
    if (isCancelled) {
      counts.cancelled++;
      continue;
    }

    counts.all++;
    if (isCreatedBooking(b)) counts.created++;
    if (isBookingAwaitingPickup(b)) counts.awaiting_pickup++;
    if (b.bookingStatus === 'pending' && !isBookingAwaitingPickup(b)) counts.pending++;
    if (isBookingAutoExtended(b)) counts.auto_extended++;

    const effReturn = getEffectiveReturnDateIso(b);
    const pMs = b.pickupAt ? Date.parse(b.pickupAt) : NaN;
    const dMs = effReturn ? Date.parse(effReturn) : NaN;
    const cMs = b.createdAt ? Date.parse(b.createdAt) : NaN;

    const pOver = isPickupOverdue(b, now);
    const dOver = isDropoffOverdue(b, now);
    if (pOver) counts.overdue_pickup++;
    if (dOver) counts.overdue_dropoff++;
    if (pOver || dOver) {
      counts.overdue++;
      const deadlineMs = pOver ? pMs : dMs;
      if (!Number.isNaN(deadlineMs)) {
        if (deadlineMs < monthStartMs) {
          counts.overdue_historical++;
        } else if (deadlineMs < monthEndMs) {
          counts.overdue_current++;
        }
      }
    }

    if (
      (pMs >= dayStartMs && pMs < dayEndMs) ||
      (dMs >= dayStartMs && dMs < dayEndMs) ||
      (cMs >= dayStartMs && cMs < dayEndMs)
    ) {
      counts.today++;
    }
    if (
      (pMs >= weekStartMs && pMs < weekEndMs) ||
      (dMs >= weekStartMs && dMs < weekEndMs)
    ) {
      counts.week++;
    }
    if (
      (pMs >= monthStartMs && pMs < monthEndMs) ||
      (dMs >= monthStartMs && dMs < monthEndMs)
    ) {
      counts.month++;
    }
  }

  return counts;
}

export function computeDashboardMetrics(
  bookings: Booking[],
  unreadNotifications: number,
  now: Date,
  timeZone = 'Asia/Riyadh',
  weekStartDay: 0 | 1 | 6 = 0,
): DashboardMetrics {
  let active = 0;
  let awaitingPickup = 0;
  let upcoming = 0;
  let completed = 0;
  let created = 0;
  let pending = 0;
  let overdue = 0;
  let overdueCurrent = 0;
  let overdueHistorical = 0;
  let overdueHistoricalPickup = 0;
  let overdueHistoricalDropoff = 0;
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
  const currentYm = getZonedYearMonthKey(now, timeZone);

  let totalOperational = 0;
  for (const b of bookings) {
    const raw = b.officialStatus ?? b.rawStatus;
    if (b.bookingStatus === 'rejected' || isRejectedRawStatus(raw)) {
      rejected++;
      continue;
    }
    if (b.bookingStatus === 'cancelled' || isCancelledRawStatus(raw)) {
      cancelled++;
      continue;
    }
    totalOperational++;

    const effectivelyCompleted = isEffectivelyCompleted(b);
    const awaiting = isBookingAwaitingPickup(b);
    if (isVerifiedPickupOrActiveRental(b) && !effectivelyCompleted) active++;
    if (awaiting) awaitingPickup++;
    if (effectivelyCompleted) completed++;
    if (isCreatedBooking(b) && !effectivelyCompleted) created++;
    if (b.bookingStatus === 'pending' && !awaiting && !isCreatedBooking(b) && !effectivelyCompleted) pending++;
    if (isBookingAutoExtended(b)) autoExtended++;

    if (
      awaiting &&
      new Date(b.pickupAt).getTime() > nowMs
    ) {
      upcoming++;
    }

    const effReturnIso = getEffectiveReturnDateIso(b);
    const pOver = isPickupOverdue(b, now);
    const dOver = isDropoffOverdue(b, now);
    if (pOver) overduePickup++;
    if (dOver) overdueDropoff++;
    if (pOver || dOver) {
      overdue++;
      const deadlineIso = pOver ? b.pickupAt : effReturnIso;
      const deadlineYm = getZonedYearMonthKey(deadlineIso, timeZone);
      if (deadlineYm && deadlineYm < currentYm) {
        overdueHistorical++;
        if (pOver) overdueHistoricalPickup++;
        else overdueHistoricalDropoff++;
      } else {
        overdueCurrent++;
      }
    }

    const hasPendingExt = (b.extensions ?? []).some((ext) => ext.status === 'pending');
    if (
      pOver ||
      dOver ||
      (b.bookingStatus === 'pending' && !isCreatedBooking(b)) ||
      Boolean(b.dataIntegrityIssue) ||
      hasPendingExt
    ) {
      attention++;
    }

    if (
      isBookingAwaitingPickup(b) &&
      compareZonedCalendarDay(b.pickupAt, now, timeZone) === 0
    ) {
      todayPickups++;
    }
    if (
      isBookingEligibleForReturn(b) &&
      compareZonedCalendarDay(effReturnIso, now, timeZone) === 0
    ) {
      todayDropoffs++;
    }

    if (matchesBookingSection(b, 'today', now, timeZone, weekStartDay)) todayBookings++;
    if (matchesBookingSection(b, 'week', now, timeZone, weekStartDay)) weekBookings++;
    if (matchesBookingSection(b, 'month', now, timeZone, weekStartDay)) monthBookings++;
  }

  return {
    total: totalOperational,
    active,
    awaitingPickup,
    upcoming,
    completed,
    created,
    pending,
    overdue,
    overdueCurrent,
    overdueHistorical,
    overdueHistoricalPickup,
    overdueHistoricalDropoff,
    overduePickup,
    overdueDropoff,
    attention,
    todayPickups,
    todayDropoffs,
    autoExtended,
    rejected: 0,
    cancelled: 0,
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
  timeZone = 'Asia/Riyadh',
): PriorityActionItem[] {
  const items: PriorityActionItem[] = [];
  const nowMs = now.getTime();
  const upcomingWindowMs = upcomingWindowMinutes * 60 * 1000;

  for (const b of bookings) {
    if (isCancelledOrRejectedBooking(b)) continue;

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

    const effectiveReturnIso = getEffectiveReturnDateIso(b);
    const pickupMs = new Date(b.pickupAt).getTime();
    const dropoffMs = new Date(effectiveReturnIso).getTime();
    const pickupDelta = pickupMs - nowMs;
    const dropoffDelta = dropoffMs - nowMs;

    if (isCreatedBooking(b)) {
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
      continue;
    }

    if (isPickupOverdue(b, now)) {
      if (isPreviousDayOverdue(b, now, timeZone)) continue;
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
      if (isPreviousDayOverdue(b, now, timeZone)) continue;
      items.push({
        id: `overdue-dropoff-${b.id}`,
        tier: 2,
        tierLabel: 'تسليم متأخر',
        requiredAction: 'متابعة إعادة المركبة أو تسجيل التمديد',
        booking: b,
        deltaMs: dropoffMs - nowMs,
        isOverdue: true,
        targetTimestamp: effectiveReturnIso,
      });
      continue;
    }

    // Tier 3: Upcoming pickup or dropoff within window (strictly same operating day & operationally eligible)
    if (
      isBookingEligibleForPickupNotification(b, now, timeZone) &&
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
      isBookingEligibleForReturnNotification(b, now, timeZone) &&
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
        targetTimestamp: effectiveReturnIso,
      });
      continue;
    }

    if (isBookingEligibleForPendingNotification(b, now, timeZone)) {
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
    actualPickupAt: booking.actualPickupAt,
    actualDropoffAt: booking.actualDropoffAt,
    originalDropoffAt: booking.originalDropoffAt,
    extensionCount: booking.extensionCount,
    extensionDays: booking.extensionDays,
    pickupLocation: booking.pickupLocation,
    returnLocation: booking.returnLocation,
    vehicle: booking.vehicle,
    payment: booking.payment,
    notes: booking.notes,
    cancellation: booking.cancellation,
    rejection: booking.rejection,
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
