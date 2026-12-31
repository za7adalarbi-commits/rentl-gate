import type { AdvancedFilterQuery, Booking, FilterCondition } from '../types.ts';
import { convertArabicDigits } from './phone.ts';
import { toZonedDateKey } from './plainArabic.ts';

export function createEmptyFilterQuery(): AdvancedFilterQuery {
  return {
    combinator: 'AND',
    conditions: [],
    createdRange: {},
    pickupRange: {},
    dropoffRange: {},
  };
}

function getFieldValue(booking: Booking, field: FilterCondition['field']): string {
  switch (field) {
    case 'bookingNumber':
      return booking.bookingNumber;
    case 'officialStatus':
      return booking.rawStatus ?? booking.officialStatus ?? '';
    case 'customerName':
      return booking.customerName;
    case 'customerPhone':
      return booking.customerPhone;
    case 'customerNationalId':
      return booking.customerNationalId ?? '';
    case 'companyName':
      return booking.vehicle?.companyName ?? '';
    case 'bookingStatus':
      return booking.rawStatus ?? booking.bookingStatus;
    case 'pickupExecutionStatus':
      return booking.pickupExecutionStatus;
    case 'dropoffExecutionStatus':
      return booking.dropoffExecutionStatus;
    case 'extensionStatus':
      return booking.extensionStatus;
    case 'vehicleBranch':
      return booking.vehicle?.branch ?? '';
    case 'paymentStatus':
      return booking.payment?.paymentStatusRaw ?? booking.payment?.paymentStatus ?? '';
    case 'paymentMethod':
      return booking.payment?.paymentMethod ?? '';
    case 'cancellationReason':
      return booking.cancellation?.reason ?? booking.cancellation?.notes ?? '';
    case 'rejectionReason':
      return booking.rejection?.reason ?? booking.rejection?.notes ?? '';
    default:
      return '';
  }
}

function evaluateCondition(booking: Booking, cond: FilterCondition): boolean {
  const needle = convertArabicDigits(cond.value).trim().toLowerCase();
  if (!needle) return true;

  if (cond.field === 'bookingStatus') {
    const candidates = [
      booking.bookingStatus.toLowerCase(),
      (booking.rawStatus ?? '').toLowerCase(),
      (booking.operationalClassification ?? '').toLowerCase(),
    ].filter(Boolean);
    switch (cond.operator) {
      case 'contains':
        return candidates.some((c) => c.includes(needle));
      case 'equals':
        return candidates.some((c) => c === needle);
      case 'not_equals':
        return candidates.every((c) => c !== needle);
      default:
        return true;
    }
  }

  const rawVal = getFieldValue(booking, cond.field).toLowerCase();
  const normalizedRaw = convertArabicDigits(rawVal);

  switch (cond.operator) {
    case 'contains':
      return normalizedRaw.includes(needle);
    case 'equals':
      return normalizedRaw === needle;
    case 'not_equals':
      return normalizedRaw !== needle;
    default:
      return true;
  }
}

function matchesDateRange(
  isoDate: string,
  range: { from?: string; to?: string },
  timezone = 'Asia/Riyadh',
): boolean {
  if (!range.from && !range.to) return true;
  const parsed = new Date(isoDate);
  const ts = parsed.getTime();
  if (Number.isNaN(ts)) return false;
  const dayKey = toZonedDateKey(parsed, timezone);
  if (range.from) {
    const f = range.from.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(f)) {
      if (dayKey < f) return false;
    } else {
      const fromTs = new Date(f).getTime();
      if (!Number.isNaN(fromTs) && ts < fromTs) return false;
    }
  }
  if (range.to) {
    const t = range.to.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
      if (dayKey > t) return false;
    } else {
      const toTs = new Date(t).getTime();
      if (!Number.isNaN(toTs) && ts > toTs) return false;
    }
  }
  return true;
}

export function matchesAdvancedFilter(
  booking: Booking,
  filter: AdvancedFilterQuery,
  timezone = 'Asia/Riyadh',
): boolean {
  if (!matchesDateRange(booking.createdAt, filter.createdRange, timezone)) return false;
  if (!matchesDateRange(booking.pickupAt, filter.pickupRange, timezone)) return false;
  if (!matchesDateRange(booking.dropoffAt, filter.dropoffRange, timezone)) return false;

  const activeConditions = filter.conditions.filter((c) => c.value.trim().length > 0);
  if (activeConditions.length === 0) return true;

  if (filter.combinator === 'AND') {
    return activeConditions.every((cond) => evaluateCondition(booking, cond));
  }
  return activeConditions.some((cond) => evaluateCondition(booking, cond));
}

export function matchesQuickSearch(booking: Booking, query: string): boolean {
  const q = convertArabicDigits(query).trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    booking.bookingNumber,
    booking.sourceId,
    booking.rawStatus ?? '',
    booking.officialStatus ?? '',
    booking.operationalClassification ?? '',
    booking.customerName,
    booking.customerPhone,
    booking.customerEmail ?? '',
    booking.customerNationalId ?? '',
    booking.vehicle?.plateNumber ?? '',
    booking.vehicle?.make ?? '',
    booking.vehicle?.model ?? '',
    booking.vehicle?.companyName ?? '',
    booking.vehicle?.branch ?? '',
    booking.pickupLocation ?? '',
    booking.returnLocation ?? '',
    booking.payment?.paymentMethod ?? '',
    booking.cancellation?.reason ?? '',
    booking.rejection?.reason ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return convertArabicDigits(haystack).includes(q);
}
