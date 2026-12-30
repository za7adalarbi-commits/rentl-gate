import type { Booking, PaymentInfo, VehicleInfo } from '../types';
import { computeBookingFingerprint } from './bookingRules';
import { convertArabicDigits, normalizePhoneForDedup } from './phone';
import { toZonedDateKey } from './plainArabic';

export const CREATED_RESERVATIONS_SOURCE_URL =
  'https://api.rentalgate.net/api/reservations/filter?page=0&size=10&statuses=CREATED';

export const CREATED_RAW_STATUS = 'CREATED';
export const CREATED_RESERVATIONS_DEFAULT_PAGE_SIZE = 10;

/**
 * Builds the exact Rental Gate filter API URL for CREATED reservations.
 * Always targets `/reservations/filter?page=<p>&size=<s>&statuses=CREATED`.
 */
export function buildCreatedReservationsApiUrl(
  baseUrl: string,
  page = 0,
  size = CREATED_RESERVATIONS_DEFAULT_PAGE_SIZE,
): string {
  const safePage = Math.max(0, Math.floor(page));
  const safeSize = Math.max(1, Math.min(100, Math.floor(size)));
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return `https://api.rentalgate.net/api/reservations/filter?page=${safePage}&size=${safeSize}&statuses=${CREATED_RAW_STATUS}`;
  }

  try {
    const parsed = new URL(trimmed);
    const hasFilterPath = parsed.pathname.toLowerCase().includes('/reservations/filter');
    if (hasFilterPath) {
      if (!parsed.searchParams.has('page')) parsed.searchParams.set('page', String(safePage));
      else if (page !== 0) parsed.searchParams.set('page', String(safePage));
      if (!parsed.searchParams.has('size')) parsed.searchParams.set('size', String(safeSize));
      if (!parsed.searchParams.has('statuses') && !parsed.searchParams.has('status')) {
        parsed.searchParams.set('statuses', CREATED_RAW_STATUS);
      }
      return parsed.toString();
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const basePath = cleanPath.replace(/\/reservations$/i, '');
    const normalizedPath = basePath.endsWith('/api')
      ? `${basePath}/reservations/filter`
      : basePath
        ? `${basePath}/api/reservations/filter`
        : '/api/reservations/filter';
    parsed.pathname = normalizedPath;
    parsed.search = '';
    parsed.searchParams.set('page', String(safePage));
    parsed.searchParams.set('size', String(safeSize));
    parsed.searchParams.set('statuses', CREATED_RAW_STATUS);
    return parsed.toString();
  } catch {
    return CREATED_RESERVATIONS_SOURCE_URL;
  }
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
    const totalPages = asFiniteNumber(obj.totalPages ?? obj.total_pages);
    const totalElements = asFiniteNumber(obj.totalElements ?? obj.total_elements ?? obj.total);
    const currentPage = asFiniteNumber(obj.number ?? obj.page ?? obj.currentPage ?? obj.current_page);
    const last = typeof obj.last === 'boolean' ? obj.last : undefined;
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
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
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

/**
 * Normalizes a real RentalGate reservation JSON object into a TOP GUN Booking record.
 * Strictly returns null if:
 *  - the record is not a valid object with an identifier, OR
 *  - its original upstream status is NOT `CREATED`.
 * Never fabricates mock values or alters the original `CREATED` status.
 */
export function normalizeRentalGateReservation(raw: unknown): Booking | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;

  const rawStatus = extractRawReservationStatus(rec);
  if (rawStatus.toUpperCase() !== CREATED_RAW_STATUS) {
    return null;
  }

  const rawId =
    rec.booking_number ??
    rec.bookingNumber ??
    rec.reservation_number ??
    rec.reservationNumber ??
    rec.reference_number ??
    rec.referenceNumber ??
    rec.reference ??
    rec.code ??
    rec.id;
  if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
    return null;
  }

  const bookingNumber = String(rawId).trim();
  const sourceId = String(rec.id ?? rec.source_id ?? rec.sourceId ?? bookingNumber).trim();

  const customerObj = (
    (rec.customer && typeof rec.customer === 'object' ? rec.customer : undefined) ??
    (rec.renter && typeof rec.renter === 'object' ? rec.renter : undefined) ??
    (rec.client && typeof rec.client === 'object' ? rec.client : undefined) ??
    (rec.user && typeof rec.user === 'object' ? rec.user : undefined)
  ) as Record<string, unknown> | undefined;

  const customerName =
    readNestedString(rec, ['customer_name', 'customerName', 'renter_name', 'renterName', 'clientName', 'full_name', 'fullName']) ||
    readNestedString(customerObj, ['full_name', 'fullName', 'name', 'displayName']) ||
    'غير متوفر';

  const customerPhone =
    readNestedString(rec, ['customer_phone', 'customerPhone', 'renterPhone', 'phone', 'mobile', 'phoneNumber']) ||
    readNestedString(customerObj, ['phone', 'mobile', 'phone_number', 'phoneNumber', 'phoneRaw']) ||
    '';

  const customerNationalId =
    readNestedString(rec, ['customer_national_id', 'national_id', 'nationalId', 'id_number', 'idNumber']) ||
    readNestedString(customerObj, ['national_id', 'nationalId', 'id_number', 'idNumber']);

  const customerEmail =
    readNestedString(rec, ['customer_email', 'customerEmail', 'email']) ||
    readNestedString(customerObj, ['email']);

  const createdAt =
    asIsoOrNull(rec.created_at ?? rec.createdAt ?? rec.createdDate ?? rec.created_at_utc) ??
    new Date().toISOString();
  const pickupAt =
    asIsoOrNull(
      rec.pickup_at ??
        rec.pickupAt ??
        rec.pickupDateTime ??
        rec.pickUpDate ??
        rec.start_date ??
        rec.startDate ??
        rec.pickup_date ??
        rec.pickupDate,
    ) ?? createdAt;
  const dropoffAt =
    asIsoOrNull(
      rec.dropoff_at ??
        rec.dropoffAt ??
        rec.dropoffDateTime ??
        rec.dropOffDate ??
        rec.return_at ??
        rec.returnAt ??
        rec.returnDateTime ??
        rec.end_date ??
        rec.endDate ??
        rec.return_date ??
        rec.returnDate,
    ) ?? pickupAt;
  const sourceUpdatedAt =
    asIsoOrNull(rec.updated_at ?? rec.updatedAt ?? rec.lastModifiedDate ?? rec.source_updated_at) ?? createdAt;

  const vehicleObj = (
    (rec.vehicle && typeof rec.vehicle === 'object' ? rec.vehicle : undefined) ??
    (rec.vehicleInfo && typeof rec.vehicleInfo === 'object' ? rec.vehicleInfo : undefined) ??
    (rec.car && typeof rec.car === 'object' ? rec.car : undefined)
  ) as Record<string, unknown> | undefined;
  const vehicle: VehicleInfo | undefined = vehicleObj
    ? {
        make: readNestedString(vehicleObj, ['make', 'brand']),
        model: readNestedString(vehicleObj, ['model', 'name']),
        year: asFiniteNumber(vehicleObj.year),
        plateNumber: readNestedString(vehicleObj, ['plate_number', 'plateNumber', 'plate']),
        category: readNestedString(vehicleObj, ['category', 'class', 'type']),
        branch: readNestedString(vehicleObj, ['branch', 'branch_name', 'branchName', 'location']),
        companyName: readNestedString(vehicleObj, ['company_name', 'companyName', 'company', 'vendorName']),
      }
    : undefined;

  const paymentObj = (rec.payment && typeof rec.payment === 'object' ? rec.payment : rec) as Record<
    string,
    unknown
  >;
  const totalAmount = asFiniteNumber(
    paymentObj.total_amount ??
      paymentObj.totalAmount ??
      paymentObj.totalPrice ??
      paymentObj.total ??
      paymentObj.amount,
  );
  const paidAmount = asFiniteNumber(paymentObj.paid_amount ?? paymentObj.paidAmount ?? paymentObj.paid);
  const payment: PaymentInfo | undefined =
    totalAmount !== undefined || paidAmount !== undefined
      ? {
          totalAmount,
          paidAmount,
          currency: readNestedString(paymentObj, ['currency']) || 'SAR',
          paymentStatus: undefined,
          paymentMethod: readNestedString(paymentObj, ['payment_method', 'paymentMethod']),
        }
      : undefined;

  const missingFlags: string[] = [];
  if (customerName === 'غير متوفر') missingFlags.push('اسم العميل');
  if (!customerPhone) missingFlags.push('رقم الهاتف');

  const normPhone = normalizePhoneForDedup(customerPhone);
  const base: Omit<Booking, 'dataFingerprint'> = {
    id: `rg_created_${sourceId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    bookingNumber,
    sourceId,
    customerId: normPhone ? `cust_rg_${normPhone}` : `cust_rg_${sourceId}`,
    customerName,
    customerPhone,
    customerNationalId,
    customerEmail,
    bookingStatus: 'created',
    rawStatus, // Preserved unmodified from source API ("CREATED")
    pickupExecutionStatus: 'not_started',
    dropoffExecutionStatus: 'not_started',
    extensionStatus: 'none',
    createdAt,
    pickupAt,
    dropoffAt,
    pickupLocation: readNestedString(rec, ['pickup_location', 'pickupLocation', 'pickup_branch', 'pickupBranch']),
    returnLocation: readNestedString(rec, ['return_location', 'returnLocation', 'return_branch', 'returnBranch']),
    sourceUpdatedAt,
    vehicle,
    payment,
    notes: readNestedString(rec, ['notes', 'note', 'comment']),
    dataIntegrityIssue:
      missingFlags.length > 0 ? `بيانات ناقصة من المصدر: ${missingFlags.join('، ')}` : undefined,
    rawSourcePayload: rec,
  };

  return {
    ...base,
    dataFingerprint: computeBookingFingerprint(base),
  };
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
