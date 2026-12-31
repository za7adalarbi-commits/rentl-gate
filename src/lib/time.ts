export interface FormattedClock {
  time: string;
  date: string;
  weekday: string;
  offsetLabel: string;
  timeZone: string;
}

const CITY_LABELS: Record<string, string> = {
  'Asia/Riyadh': 'Riyadh',
  'Africa/Cairo': 'Cairo',
};

const DEFAULT_SAFE_TIMEZONE = 'Asia/Riyadh';
const timeZoneValidityCache = new Map<string, boolean>();

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string') return false;
  const trimmed = timeZone.trim();
  if (!trimmed || trimmed.length > 64) return false;
  const cached = timeZoneValidityCache.get(trimmed);
  if (cached !== undefined) return cached;
  let valid = false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    valid = true;
  } catch {
    valid = false;
  }
  timeZoneValidityCache.set(trimmed, valid);
  return valid;
}

export function resolveSafeTimeZone(timeZone: unknown, fallback = DEFAULT_SAFE_TIMEZONE): string {
  if (isValidTimeZone(timeZone)) return timeZone.trim();
  return isValidTimeZone(fallback) ? fallback : 'UTC';
}

export function toValidIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

export function getTimezoneCityLabel(timeZone: string): string {
  return CITY_LABELS[timeZone] ?? timeZone.split('/').pop()?.replace(/_/g, ' ') ?? timeZone;
}

/**
 * Formats a UTC Date in any IANA timezone (e.g. Asia/Riyadh, Africa/Cairo)
 * using the platform's ICU/IANA timezone database so DST transitions are always accurate
 * without ever using fixed hour offsets. Always uses Western Arabic numerals (0-9) and English labels.
 */
export function formatZonedClock(
  date: Date,
  timeZone: string,
  _locale = 'en-GB',
  clockFormat: '12h' | '24h' = '24h',
): FormattedClock {
  const tz = resolveSafeTimeZone(timeZone);
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return {
      time: '--:--:--',
      date: '—',
      weekday: '—',
      offsetLabel: tz,
      timeZone: tz,
    };
  }
  const timeFmt = new Intl.DateTimeFormat(clockFormat === '12h' ? 'en-US' : 'en-GB', {
    timeZone: tz,
    numberingSystem: 'latn',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: clockFormat === '12h',
  });

  const dateFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    calendar: 'gregory',
    numberingSystem: 'latn',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const weekdayFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
  });

  const offsetFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    timeZoneName: 'shortOffset',
  });
  const offsetPart =
    offsetFmt.formatToParts(date).find((p) => p.type === 'timeZoneName')?.value ?? tz;

  return {
    time: timeFmt.format(date),
    date: dateFmt.format(date),
    weekday: weekdayFmt.format(date),
    offsetLabel: offsetPart,
    timeZone: tz,
  };
}

/**
 * Formats an ISO UTC timestamp using English month names, Western digits (0-9),
 * and clean 12h (`29 Dec 2026 — 09:30 AM`) or 24h (`29 Dec 2026 — 09:30`) output.
 */
const zonedDateFmtCache = new Map<string, Intl.DateTimeFormat>();
const zonedTimeFmtCache = new Map<string, Intl.DateTimeFormat>();
const zonedPartsFmtCache = new Map<string, Intl.DateTimeFormat>();

function getZonedDateFmt(timeZone: string): Intl.DateTimeFormat {
  const tz = resolveSafeTimeZone(timeZone);
  let fmt = zonedDateFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      calendar: 'gregory',
      numberingSystem: 'latn',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    zonedDateFmtCache.set(tz, fmt);
  }
  return fmt;
}

function getZonedTimeFmt(
  timeZone: string,
  includeSeconds: boolean,
  clockFormat: '12h' | '24h',
): Intl.DateTimeFormat {
  const tz = resolveSafeTimeZone(timeZone);
  const key = `${tz}|${clockFormat}|${includeSeconds ? 1 : 0}`;
  let fmt = zonedTimeFmtCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(clockFormat === '12h' ? 'en-US' : 'en-GB', {
      timeZone: tz,
      numberingSystem: 'latn',
      hour: '2-digit',
      minute: '2-digit',
      ...(includeSeconds ? { second: '2-digit' } : {}),
      hour12: clockFormat === '12h',
    });
    zonedTimeFmtCache.set(key, fmt);
  }
  return fmt;
}

function getZonedPartsFmt(timeZone: string): Intl.DateTimeFormat {
  const tz = resolveSafeTimeZone(timeZone);
  let fmt = zonedPartsFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    });
    zonedPartsFmtCache.set(tz, fmt);
  }
  return fmt;
}

export function formatZonedDateTime(
  isoUtc: string,
  timeZone: string,
  includeSeconds = false,
  clockFormat: '12h' | '24h' = '24h',
): string {
  if (!isoUtc) return '—';
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '—';
  const tz = resolveSafeTimeZone(timeZone);
  const datePart = getZonedDateFmt(tz).format(date);
  const timePart = getZonedTimeFmt(tz, includeSeconds, clockFormat).format(date);
  return `${datePart} — ${timePart}`;
}

/**
 * Formats only the time part with city suffix, e.g. `09:30 AM — Riyadh`.
 */
export function formatZonedTimeWithCity(
  isoUtc: string,
  timeZone: string,
  clockFormat: '12h' | '24h' = '12h',
): string {
  if (!isoUtc) return '—';
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '—';
  const tz = resolveSafeTimeZone(timeZone);
  const timePart = getZonedTimeFmt(tz, false, clockFormat).format(date);
  return `${timePart} — ${getTimezoneCityLabel(tz)}`;
}

/**
 * Formats a full date + time with city suffix, e.g. `29 Dec 2026 · 09:30 AM — Riyadh`.
 */
export function formatZonedDateTimeWithCity(
  isoUtc: string,
  timeZone: string,
  clockFormat: '12h' | '24h' = '12h',
): string {
  const base = formatZonedDateTime(isoUtc, timeZone, false, clockFormat);
  if (base === '—') return base;
  return `${base.replace(' — ', ' · ')} — ${getTimezoneCityLabel(timeZone)}`;
}

export function formatDualZonedTimes(
  isoUtc: string,
  display: 'both' | 'riyadh' | 'cairo' = 'both',
  clockFormat: '12h' | '24h' = '24h',
): Array<{ label: string; timeZone: string; formatted: string }> {
  const list: Array<{ label: string; timeZone: string; formatted: string }> = [];
  if (display === 'both' || display === 'riyadh') {
    list.push({
      label: 'Riyadh',
      timeZone: 'Asia/Riyadh',
      formatted: formatZonedDateTime(isoUtc, 'Asia/Riyadh', false, clockFormat),
    });
  }
  if (display === 'both' || display === 'cairo') {
    list.push({
      label: 'Cairo',
      timeZone: 'Africa/Cairo',
      formatted: formatZonedDateTime(isoUtc, 'Africa/Cairo', false, clockFormat),
    });
  }
  return list;
}

export function formatNumberEn(value: number | undefined | null, maximumFractionDigits = 2): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—';
  return value.toLocaleString('en-US', { maximumFractionDigits });
}

export function formatCurrencyEn(amount: number | undefined | null, currency?: string): string {
  if (amount === undefined || amount === null || Number.isNaN(amount)) return '—';
  const cur = currency ? ` ${currency}` : '';
  return `${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}${cur}`;
}

export function getZonedDateParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  weekday: number; // 0 = Sun ... 6 = Sat
} {
  const safeDate =
    date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date(0);
  const tz = resolveSafeTimeZone(timeZone);
  const parts = getZonedPartsFmt(tz).formatToParts(safeDate);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? 1970);
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? 1);
  const wkStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return { year, month, day, weekday: map[wkStr] ?? 0 };
}

function getZonedOffsetMs(utcMs: number, timeZone: string): number {
  const d = new Date(utcMs);
  const fmt = getZonedPartsFmt(timeZone);
  const parts = fmt.formatToParts(d);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? 1970);
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? 1);
  const timeParts = getZonedTimeFmt(timeZone, true, '24h').formatToParts(d);
  const rawHour = Number(timeParts.find((p) => p.type === 'hour')?.value ?? 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(timeParts.find((p) => p.type === 'minute')?.value ?? 0);
  const second = Number(timeParts.find((p) => p.type === 'second')?.value ?? 0);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

function zonedMidnightUtcMs(year: number, month1: number, day: number, timeZone: string): number {
  const guess = Date.UTC(year, month1 - 1, day, 0, 0, 0);
  const offset1 = getZonedOffsetMs(guess, timeZone);
  const adjusted = guess - offset1;
  const offset2 = getZonedOffsetMs(adjusted, timeZone);
  return guess - offset2;
}

/**
 * Precomputes DST-accurate UTC [start, end) epoch-ms bounds for today, the current week,
 * and the current month in the given IANA timezone. Enables O(1) integer range checks.
 */
export function getZonedPeriodBounds(
  refDate: Date,
  timeZone: string,
  weekStartDay: 0 | 1 | 6 = 0,
): {
  dayStartMs: number;
  dayEndMs: number;
  weekStartMs: number;
  weekEndMs: number;
  monthStartMs: number;
  monthEndMs: number;
} {
  const tz = resolveSafeTimeZone(timeZone);
  const safeRef = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
  const p = getZonedDateParts(safeRef, tz);
  const dayStartMs = zonedMidnightUtcMs(p.year, p.month, p.day, tz);
  const dayEndMs = zonedMidnightUtcMs(p.year, p.month, p.day + 1, tz);

  const diffFromWeekStart = (p.weekday - weekStartDay + 7) % 7;
  const weekStartMs = zonedMidnightUtcMs(p.year, p.month, p.day - diffFromWeekStart, tz);
  const weekEndMs = zonedMidnightUtcMs(p.year, p.month, p.day - diffFromWeekStart + 7, tz);

  const monthStartMs = zonedMidnightUtcMs(p.year, p.month, 1, tz);
  const monthEndMs = zonedMidnightUtcMs(p.year, p.month + 1, 1, tz);

  return { dayStartMs, dayEndMs, weekStartMs, weekEndMs, monthStartMs, monthEndMs };
}

/**
 * Formats a timestamp as a full calendar date key `YYYY-MM-DD` strictly in the given IANA timezone.
 * Correctly handles month boundaries, year boundaries, and DST without UTC shifts.
 */
export function getZonedDateKey(dateInput: Date | string, timeZone = 'Asia/Riyadh'): string {
  if (!isValidTimeZone(timeZone)) return '';
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(date.getTime())) return '';
  try {
    const p = getZonedDateParts(date, timeZone);
    return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

/**
 * Compares the full calendar date (`YYYY-MM-DD`) of `dateInput` against `refDate`
 * strictly in the configured IANA timezone.
 * Returns -1 (earlier calendar day), 0 (same operating date), 1 (future calendar day), or null (invalid date).
 */
export function compareZonedCalendarDay(
  dateInput: Date | string | undefined | null,
  refDate: Date,
  timeZone = 'Asia/Riyadh',
): -1 | 0 | 1 | null {
  if (!dateInput) return null;
  const targetKey = getZonedDateKey(dateInput, timeZone);
  const refKey = getZonedDateKey(refDate, timeZone);
  if (!targetKey || !refKey) return null;
  if (targetKey < refKey) return -1;
  if (targetKey > refKey) return 1;
  return 0;
}

export function isSameZonedDay(isoA: string, refDate: Date, timeZone: string): boolean {
  return compareZonedCalendarDay(isoA, refDate, timeZone) === 0;
}

export function isSameZonedMonth(isoA: string, refDate: Date, timeZone: string): boolean {
  if (!isoA || !(refDate instanceof Date) || Number.isNaN(refDate.getTime())) return false;
  const a = new Date(isoA);
  if (Number.isNaN(a.getTime())) return false;
  const tz = resolveSafeTimeZone(timeZone);
  const pa = getZonedDateParts(a, tz);
  const pb = getZonedDateParts(refDate, tz);
  return pa.year === pb.year && pa.month === pb.month;
}

export function isInZonedWeek(
  isoA: string,
  refDate: Date,
  timeZone: string,
  weekStartDay: 0 | 1 | 6 = 0,
): boolean {
  if (!isoA || !(refDate instanceof Date) || Number.isNaN(refDate.getTime())) return false;
  const target = new Date(isoA);
  if (Number.isNaN(target.getTime())) return false;
  const tz = resolveSafeTimeZone(timeZone);
  const refParts = getZonedDateParts(refDate, tz);
  const targetParts = getZonedDateParts(target, tz);

  const refDayIndex = Math.floor(
    Date.UTC(refParts.year, refParts.month - 1, refParts.day) / 86400000,
  );
  const targetDayIndex = Math.floor(
    Date.UTC(targetParts.year, targetParts.month - 1, targetParts.day) / 86400000,
  );

  const diffFromWeekStart = (refParts.weekday - weekStartDay + 7) % 7;
  const startOfWeekDayIndex = refDayIndex - diffFromWeekStart;
  const endOfWeekDayIndex = startOfWeekDayIndex + 6;

  return targetDayIndex >= startOfWeekDayIndex && targetDayIndex <= endOfWeekDayIndex;
}

/**
 * Formats a positive or negative millisecond delta into crisp Western-numeral duration text.
 */
export function formatEnglishDuration(ms: number): string {
  const abs = Math.abs(ms);
  const totalMinutes = Math.floor(abs / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (abs < 60000) {
    const secs = Math.max(1, Math.floor(abs / 1000));
    return `${secs}s`;
  }
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 && days === 0) parts.push(`${minutes}m`);
  return parts.join(' ');
}

/**
 * Formats a positive or negative millisecond delta into concise duration text using Western digits.
 */
export function formatArabicDuration(ms: number): string {
  return formatEnglishDuration(ms);
}

export function formatCountdownClock(ms: number): string {
  const sign = ms < 0 ? '-' : '';
  const abs = Math.abs(ms);
  const totalSeconds = Math.floor(abs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${sign}${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}
