import type { AdvancedFilterQuery, Booking, FilterCondition } from '../types';
import { convertArabicDigits } from './phone';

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
    case 'customerName':
      return booking.customerName;
    case 'customerPhone':
      return booking.customerPhone;
    case 'customerNationalId':
      return booking.customerNationalId ?? '';
    case 'bookingStatus':
      return booking.bookingStatus;
    case 'pickupExecutionStatus':
      return booking.pickupExecutionStatus;
    case 'dropoffExecutionStatus':
      return booking.dropoffExecutionStatus;
    case 'extensionStatus':
      return booking.extensionStatus;
    case 'vehicleBranch':
      return booking.vehicle?.branch ?? '';
    case 'paymentStatus':
      return booking.payment?.paymentStatus ?? '';
    default:
      return '';
  }
}

function evaluateCondition(booking: Booking, cond: FilterCondition): boolean {
  const rawVal = getFieldValue(booking, cond.field).toLowerCase();
  const needle = convertArabicDigits(cond.value).trim().toLowerCase();
  if (!needle) return true;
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

function matchesDateRange(isoDate: string, range: { from?: string; to?: string }): boolean {
  if (!range.from && !range.to) return true;
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return false;
  if (range.from) {
    const fromTs = new Date(range.from).getTime();
    if (!Number.isNaN(fromTs) && ts < fromTs) return false;
  }
  if (range.to) {
    const toTs = new Date(range.to).getTime();
    if (!Number.isNaN(toTs) && ts > toTs) return false;
  }
  return true;
}

export function matchesAdvancedFilter(booking: Booking, filter: AdvancedFilterQuery): boolean {
  if (!matchesDateRange(booking.createdAt, filter.createdRange)) return false;
  if (!matchesDateRange(booking.pickupAt, filter.pickupRange)) return false;
  if (!matchesDateRange(booking.dropoffAt, filter.dropoffRange)) return false;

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
    booking.customerName,
    booking.customerPhone,
    booking.customerNationalId ?? '',
    booking.vehicle?.plateNumber ?? '',
    booking.vehicle?.make ?? '',
    booking.vehicle?.model ?? '',
    booking.vehicle?.branch ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return convertArabicDigits(haystack).includes(q);
}
