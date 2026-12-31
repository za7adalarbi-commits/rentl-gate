import type {
  Booking,
  CancellationInfo,
  PaymentInfo,
  PaymentTransaction,
  ReasonHistoryItem,
  RejectionInfo,
  VehicleInfo,
} from '../types.ts';
import {
  computeBookingFingerprint,
  isCancelledRawStatus,
  isConfirmedRawStatus,
  isPickedUpRawStatus,
  isRejectedRawStatus,
  resolveOperationalClassification,
} from './bookingRules.ts';
import { convertArabicDigits, normalizePhoneForDedup } from './phone.ts';
import { toZonedDateKey } from './plainArabic.ts';

export const CREATED_RESERVATIONS_SOURCE_URL =
  'https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED';

export const CREATED_RAW_STATUS = 'CREATED';
export const CREATED_RESERVATIONS_DEFAULT_PAGE_SIZE = 10;

/**
 * Builds the exact Rental Gate filter API URL.
 * - Handles base URLs with `/api`, `/api/v1`, `/reservations`, or full `/reservations/filter?...`.
 * - When `statuses` is provided (e.g. `['CREATED']`), filters strictly by it.
 * - When `statuses` is omitted/empty, strips any existing `statuses`/`status` param to pull ALL bookings.
 */
export function buildReservationsFilterApiUrl(
  baseUrl: string,
  page = 0,
  size = 50,
  statuses?: string[],
): string {
  const safePage = Math.max(0, Math.floor(page));
  const safeSize = Math.max(1, Math.min(100, Math.floor(size)));
  const cleanStatuses = (statuses ?? []).map((s) => s.trim()).filter(Boolean);
  const trimmed = baseUrl.trim().replace(/\/+$/, '');

  const applyParams = (parsed: URL) => {
    parsed.searchParams.set('page', String(safePage));
    parsed.searchParams.set('size', String(safeSize));
    if (cleanStatuses.length > 0) {
      parsed.searchParams.set('statuses', cleanStatuses.join(','));
      parsed.searchParams.delete('status');
    } else {
      parsed.searchParams.delete('statuses');
      parsed.searchParams.delete('status');
    }
  };

  if (!trimmed) {
    const fallback = new URL('https://api.rentalgate.net/api/reservations/filter');
    applyParams(fallback);
    return fallback.toString();
  }

  try {
    const parsed = new URL(trimmed);
    const hasFilterPath = parsed.pathname.toLowerCase().includes('/reservations/filter');
    if (hasFilterPath) {
      applyParams(parsed);
      return parsed.toString();
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const basePath = cleanPath.replace(/\/reservations$/i, '');
    const hasApiSegment = /\/api(\/v\d+)?$/i.test(basePath);
    const normalizedPath = hasApiSegment
      ? `${basePath}/reservations/filter`
      : basePath
        ? `${basePath}/api/reservations/filter`
        : '/api/reservations/filter';
    parsed.pathname = normalizedPath;
    parsed.search = '';
    applyParams(parsed);
    return parsed.toString();
  } catch {
    const fallback = new URL('https://api.rentalgate.net/api/reservations/filter');
    applyParams(fallback);
    return fallback.toString();
  }
}

/**
 * Builds the exact Rental Gate filter API URL for CREATED reservations.
 * Always targets `/reservations/filter?page=<p>&size=<s>&statuses=CREATED`.
 */
export function buildCreatedReservationsApiUrl(
  baseUrl: string,
  page = 0,
  size = CREATED_RESERVATIONS_DEFAULT_PAGE_SIZE,
): string {
  return buildReservationsFilterApiUrl(baseUrl, page, size, [CREATED_RAW_STATUS]);
}

export interface ExtractedReservationPage {
  records: unknown[];
  totalPages?: number;
  totalElements?: number;
  currentPage?: number;
  last?: boolean;
}

/**
 * Extracts reservation records and optional pagination metadata from common Rental Gate / Spring Boot JSON responses.
 */
export function extractReservationRecordsPayload(payload: unknown): ExtractedReservationPage | null {
  if (Array.isArray(payload)) {
    return { records: payload, totalPages: 1, totalElements: payload.length, currentPage: 0, last: true };
  }
  if (!payload || typeof payload !== 'object') return null;
  const rec = payload as Record<string, unknown>;

  const readPagination = (obj: Record<string, unknown>): Omit<ExtractedReservationPage, 'records'> => {
    const totalPages = asFiniteNumber(obj.totalPages ?? obj.total_pages ?? obj.pageCount ?? obj.page_count);
    const totalElements = asFiniteNumber(
      obj.totalElements ?? obj.total_elements ?? obj.totalRecords ?? obj.total_records ?? obj.totalCount ?? obj.total_count ?? obj.total ?? obj.count,
    );
    const currentPage = asFiniteNumber(obj.number ?? obj.page ?? obj.currentPage ?? obj.current_page);
    const last =
      typeof obj.last === 'boolean'
        ? obj.last
        : typeof obj.hasNext === 'boolean'
          ? !obj.hasNext
          : typeof obj.has_next === 'boolean'
            ? !obj.has_next
            : undefined;
    return { totalPages, totalElements, currentPage, last };
  };

  const listKeys = ['content', 'data', 'reservations', 'items', 'results', 'bookings'];
  for (const key of listKeys) {
    if (Array.isArray(rec[key])) {
      return {
        records: rec[key] as unknown[],
        ...readPagination(rec),
      };
    }
  }

  for (const containerKey of ['data', 'result', 'payload', 'reservations', 'items', 'results', 'bookings']) {
    const container = rec[containerKey];
    if (container && typeof container === 'object' && !Array.isArray(container)) {
      const nested = container as Record<string, unknown>;
      for (const nKey of listKeys) {
        if (Array.isArray(nested[nKey])) {
          return {
            records: nested[nKey] as unknown[],
            ...readPagination(nested),
          };
        }
      }
    }
  }

  return null;
}

/**
 * Extracts the unmodified raw status string from an upstream RentalGate reservation payload.
 */
export function extractRawReservationStatus(record: Record<string, unknown>): string {
  const candidates = [
    record.status,
    record.rawStatus,
    record.raw_status,
    record.reservation_status,
    record.reservationStatus,
    record.booking_status,
    record.bookingStatus,
    record.state,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

/**
 * Strictly checks whether a booking's ORIGINAL status is CREATED.
 * Never mixes CREATED with CONFIRMED, ACTIVE, PENDING, COMPLETED, REJECTED, or CANCELLED.
 */
export function isStrictlyCreatedReservation(
  booking: Pick<Booking, 'bookingStatus' | 'rawStatus'>,
): boolean {
  const effectiveRaw = (booking.rawStatus ?? booking.bookingStatus ?? '').trim().toUpperCase();
  return effectiveRaw === CREATED_RAW_STATUS;
}

/**
 * Deduplicates reservations strictly by Booking ID (bookingNumber / sourceId).
 * Keeps the record with the newest sourceUpdatedAt without dropping distinct bookings.
 */
export function deduplicateReservationsByBookingId(bookings: Booking[]): Booking[] {
  const byKey = new Map<string, Booking>();

  for (const b of bookings) {
    const numKey = (b.bookingNumber || '').trim().toLowerCase();
    const srcKey = (b.sourceId || '').trim().toLowerCase();
    const key = numKey || srcKey || b.id;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, b);
      continue;
    }
    const existingTs = new Date(existing.sourceUpdatedAt || existing.createdAt).getTime() || 0;
    const nextTs = new Date(b.sourceUpdatedAt || b.createdAt).getTime() || 0;
    if (nextTs > existingTs) {
      byKey.set(key, b);
    }
  }

  return Array.from(byKey.values());
}

function asIsoOrNull(val: unknown): string | null {
  if (typeof val !== 'string' && typeof val !== 'number') return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    // Rental Gate emits naive local timestamps in Asia/Riyadh (+03:00), e.g. "2026-12-31T21:50:00".
    // Append +03:00 only when no timezone offset or trailing Z is present.
    const normalized =
      /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)
        ? `${trimmed.replace(' ', 'T')}+03:00`
        : trimmed;
    const d = new Date(normalized);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
  }
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

const ARABIC_RE = /[\u0600-\u06FF]/;

function pickPreferredArabicText(a: string | undefined, b: string | undefined): string | undefined {
  const ca = a?.trim();
  const cb = b?.trim();
  if (ca && ARABIC_RE.test(ca)) return ca;
  if (cb && ARABIC_RE.test(cb)) return cb;
  return ca || cb || undefined;
}

function parseCarDisplayName(rawName: string | undefined): {
  make?: string;
  model?: string;
  year?: number;
} {
  if (!rawName) return {};
  const parts = rawName
    .split(/\s*-\s*/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (parts.length === 0) return {};
  let year: number | undefined;
  const last = parts[parts.length - 1];
  if (/^(19|20)\d{2}$/.test(last)) {
    year = Number(last);
    parts.pop();
  }
  const make = parts[0];
  const model = parts.slice(1).join(' ').trim() || undefined;
  return { make, model, year };
}

function asFiniteNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function readNestedString(obj: unknown, keys: string[]): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const rec = obj as Record<string, unknown>;
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function readReasonObject(val: unknown): Record<string, unknown> | undefined {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return undefined;
}

function readStringReferences(rawRefs: unknown): string[] | undefined {
  if (!rawRefs) return undefined;
  if (Array.isArray(rawRefs)) {
    const list = rawRefs
      .map((v) => (v !== undefined && v !== null ? String(v).trim() : ''))
      .filter(Boolean);
    return list.length > 0 ? list : undefined;
  }
  if (typeof rawRefs === 'object') {
    const list = Object.entries(rawRefs as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
      .map(([k, v]) => `${k}: ${String(v).trim()}`);
    return list.length > 0 ? list : undefined;
  }
  if (typeof rawRefs === 'string' && rawRefs.trim()) {
    return [rawRefs.trim()];
  }
  return undefined;
}

function extractActorString(obj: unknown, keys: string[]): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const rec = obj as Record<string, unknown>;
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const name = readNestedString(val, ['fullName', 'full_name', 'name', 'displayName', 'email', 'username']);
      if (name) return name;
    }
  }
  return undefined;
}

function extractReasonHistory(rawHistory: unknown): ReasonHistoryItem[] | undefined {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return undefined;
  const items: ReasonHistoryItem[] = [];
  for (const entry of rawHistory) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const status = readNestedString(obj, ['status', 'rawStatus', 'state', 'action']);
    const reason = pickPreferredArabicText(
      readNestedString(obj, ['reasonAr', 'reason_ar', 'labelAr']),
      readNestedString(obj, ['reason', 'reasonEn', 'label', 'message', 'description']),
    );
    const note = readNestedString(obj, ['note', 'notes', 'comment', 'comments']);
    const at = asIsoOrNull(obj.at ?? obj.date ?? obj.timestamp ?? obj.createdAt ?? obj.created_at) ?? undefined;
    const actor = extractActorString(obj, ['actor', 'by', 'user', 'createdBy']);
    if (status || reason || note || at || actor) {
      items.push({
        ...(status ? { status } : {}),
        ...(reason ? { reason } : {}),
        ...(note ? { note } : {}),
        ...(at ? { at } : {}),
        ...(actor ? { actor } : {}),
      });
    }
  }
  return items.length > 0 ? items : undefined;
}

function extractPaymentTransactions(rec: Record<string, unknown>, paymentObj: Record<string, unknown>): PaymentTransaction[] | undefined {
  const candidates = [
    paymentObj.transactions,
    paymentObj.payments,
    paymentObj.paymentTransactions,
    paymentObj.payment_transactions,
    paymentObj.paymentHistory,
    paymentObj.payment_history,
    rec.transactions,
    rec.payments,
    rec.paymentTransactions,
    rec.payment_transactions,
  ];
  const rawList = candidates.find((c) => Array.isArray(c) && c.length > 0);
  if (!rawList || !Array.isArray(rawList)) return undefined;

  const list: PaymentTransaction[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const tx = entry as Record<string, unknown>;
    const id = tx.id !== undefined && tx.id !== null ? String(tx.id).trim() || undefined : undefined;
    const reference = readNestedString(tx, ['reference', 'ref', 'transactionId', 'transaction_id', 'transactionRef', 'transaction_ref', 'receiptNumber', 'invoiceNumber']);
    const amount = asFiniteNumber(tx.amount ?? tx.value ?? tx.paidAmount ?? tx.paid_amount ?? tx.total);
    const currency = readNestedString(tx, ['currency', 'currencyCode', 'currency_code']);
    const status = readNestedString(tx, ['status', 'paymentStatus', 'payment_status', 'state']);
    const method = readNestedString(tx, ['method', 'paymentMethod', 'payment_method', 'type', 'channel', 'gateway']);
    const paidAt = asIsoOrNull(tx.paidAt ?? tx.paid_at ?? tx.createdAt ?? tx.created_at ?? tx.date ?? tx.timestamp) ?? undefined;
    const type = readNestedString(tx, ['type', 'kind', 'transactionType', 'transaction_type']);
    const note = readNestedString(tx, ['note', 'notes', 'description', 'comment']);
    if (id || reference || amount !== undefined || status || method || paidAt || type || note) {
      list.push({
        ...(id ? { id } : {}),
        ...(reference ? { reference } : {}),
        ...(amount !== undefined ? { amount } : {}),
        ...(currency ? { currency } : {}),
        ...(status ? { status } : {}),
        ...(method ? { method } : {}),
        ...(paidAt ? { paidAt } : {}),
        ...(type ? { type } : {}),
        ...(note ? { note } : {}),
      });
    }
  }
  return list.length > 0 ? list : undefined;
}

function readRawTimestampString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return undefined;
}

function extractCancellationInfo(rec: Record<string, unknown>, bookingStatus: Booking['bookingStatus']): CancellationInfo | undefined {
  const nested =
    readReasonObject(rec.cancellation) ??
    readReasonObject(rec.cancelInfo) ??
    readReasonObject(rec.cancellationInfo) ??
    readReasonObject(rec.cancellationDetails) ??
    readReasonObject(rec.cancellation_details);
  const reasonObj =
    readReasonObject(rec.cancellationReason) ??
    readReasonObject(rec.cancelReason) ??
    readReasonObject(rec.cancellation_reason);

  const cancelledAt =
    asIsoOrNull(
      rec.cancelledAt ??
        rec.canceledAt ??
        rec.cancelled_at ??
        rec.canceled_at ??
        rec.cancellationDate ??
        rec.cancellation_date ??
        rec.cancelDate ??
        nested?.cancelledAt ??
        nested?.canceledAt ??
        nested?.cancelled_at ??
        nested?.date ??
        nested?.at,
    ) ?? undefined;

  const reason = pickPreferredArabicText(
    readNestedString(rec, [
      'cancellationReasonAr',
      'cancellation_reason_ar',
      'cancelReasonAr',
      'cancel_reason_ar',
    ]) ?? readNestedString(nested, ['reasonAr', 'reason_ar', 'labelAr', 'messageAr']) ?? readNestedString(reasonObj, ['nameAr', 'labelAr', 'descriptionAr', 'ar', 'titleAr']),
    readNestedString(rec, [
      'cancellationReason',
      'cancellation_reason',
      'cancelReason',
      'cancel_reason',
      'cancellationReasonEn',
      'cancelReasonEn',
    ]) ?? readNestedString(nested, ['reason', 'reasonEn', 'label', 'message']) ?? readNestedString(reasonObj, ['name', 'nameEn', 'label', 'en', 'title', 'text']),
  );

  const description = pickPreferredArabicText(
    readNestedString(rec, ['cancellationDescriptionAr', 'cancelDescriptionAr']) ??
      readNestedString(nested, ['descriptionAr', 'description_ar']) ??
      readNestedString(reasonObj, ['descriptionAr', 'description_ar']),
    readNestedString(rec, ['cancellationDescription', 'cancellation_description', 'cancelDescription', 'cancel_description']) ??
      readNestedString(nested, ['description']) ??
      readNestedString(reasonObj, ['description']),
  );

  const reasonCode =
    readNestedString(rec, ['cancellationReasonCode', 'cancellation_reason_code', 'cancelReasonCode', 'cancelCode', 'cancel_code']) ??
    readNestedString(nested, ['reasonCode', 'reason_code', 'code']) ??
    readNestedString(reasonObj, ['code', 'key', 'id']);

  const notes =
    readNestedString(rec, ['cancellationNotes', 'cancellation_notes', 'cancelNotes', 'cancel_notes', 'cancellationComment', 'cancelComment']) ??
    readNestedString(nested, ['notes', 'note', 'comment', 'comments', 'details']);

  const rawStatus =
    readNestedString(rec, ['cancellationStatus', 'cancellation_status', 'cancelStatus']) ??
    readNestedString(nested, ['status', 'rawStatus', 'state']);

  const source =
    readNestedString(rec, ['cancellationSource', 'cancellation_source', 'cancelSource', 'cancelledFrom', 'canceledFrom']) ??
    readNestedString(nested, ['source', 'origin', 'channel']);

  const actor =
    extractActorString(rec, ['cancelledBy', 'canceledBy', 'cancelled_by', 'canceled_by', 'cancellationActor', 'cancelledByUser']) ??
    extractActorString(nested, ['actor', 'by', 'user', 'cancelledBy', 'canceledBy']);

  const refundAmount = asFiniteNumber(
    rec.refundAmount ?? rec.refund_amount ?? rec.cancelledRefundAmount ?? nested?.refundAmount ?? nested?.refund_amount,
  );
  const refundStatus =
    readNestedString(rec, ['refundStatus', 'refund_status']) ??
    readNestedString(nested, ['refundStatus', 'refund_status']);

  const references = readStringReferences(
    nested?.references ?? rec.cancellationReferences ?? rec.cancellation_references,
  );

  const history = extractReasonHistory(
    nested?.history ?? rec.cancellationHistory ?? rec.cancellation_history,
  );

  const hasAny = Boolean(
    cancelledAt ||
      reason ||
      description ||
      reasonCode ||
      notes ||
      rawStatus ||
      source ||
      actor ||
      refundAmount !== undefined ||
      refundStatus ||
      (references && references.length > 0) ||
      (history && history.length > 0),
  );

  if (!hasAny && bookingStatus !== 'cancelled') return undefined;
  if (!hasAny) return {};

  return {
    ...(cancelledAt ? { cancelledAt } : {}),
    ...(reason ? { reason } : {}),
    ...(description && description !== reason ? { description } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    ...(notes ? { notes } : {}),
    ...(rawStatus ? { rawStatus } : {}),
    ...(source ? { source } : {}),
    ...(actor ? { actor } : {}),
    ...(refundAmount !== undefined ? { refundAmount } : {}),
    ...(refundStatus ? { refundStatus } : {}),
    ...(references && references.length > 0 ? { references } : {}),
    ...(history && history.length > 0 ? { history } : {}),
  };
}

function extractRejectionInfo(rec: Record<string, unknown>, bookingStatus: Booking['bookingStatus']): RejectionInfo | undefined {
  const nested =
    readReasonObject(rec.rejection) ??
    readReasonObject(rec.decline) ??
    readReasonObject(rec.rejectionInfo) ??
    readReasonObject(rec.declineInfo) ??
    readReasonObject(rec.rejectionDetails) ??
    readReasonObject(rec.rejection_details);
  const reasonObj =
    readReasonObject(rec.rejectionReason) ??
    readReasonObject(rec.declineReason) ??
    readReasonObject(rec.rejectReason) ??
    readReasonObject(rec.rejection_reason) ??
    readReasonObject(rec.decline_reason);

  const rejectedAt =
    asIsoOrNull(
      rec.rejectedAt ??
        rec.declinedAt ??
        rec.rejected_at ??
        rec.declined_at ??
        rec.rejectionDate ??
        rec.rejection_date ??
        rec.declineDate ??
        nested?.rejectedAt ??
        nested?.declinedAt ??
        nested?.rejected_at ??
        nested?.date ??
        nested?.at,
    ) ?? undefined;

  const reason = pickPreferredArabicText(
    readNestedString(rec, [
      'rejectionReasonAr',
      'rejection_reason_ar',
      'declineReasonAr',
      'decline_reason_ar',
      'rejectReasonAr',
    ]) ?? readNestedString(nested, ['reasonAr', 'reason_ar', 'labelAr', 'messageAr']) ?? readNestedString(reasonObj, ['nameAr', 'labelAr', 'descriptionAr', 'ar', 'titleAr']),
    readNestedString(rec, [
      'rejectionReason',
      'rejection_reason',
      'declineReason',
      'decline_reason',
      'rejectReason',
      'reject_reason',
      'rejectionReasonEn',
      'declineReasonEn',
    ]) ?? readNestedString(nested, ['reason', 'reasonEn', 'label', 'message']) ?? readNestedString(reasonObj, ['name', 'nameEn', 'label', 'en', 'title', 'text']),
  );

  const description = pickPreferredArabicText(
    readNestedString(rec, ['rejectionDescriptionAr', 'declineDescriptionAr']) ??
      readNestedString(nested, ['descriptionAr', 'description_ar']) ??
      readNestedString(reasonObj, ['descriptionAr', 'description_ar']),
    readNestedString(rec, ['rejectionDescription', 'rejection_description', 'declineDescription', 'decline_description']) ??
      readNestedString(nested, ['description']) ??
      readNestedString(reasonObj, ['description']),
  );

  const reasonCode =
    readNestedString(rec, [
      'rejectionReasonCode',
      'rejection_reason_code',
      'declineReasonCode',
      'declineCode',
      'decline_code',
      'rejectCode',
      'reject_code',
    ]) ??
    readNestedString(nested, ['reasonCode', 'reason_code', 'code']) ??
    readNestedString(reasonObj, ['code', 'key', 'id']);

  const category =
    readNestedString(rec, ['rejectionCategory', 'rejection_category', 'declineCategory', 'decline_category']) ??
    readNestedString(nested, ['category', 'type']);

  const notes =
    readNestedString(rec, [
      'rejectionNotes',
      'rejection_notes',
      'declineNotes',
      'decline_notes',
      'rejectionComment',
      'declineComment',
      'rejectComment',
    ]) ?? readNestedString(nested, ['notes', 'note', 'comment', 'comments', 'details']);

  const rawStatus =
    readNestedString(rec, ['rejectionStatus', 'rejection_status', 'declineStatus']) ??
    readNestedString(nested, ['status', 'rawStatus', 'state']);

  const source =
    readNestedString(rec, ['rejectionSource', 'rejection_source', 'declineSource', 'rejectedFrom', 'declinedFrom']) ??
    readNestedString(nested, ['source', 'origin', 'channel']);

  const actor =
    extractActorString(rec, ['rejectedBy', 'declinedBy', 'rejected_by', 'declined_by', 'rejectionActor', 'rejectedByUser']) ??
    extractActorString(nested, ['actor', 'by', 'user', 'rejectedBy', 'declinedBy']);

  const references = readStringReferences(
    nested?.references ?? rec.rejectionReferences ?? rec.rejection_references ?? rec.declineReferences,
  );

  const history = extractReasonHistory(
    nested?.history ?? rec.rejectionHistory ?? rec.rejection_history ?? rec.declineHistory,
  );

  const hasAny = Boolean(
    rejectedAt ||
      reason ||
      description ||
      reasonCode ||
      category ||
      notes ||
      rawStatus ||
      source ||
      actor ||
      (references && references.length > 0) ||
      (history && history.length > 0),
  );

  if (!hasAny && bookingStatus !== 'rejected') return undefined;
  if (!hasAny) return {};

  return {
    ...(rejectedAt ? { rejectedAt } : {}),
    ...(reason ? { reason } : {}),
    ...(description && description !== reason ? { description } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    ...(category ? { category } : {}),
    ...(notes ? { notes } : {}),
    ...(rawStatus ? { rawStatus } : {}),
    ...(source ? { source } : {}),
    ...(actor ? { actor } : {}),
    ...(references && references.length > 0 ? { references } : {}),
    ...(history && history.length > 0 ? { history } : {}),
  };
}

/**
 * Maps any Rental Gate upstream status string into TOP GUN's normalized BookingStatus
 * while callers preserve the unmodified rawStatus separately.
 */
export function mapRawStatusToBookingStatus(rawStatus: string): Booking['bookingStatus'] {
  if (isPickedUpRawStatus(rawStatus)) return 'active';
  if (isRejectedRawStatus(rawStatus)) return 'rejected';
  if (isCancelledRawStatus(rawStatus)) return 'cancelled';
  if (isConfirmedRawStatus(rawStatus)) return 'confirmed';
  const norm = rawStatus.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!norm) return 'pending';
  if (norm === 'CREATED' || norm === 'NEW' || norm === 'DRAFT') return 'created';
  if (
    norm === 'PENDING' ||
    norm === 'IN_PROGRESS' ||
    norm === 'PENDING_APPROVAL' ||
    norm === 'PENDING_CONFIRMATION' ||
    norm === 'PENDING_PAYMENT' ||
    norm === 'AWAITING_PAYMENT' ||
    norm === 'AWAITING_CONFIRMATION' ||
    norm === 'UNDER_REVIEW' ||
    norm === 'WAITING'
  ) {
    return 'pending';
  }
  if (
    norm === 'CONFIRMED' ||
    norm === 'APPROVED' ||
    norm === 'ACCEPTED' ||
    norm === 'RESERVED' ||
    norm === 'BOOKED' ||
    norm === 'SCHEDULED' ||
    norm === 'PAID'
  ) {
    return 'confirmed';
  }
  if (
    norm === 'ACTIVE' ||
    norm === 'ONGOING' ||
    norm === 'PICKED_UP' ||
    norm === 'CHECKED_OUT' ||
    norm === 'RENTED' ||
    norm === 'EXTENDED' ||
    norm === 'AUTO_EXTENDED' ||
    norm === 'OPEN' ||
    norm === 'STARTED'
  ) {
    return 'active';
  }
  if (
    norm === 'COMPLETED' ||
    norm === 'FINISHED' ||
    norm === 'FINISHED_BY_DRIVER' ||
    norm === 'CLOSED' ||
    norm === 'RETURNED' ||
    norm === 'DROPPED_OFF' ||
    norm === 'CHECKED_IN' ||
    norm === 'DONE'
  ) {
    return 'completed';
  }
  return 'pending';
}

function buildNormalizedBookingFromRaw(
  raw: unknown,
  strictCreatedOnly: boolean,
): Booking | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;

  const rawStatus = extractRawReservationStatus(rec);
  if (strictCreatedOnly && rawStatus.toUpperCase() !== CREATED_RAW_STATUS) {
    return null;
  }

  const rawId =
    rec.booking_number ??
    rec.bookingNumber ??
    rec.booking_code ??
    rec.bookingCode ??
    rec.reservation_number ??
    rec.reservationNumber ??
    rec.reservation_code ??
    rec.reservationCode ??
    rec.reference_number ??
    rec.referenceNumber ??
    rec.order_number ??
    rec.orderNumber ??
    rec.contract_number ??
    rec.contractNumber ??
    rec.reference ??
    rec.code ??
    rec.reservationId ??
    rec.reservation_id ??
    rec.id;
  if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
    return null;
  }

  const bookingNumber = String(rawId).trim();
  const sourceId = String(
    rec.reservationId ?? rec.reservation_id ?? rec.id ?? rec.source_id ?? rec.sourceId ?? bookingNumber,
  ).trim();

  const customerObj = (
    (rec.customer && typeof rec.customer === 'object' ? rec.customer : undefined) ??
    (rec.renter && typeof rec.renter === 'object' ? rec.renter : undefined) ??
    (rec.client && typeof rec.client === 'object' ? rec.client : undefined) ??
    (rec.user && typeof rec.user === 'object' ? rec.user : undefined)
  ) as Record<string, unknown> | undefined;

  const customerFullNameFromParts = [
    readNestedString(customerObj, ['first_name', 'firstName']),
    readNestedString(customerObj, ['last_name', 'lastName']),
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  const customerName =
    readNestedString(rec, [
      'customer_name',
      'customerName',
      'renter_name',
      'renterName',
      'client_name',
      'clientName',
      'full_name',
      'fullName',
    ]) ||
    readNestedString(customerObj, ['full_name', 'fullName', 'name', 'displayName']) ||
    customerFullNameFromParts ||
    'غير متوفر';

  const customerPhone =
    readNestedString(rec, [
      'customer_phone',
      'customerPhone',
      'renterPhone',
      'client_mobile',
      'clientMobile',
      'client_phone',
      'clientPhone',
      'phone',
      'mobile',
      'phoneNumber',
    ]) ||
    readNestedString(customerObj, ['phone', 'mobile', 'phone_number', 'phoneNumber', 'phoneRaw']) ||
    '';

  const customerNationalId =
    readNestedString(rec, ['customer_national_id', 'national_id', 'nationalId', 'id_number', 'idNumber']) ||
    readNestedString(customerObj, ['national_id', 'nationalId', 'id_number', 'idNumber']);

  const customerEmail =
    readNestedString(rec, ['customer_email', 'customerEmail', 'email']) ||
    readNestedString(customerObj, ['email']);

  const createdAtKeys = [
    'created_at',
    'createdAt',
    'createdDate',
    'created_at_utc',
    'reservationDate',
    'reservation_date',
  ];
  const pickupAtKeys = [
    'pickup_at',
    'pickupAt',
    'pickupDateTime',
    'pickUpDate',
    'start_date',
    'startDate',
    'pickup_date',
    'pickupDate',
  ];
  const dropoffAtKeys = [
    'dropoff_at',
    'dropoffAt',
    'dropoffDateTime',
    'dropOffDate',
    'return_at',
    'returnAt',
    'returnDateTime',
    'end_date',
    'endDate',
    'return_date',
    'returnDate',
  ];
  const actualPickupAtKeys = [
    'actualPickupAt',
    'actual_pickup_at',
    'actualStartDate',
    'actual_start_date',
    'actualPickUpDate',
    'pickedUpAt',
    'picked_up_at',
  ];
  const actualDropoffAtKeys = [
    'actualDropoffAt',
    'actual_dropoff_at',
    'actualEndDate',
    'actual_end_date',
    'actualDropOffDate',
    'actualReturnDate',
    'actual_return_date',
    'returnedAt',
    'returned_at',
  ];
  const updatedAtKeys = ['updated_at', 'updatedAt', 'lastModifiedDate', 'source_updated_at'];

  const rawCreatedAt = readRawTimestampString(rec, createdAtKeys);
  const rawPickupAt = readRawTimestampString(rec, pickupAtKeys);
  const rawDropoffAt = readRawTimestampString(rec, dropoffAtKeys);
  const rawActualPickupAt = readRawTimestampString(rec, actualPickupAtKeys);
  const rawActualDropoffAt = readRawTimestampString(rec, actualDropoffAtKeys);
  const rawUpdatedAt = readRawTimestampString(rec, updatedAtKeys);

  // Strict non-fabrication: NEVER substitute current/DB time or another date when the official API omits a timestamp.
  const createdAtParsed = asIsoOrNull(rawCreatedAt);
  const pickupAtParsed = asIsoOrNull(rawPickupAt);
  const dropoffAtParsed = asIsoOrNull(rawDropoffAt);
  const actualPickupAt = asIsoOrNull(rawActualPickupAt) ?? undefined;
  const actualDropoffAt = asIsoOrNull(rawActualDropoffAt) ?? undefined;
  const sourceUpdatedAtParsed = asIsoOrNull(rawUpdatedAt);

  const createdAt = createdAtParsed ?? '';
  const pickupAt = pickupAtParsed ?? '';
  const dropoffAt = dropoffAtParsed ?? '';
  const sourceUpdatedAt = sourceUpdatedAtParsed ?? createdAt;

  const hasMissingCreatedAt = !createdAtParsed;
  const hasMissingPickupAt = !pickupAtParsed;
  const hasMissingDropoffAt = !dropoffAtParsed;

  const vehicleObj = (
    (rec.vehicle && typeof rec.vehicle === 'object' ? rec.vehicle : undefined) ??
    (rec.vehicleInfo && typeof rec.vehicleInfo === 'object' ? rec.vehicleInfo : undefined) ??
    (rec.car && typeof rec.car === 'object' ? rec.car : undefined)
  ) as Record<string, unknown> | undefined;

  const flatCarName = pickPreferredArabicText(
    readNestedString(rec, ['carNameAr', 'car_name_ar']),
    readNestedString(rec, ['carNameEn', 'car_name_en']),
  );
  const parsedFlatCar = parseCarDisplayName(flatCarName);
  const flatCompanyName = pickPreferredArabicText(
    readNestedString(rec, ['companyArName', 'company_ar_name', 'companyNameAr', 'rentalCompanyAr']),
    readNestedString(rec, ['companyEnName', 'company_en_name', 'companyName', 'company_name', 'rentalCompany', 'vendorName']),
  );
  const flatBranchName = pickPreferredArabicText(
    readNestedString(rec, ['receiveBranchArName', 'receive_branch_ar_name', 'branchNameAr']),
    readNestedString(rec, ['receiveBranchEnName', 'receive_branch_en_name', 'branchName', 'branch_name', 'branch']),
  );

  const vehicle: VehicleInfo | undefined = vehicleObj
    ? {
        make: readNestedString(vehicleObj, ['make', 'makeName', 'brand', 'brandName']) ?? parsedFlatCar.make,
        model: readNestedString(vehicleObj, ['model', 'modelName', 'name']) ?? parsedFlatCar.model,
        year: asFiniteNumber(vehicleObj.year ?? vehicleObj.modelYear) ?? parsedFlatCar.year,
        plateNumber: readNestedString(vehicleObj, ['plate_number', 'plateNumber', 'plate']),
        category: readNestedString(vehicleObj, ['category', 'class', 'type', 'carCategory']),
        branch:
          pickPreferredArabicText(
            readNestedString(vehicleObj, ['branchAr', 'branchNameAr']),
            readNestedString(vehicleObj, ['branch', 'branch_name', 'branchName', 'location']),
          ) ?? flatBranchName,
        companyName:
          pickPreferredArabicText(
            readNestedString(vehicleObj, ['companyArName', 'company_ar_name', 'companyNameAr']),
            readNestedString(vehicleObj, ['company_name', 'companyName', 'company', 'vendorName', 'companyEnName']),
          ) ?? flatCompanyName,
      }
    : parsedFlatCar.make || flatCompanyName || flatBranchName
      ? {
          make: parsedFlatCar.make,
          model: parsedFlatCar.model,
          year: parsedFlatCar.year,
          branch: flatBranchName,
          companyName: flatCompanyName,
        }
      : undefined;

  const paymentObj = (
    (rec.payment && typeof rec.payment === 'object' ? rec.payment : undefined) ??
    (rec.pricing && typeof rec.pricing === 'object' ? rec.pricing : undefined) ??
    rec
  ) as Record<string, unknown>;

  const baseAmount = asFiniteNumber(
    paymentObj.base_amount ??
      paymentObj.baseAmount ??
      paymentObj.rentalAmount ??
      paymentObj.rental_amount ??
      paymentObj.subTotal ??
      paymentObj.subtotal ??
      rec.baseAmount ??
      rec.base_amount ??
      rec.rentalAmount ??
      rec.subTotal,
  );
  const dailyRate = asFiniteNumber(
    paymentObj.daily_rate ?? paymentObj.dailyRate ?? rec.dailyRate ?? rec.daily_rate,
  );
  const rentalDays = asFiniteNumber(
    paymentObj.rental_days ?? paymentObj.rentalDays ?? rec.rentalDays ?? rec.rental_days ?? rec.days,
  );
  const insuranceAmount = asFiniteNumber(
    paymentObj.insurance_amount ?? paymentObj.insuranceAmount ?? rec.insuranceAmount ?? rec.insurance_amount,
  );
  const addonAmount = asFiniteNumber(
    paymentObj.addon_amount ?? paymentObj.addonAmount ?? paymentObj.extrasAmount ?? paymentObj.extras_amount ?? rec.addonAmount ?? rec.extrasAmount,
  );
  const extensionFee = asFiniteNumber(
    paymentObj.extension_fee ??
      paymentObj.extensionFee ??
      paymentObj.extensionsTotal ??
      paymentObj.extensions_total ??
      rec.extensionFee ??
      rec.extension_fee ??
      rec.extensionsTotal ??
      rec.extensions_total,
  );
  const adminFee = asFiniteNumber(
    paymentObj.admin_fee ?? paymentObj.adminFee ?? rec.adminFee ?? rec.admin_fee,
  );
  const otherCharges = asFiniteNumber(
    paymentObj.other_charges ?? paymentObj.otherCharges ?? paymentObj.fees ?? rec.otherCharges ?? rec.other_charges,
  );
  const discountAmount = asFiniteNumber(
    paymentObj.discount_amount ?? paymentObj.discountAmount ?? paymentObj.discount ?? rec.discountAmount ?? rec.discount_amount ?? rec.discount,
  );
  const taxAmount = asFiniteNumber(
    paymentObj.tax_amount ?? paymentObj.taxAmount ?? paymentObj.vat ?? paymentObj.vatAmount ?? paymentObj.vat_amount ?? rec.taxAmount ?? rec.tax_amount ?? rec.vat ?? rec.vatAmount,
  );
  const totalAmount = asFiniteNumber(
    paymentObj.total_amount ??
      paymentObj.totalAmount ??
      paymentObj.totalPrice ??
      paymentObj.total ??
      paymentObj.amount ??
      rec.totalAmount ??
      rec.totalPrice,
  );
  // Strict non-fabrication: NEVER assume paidAmount = totalAmount just because paymentMethod exists!
  const paidAmount = asFiniteNumber(
    paymentObj.paid_amount ?? paymentObj.paidAmount ?? paymentObj.paid ?? rec.paidAmount ?? rec.paid_amount,
  );
  // Strict non-fabrication: NEVER compute remainingAmount locally — only preserve official API field.
  const remainingAmount = asFiniteNumber(
    paymentObj.remaining_amount ??
      paymentObj.remainingAmount ??
      paymentObj.balanceDue ??
      paymentObj.balance_due ??
      paymentObj.dueAmount ??
      rec.remainingAmount ??
      rec.remaining_amount ??
      rec.balanceDue,
  );
  const refundAmount = asFiniteNumber(
    paymentObj.refund_amount ?? paymentObj.refundAmount ?? rec.refundAmount ?? rec.refund_amount,
  );
  const refundStatus =
    readNestedString(paymentObj, ['refund_status', 'refundStatus']) ??
    readNestedString(rec, ['refund_status', 'refundStatus']);
  const paymentMethod = readNestedString(paymentObj, [
    'payment_method',
    'paymentMethod',
    'payment_type',
    'paymentType',
  ]) ?? readNestedString(rec, ['payment_method', 'paymentMethod', 'payment_type', 'paymentType']);
  const paymentStatusRaw =
    readNestedString(paymentObj, ['payment_status', 'paymentStatus']) ??
    readNestedString(rec, ['payment_status', 'paymentStatus']);
  const paymentStatusNorm = (paymentStatusRaw ?? '').trim().toLowerCase();
  // Strict non-fabrication: only set paymentStatus when the official API actually reports it.
  const paymentStatus: PaymentInfo['paymentStatus'] =
    paymentStatusNorm === 'paid' ||
    paymentStatusNorm === 'partial' ||
    paymentStatusNorm === 'unpaid' ||
    paymentStatusNorm === 'refunded'
      ? paymentStatusNorm
      : undefined;
  // Strict non-fabrication: do NOT force 'SAR' when API omits currency.
  const currency = readNestedString(paymentObj, ['currency', 'currencyCode', 'currency_code']) ??
    readNestedString(rec, ['currency', 'currencyCode', 'currency_code']);
  const transactions = extractPaymentTransactions(rec, paymentObj);

  const hasAnyPaymentField =
    baseAmount !== undefined ||
    dailyRate !== undefined ||
    rentalDays !== undefined ||
    insuranceAmount !== undefined ||
    addonAmount !== undefined ||
    extensionFee !== undefined ||
    adminFee !== undefined ||
    otherCharges !== undefined ||
    discountAmount !== undefined ||
    taxAmount !== undefined ||
    totalAmount !== undefined ||
    paidAmount !== undefined ||
    remainingAmount !== undefined ||
    refundAmount !== undefined ||
    refundStatus !== undefined ||
    paymentMethod !== undefined ||
    paymentStatusRaw !== undefined ||
    currency !== undefined ||
    (transactions !== undefined && transactions.length > 0);

  const payment: PaymentInfo | undefined = hasAnyPaymentField
    ? {
        ...(baseAmount !== undefined ? { baseAmount } : {}),
        ...(dailyRate !== undefined ? { dailyRate } : {}),
        ...(rentalDays !== undefined ? { rentalDays } : {}),
        ...(insuranceAmount !== undefined ? { insuranceAmount } : {}),
        ...(addonAmount !== undefined ? { addonAmount } : {}),
        ...(extensionFee !== undefined ? { extensionFee } : {}),
        ...(adminFee !== undefined ? { adminFee } : {}),
        ...(otherCharges !== undefined ? { otherCharges } : {}),
        ...(discountAmount !== undefined ? { discountAmount } : {}),
        ...(taxAmount !== undefined ? { taxAmount } : {}),
        ...(totalAmount !== undefined ? { totalAmount } : {}),
        ...(paidAmount !== undefined ? { paidAmount } : {}),
        ...(remainingAmount !== undefined ? { remainingAmount } : {}),
        ...(currency ? { currency } : {}),
        ...(paymentStatus ? { paymentStatus } : {}),
        ...(paymentStatusRaw ? { paymentStatusRaw } : {}),
        ...(paymentMethod ? { paymentMethod } : {}),
        ...(refundAmount !== undefined ? { refundAmount } : {}),
        ...(refundStatus ? { refundStatus } : {}),
        ...(transactions && transactions.length > 0 ? { transactions } : {}),
      }
    : undefined;

  const missingFlags: string[] = [];
  if (customerName === 'غير متوفر') missingFlags.push('اسم العميل');
  if (!customerPhone) missingFlags.push('رقم الهاتف');
  if (hasMissingCreatedAt) missingFlags.push('تاريخ الإنشاء');
  if (hasMissingPickupAt) missingFlags.push('تاريخ الاستلام');
  if (hasMissingDropoffAt) missingFlags.push('تاريخ التسليم');

  const bookingStatus: Booking['bookingStatus'] = strictCreatedOnly
    ? 'created'
    : mapRawStatusToBookingStatus(rawStatus);
  const upperRaw = rawStatus.trim().toUpperCase();
  const isPickedUpStatus = isPickedUpRawStatus(rawStatus);
  const isPickedUp =
    isPickedUpStatus ||
    Boolean(rec.pickupExecuted || rec.pickedUp || actualPickupAt) ||
    bookingStatus === 'active' ||
    bookingStatus === 'completed';
  const isDroppedOff =
    Boolean(rec.dropoffExecuted || rec.returned || rec.droppedOff || actualDropoffAt) ||
    bookingStatus === 'completed';
  const extDays = asFiniteNumber(rec.totalExtensionDays ?? rec.total_extension_days);
  const extCount = asFiniteNumber(rec.extensionCount ?? rec.extension_count ?? rec.extensionsCount ?? rec.extensions_count);
  const isAutoExtended =
    Boolean(rec.extended || rec.autoExtended || rec.isAutoExtended) ||
    (extDays !== undefined && extDays > 0) ||
    (extCount !== undefined && extCount > 0) ||
    (extensionFee !== undefined && extensionFee > 0) ||
    upperRaw.includes('AUTO_EXTEND') ||
    upperRaw === 'EXTENDED';

  const noteParts: string[] = [];
  const baseNote = readNestedString(rec, ['notes', 'note', 'comment']);
  if (baseNote) noteParts.push(baseNote);
  if (isAutoExtended && ((extDays !== undefined && extDays > 0) || (extensionFee !== undefined && extensionFee > 0))) {
    const curLabel = currency ? ` ${currency}` : '';
    noteParts.push(
      `تمديد من المصدر: ${extDays ?? 0} يوم${extensionFee !== undefined ? ` (${extensionFee}${curLabel})` : ''}`,
    );
  }
  const receiveType = readNestedString(rec, ['receiveType', 'receive_type']);
  const deliverType = readNestedString(rec, ['deliverType', 'deliver_type']);
  if (receiveType || deliverType) {
    noteParts.push(`الاستلام/التسليم: ${receiveType ?? 'غير متوفر'} / ${deliverType ?? 'غير متوفر'}`);
  }
  const bookingSource = readNestedString(rec, ['bookingSource', 'booking_source']);
  if (bookingSource) {
    noteParts.push(`القناة: ${bookingSource}`);
  }

  const cancellation = extractCancellationInfo(rec, bookingStatus);
  const rejection = extractRejectionInfo(rec, bookingStatus);

  const rawTimestamps: Booking['rawTimestamps'] = {
    ...(rawCreatedAt ? { createdAt: rawCreatedAt } : {}),
    ...(rawPickupAt ? { pickupAt: rawPickupAt } : {}),
    ...(rawDropoffAt ? { dropoffAt: rawDropoffAt } : {}),
    ...(rawActualPickupAt ? { actualPickupAt: rawActualPickupAt } : {}),
    ...(rawActualDropoffAt ? { actualDropoffAt: rawActualDropoffAt } : {}),
    ...(readRawTimestampString(rec, ['cancelledAt', 'canceledAt', 'cancelled_at', 'canceled_at', 'cancellationDate'])
      ? { cancelledAt: readRawTimestampString(rec, ['cancelledAt', 'canceledAt', 'cancelled_at', 'canceled_at', 'cancellationDate']) }
      : {}),
    ...(readRawTimestampString(rec, ['rejectedAt', 'declinedAt', 'rejected_at', 'declined_at', 'rejectionDate'])
      ? { rejectedAt: readRawTimestampString(rec, ['rejectedAt', 'declinedAt', 'rejected_at', 'declined_at', 'rejectionDate']) }
      : {}),
    ...(rawUpdatedAt ? { updatedAt: rawUpdatedAt } : {}),
  };

  const normPhone = normalizePhoneForDedup(customerPhone);
  const idPrefix = strictCreatedOnly ? 'rg_created_' : 'rg_all_';
  const base: Omit<Booking, 'dataFingerprint'> = {
    id: `${idPrefix}${sourceId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    bookingNumber,
    sourceId,
    customerId: normPhone ? `cust_rg_${normPhone}` : `cust_rg_${sourceId}`,
    customerName,
    customerPhone,
    customerNationalId,
    customerEmail,
    bookingStatus,
    // Strict non-fabrication: preserve exact raw status returned by API; never invent uppercase internal status.
    rawStatus: rawStatus || undefined,
    officialStatus: rawStatus || undefined,
    operationalClassification: resolveOperationalClassification({
      bookingStatus,
      rawStatus: rawStatus || undefined,
      officialStatus: rawStatus || undefined,
      pickupExecutionStatus: isPickedUp ? 'completed' : 'not_started',
      actualPickupAt,
    }),
    pickupExecutionStatus: isPickedUp ? 'completed' : 'not_started',
    dropoffExecutionStatus: isDroppedOff ? 'completed' : 'not_started',
    extensionStatus: isAutoExtended ? 'source_extended' : 'none',
    ...(extCount !== undefined ? { extensionCount: extCount } : {}),
    ...(extDays !== undefined ? { extensionDays: extDays } : {}),
    createdAt,
    pickupAt,
    dropoffAt,
    ...(actualPickupAt ? { actualPickupAt } : {}),
    ...(actualDropoffAt ? { actualDropoffAt } : {}),
    ...(Object.keys(rawTimestamps).length > 0 ? { rawTimestamps } : {}),
    ...(hasMissingCreatedAt ? { hasMissingCreatedAt: true } : {}),
    ...(hasMissingPickupAt ? { hasMissingPickupAt: true } : {}),
    ...(hasMissingDropoffAt ? { hasMissingDropoffAt: true } : {}),
    pickupLocation:
      readNestedString(rec, ['pickup_location', 'pickupLocation', 'pickup_branch', 'pickupBranch']) ||
      flatBranchName,
    returnLocation:
      readNestedString(rec, ['return_location', 'returnLocation', 'return_branch', 'returnBranch']) ||
      flatBranchName,
    sourceUpdatedAt,
    vehicle,
    payment,
    notes: noteParts.length > 0 ? noteParts.join(' · ') : undefined,
    dataIntegrityIssue:
      missingFlags.length > 0 ? `بيانات ناقصة من المصدر: ${missingFlags.join('، ')}` : undefined,
    cancellation,
    rejection,
    rawSourcePayload: rec,
  };

  return {
    ...base,
    dataFingerprint: computeBookingFingerprint(base),
  };
}

/**
 * Normalizes a real RentalGate reservation JSON object into a TOP GUN Booking record.
 * Strictly returns null if its original upstream status is NOT `CREATED`.
 */
export function normalizeRentalGateReservation(raw: unknown): Booking | null {
  return buildNormalizedBookingFromRaw(raw, true);
}

/**
 * Normalizes ANY real RentalGate reservation JSON object (all statuses) into a TOP GUN Booking record,
 * preserving the original unmodified rawStatus string from the API.
 */
export function normalizeRentalGateAnyReservation(raw: unknown): Booking | null {
  return buildNormalizedBookingFromRaw(raw, false);
}

export interface CreatedFilterParams {
  search?: string;
  customerId?: string;
  dateField?: 'createdAt' | 'pickupAt' | 'dropoffAt';
  dateFrom?: string; // YYYY-MM-DD
  dateTo?: string; // YYYY-MM-DD
  status?: string; // Defaults to CREATED; any other value strictly returns []
  timezone?: string;
}

export function filterCreatedReservations(
  bookings: Booking[],
  params: CreatedFilterParams = {},
): Booking[] {
  const requestedStatus = (params.status ?? CREATED_RAW_STATUS).trim().toUpperCase();
  if (requestedStatus !== 'ALL' && requestedStatus !== CREATED_RAW_STATUS) {
    // Strictly never mix non-CREATED reservations into this section
    return [];
  }

  const tz = params.timezone || 'Asia/Riyadh';
  const dateField = params.dateField || 'createdAt';
  const searchNeedle = convertArabicDigits((params.search ?? '').trim()).toLowerCase();
  const normSearchPhone = searchNeedle.replace(/\D/g, '');
  const dateFrom = (params.dateFrom ?? '').trim();
  const dateTo = (params.dateTo ?? '').trim();

  const strictlyCreated = deduplicateReservationsByBookingId(
    bookings.filter(isStrictlyCreatedReservation),
  );

  return strictlyCreated.filter((b) => {
    if (params.customerId && params.customerId !== 'all' && b.customerId !== params.customerId) {
      return false;
    }

    if (dateFrom || dateTo) {
      const targetIso = b[dateField];
      const targetDate = new Date(targetIso);
      if (Number.isNaN(targetDate.getTime())) return false;
      const dayKey = toZonedDateKey(targetDate, tz);
      if (dateFrom && dayKey < dateFrom) return false;
      if (dateTo && dayKey > dateTo) return false;
    }

    if (searchNeedle) {
      const haystack = convertArabicDigits(
        `${b.bookingNumber} ${b.sourceId} ${b.customerName} ${b.customerPhone}`,
      ).toLowerCase();
      const phoneDigits = convertArabicDigits(b.customerPhone).replace(/\D/g, '');
      const normalizedBookingPhone = normalizePhoneForDedup(b.customerPhone).replace(/\D/g, '');
      const normalizedQueryPhone =
        normSearchPhone.length >= 3 ? normalizePhoneForDedup(searchNeedle).replace(/\D/g, '') : '';
      const saudiLocalDigits = normSearchPhone.replace(/^0/, '');
      const matchesText = haystack.includes(searchNeedle);
      const matchesPhone =
        normSearchPhone.length >= 3 &&
        (phoneDigits.includes(normSearchPhone) ||
          (saudiLocalDigits.length >= 4 && phoneDigits.includes(saudiLocalDigits)) ||
          (normalizedQueryPhone.length >= 6 && normalizedBookingPhone.includes(normalizedQueryPhone)));
      if (!matchesText && !matchesPhone) return false;
    }

    return true;
  });
}
