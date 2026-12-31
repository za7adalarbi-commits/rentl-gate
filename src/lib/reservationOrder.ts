import type { Booking } from '../types.ts';

export type BookingSortField =
  | 'official'
  | 'createdAt'
  | 'pickupAt'
  | 'dropoffAt'
  | 'bookingNumber'
  | 'customerName'
  | 'sourceUpdatedAt'
  | 'totalAmount';

export const OFFICIAL_DEFAULT_SORT: { sortBy: BookingSortField; sortDir: 'asc' | 'desc' } = {
  sortBy: 'official',
  sortDir: 'desc',
};

function parseTimestampMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ts = new Date(iso).getTime();
  return Number.isNaN(ts) ? null : ts;
}

function compareNumericOrLexIdDesc(aId: string | undefined, bId: string | undefined): number {
  const a = (aId ?? '').trim();
  const b = (bId ?? '').trim();
  if (a === b) return 0;
  const aNum = /^\d+$/.test(a) ? Number(a) : NaN;
  const bNum = /^\d+$/.test(b) ? Number(b) : NaN;
  if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) {
    return bNum - aNum;
  }
  return b.localeCompare(a);
}

/**
 * Authoritative Rental Gate default reservation order:
 * 1. Primary: `createdAt` (upstream `reservationDate`) DESC — newest reservations appear first.
 * 2. Secondary (identical timestamps): if both records carry `sourceOrderIndex` from the same
 *    upstream pass, preserve the exact API page sequence (`sourceOrderIndex` ASC).
 * 3. Deterministic tie-breaker: numeric `sourceId` DESC (or lexical DESC), then `bookingNumber` DESC.
 *
 * Guarantees identical ordering across API responses, PostgreSQL reads, IndexedDB cache,
 * pagination, filters, and refreshes without ever overlapping or reshuffling records.
 */
export function compareOfficialReservationOrder(a: Booking, b: Booking): number {
  const aCreated = parseTimestampMs(a.createdAt);
  const bCreated = parseTimestampMs(b.createdAt);

  if (aCreated !== null && bCreated !== null && aCreated !== bCreated) {
    return bCreated - aCreated;
  }
  if (aCreated !== null && bCreated === null) return -1;
  if (aCreated === null && bCreated !== null) return 1;

  if (
    a.sourcePass &&
    b.sourcePass &&
    a.sourcePass === b.sourcePass &&
    typeof a.sourceOrderIndex === 'number' &&
    typeof b.sourceOrderIndex === 'number' &&
    a.sourceOrderIndex !== b.sourceOrderIndex
  ) {
    return a.sourceOrderIndex - b.sourceOrderIndex;
  }

  const srcDiff = compareNumericOrLexIdDesc(a.sourceId, b.sourceId);
  if (srcDiff !== 0) return srcDiff;

  return compareNumericOrLexIdDesc(a.bookingNumber, b.bookingNumber);
}

/**
 * Deterministic comparator supporting Rental Gate official order and explicit user sort choices.
 * Always falls back to `compareOfficialReservationOrder` on ties so pagination is stable.
 */
export function compareBookings(
  a: Booking,
  b: Booking,
  sortBy: BookingSortField = 'official',
  sortDir: 'asc' | 'desc' = 'desc',
): number {
  const dir = sortDir === 'asc' ? 1 : -1;

  if (sortBy === 'official') {
    return sortDir === 'asc'
      ? -compareOfficialReservationOrder(a, b)
      : compareOfficialReservationOrder(a, b);
  }

  let primary = 0;
  if (sortBy === 'totalAmount') {
    const nA = a.payment?.totalAmount;
    const nB = b.payment?.totalAmount;
    const hasA = typeof nA === 'number' && Number.isFinite(nA);
    const hasB = typeof nB === 'number' && Number.isFinite(nB);
    if (hasA && hasB) {
      primary = (nA - nB) * dir;
    } else if (hasA !== hasB) {
      primary = hasA ? -1 : 1;
    }
  } else if (sortBy === 'bookingNumber') {
    const aStr = String(a.bookingNumber ?? '').trim();
    const bStr = String(b.bookingNumber ?? '').trim();
    const aNum = /^\d+$/.test(aStr) ? Number(aStr) : NaN;
    const bNum = /^\d+$/.test(bStr) ? Number(bStr) : NaN;
    primary =
      Number.isFinite(aNum) && Number.isFinite(bNum)
        ? (aNum - bNum) * dir
        : aStr.localeCompare(bStr) * dir;
  } else if (sortBy === 'customerName') {
    primary = String(a.customerName ?? '').localeCompare(String(b.customerName ?? '')) * dir;
  } else if (sortBy === 'createdAt') {
    const tA = parseTimestampMs(a.createdAt) ?? 0;
    const tB = parseTimestampMs(b.createdAt) ?? 0;
    primary = (tA - tB) * dir;
  } else if (sortBy === 'dropoffAt') {
    const tA = parseTimestampMs(a.dropoffAt) ?? 0;
    const tB = parseTimestampMs(b.dropoffAt) ?? 0;
    primary = (tA - tB) * dir;
  } else if (sortBy === 'sourceUpdatedAt') {
    const tA = parseTimestampMs(a.sourceUpdatedAt) ?? 0;
    const tB = parseTimestampMs(b.sourceUpdatedAt) ?? 0;
    primary = (tA - tB) * dir;
  } else {
    const tA = parseTimestampMs(a.pickupAt) ?? 0;
    const tB = parseTimestampMs(b.pickupAt) ?? 0;
    primary = (tA - tB) * dir;
  }

  if (primary !== 0) return primary;
  return compareOfficialReservationOrder(a, b);
}

export function sortBookings(
  bookings: Booking[],
  sortBy: BookingSortField = 'official',
  sortDir: 'asc' | 'desc' = 'desc',
): Booking[] {
  return [...bookings].sort((a, b) => compareBookings(a, b, sortBy, sortDir));
}

/**
 * Strips heavy rawSourcePayload JSON before bulk transport / IndexedDB caching
 * while preserving every normalized field (rawStatus, bookingNumber, vehicle, payment, notes, etc.).
 * Full rawSourcePayload remains stored in PostgreSQL and served on demand via GET /api/bookings/:id.
 */
export function stripRawPayloadForCache(booking: Booking): Booking {
  if (!('rawSourcePayload' in booking) || booking.rawSourcePayload === undefined) {
    return booking;
  }
  const { rawSourcePayload: _ignored, ...lite } = booking;
  return lite;
}

/**
 * Computes a deterministic lightweight version hash over the full booking dataset
 * so clients can check for changes via GET /api/bookings/delta with near-zero bandwidth.
 */
export function computeBookingsRevision(bookings: Booking[]): string {
  let maxUpdated = '';
  let maxCreated = '';
  let hash = 2166136261;

  const sortedIds = bookings
    .map((b) => {
      const updated = typeof b.sourceUpdatedAt === 'string' ? b.sourceUpdatedAt : '';
      const created = typeof b.createdAt === 'string' ? b.createdAt : '';
      if (updated > maxUpdated) maxUpdated = updated;
      if (created > maxCreated) maxCreated = created;
      return `${b.id ?? ''}:${b.dataFingerprint ?? ''}`;
    })
    .sort();

  for (let i = 0; i < sortedIds.length; i++) {
    const token = sortedIds[i];
    for (let j = 0; j < token.length; j++) {
      hash ^= token.charCodeAt(j);
      hash = Math.imul(hash, 16777619);
    }
  }

  return `v_${bookings.length}_${(hash >>> 0).toString(16).padStart(8, '0')}_${maxUpdated.slice(0, 19)}`;
}

export interface OrderingIntegrityReport {
  isValid: boolean;
  outOfOrderPairs: number;
  duplicateKeys: number;
  missingCreatedAt: number;
}

export function verifyOrderingIntegrity(bookings: Booking[]): OrderingIntegrityReport {
  let outOfOrderPairs = 0;
  let duplicateKeys = 0;
  let missingCreatedAt = 0;
  const seen = new Set<string>();

  for (let i = 0; i < bookings.length; i++) {
    const curr = bookings[i];
    const key = (curr.bookingNumber || curr.sourceId || curr.id).trim().toLowerCase();
    if (seen.has(key)) duplicateKeys++;
    else seen.add(key);

    if (parseTimestampMs(curr.createdAt) === null) missingCreatedAt++;

    if (i > 0 && compareOfficialReservationOrder(bookings[i - 1], curr) > 0) {
      outOfOrderPairs++;
    }
  }

  return {
    isValid: outOfOrderPairs === 0 && duplicateKeys === 0 && missingCreatedAt === 0,
    outOfOrderPairs,
    duplicateKeys,
    missingCreatedAt,
  };
}
