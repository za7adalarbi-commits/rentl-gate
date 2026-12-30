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
  const timeFmt = new Intl.DateTimeFormat(clockFormat === '12h' ? 'en-US' : 'en-GB', {
    timeZone,
    numberingSystem: 'latn',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: clockFormat === '12h',
  });

  const dateFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const weekdayFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
  });

  const offsetFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'shortOffset',
  });
  const offsetPart =
    offsetFmt.formatToParts(date).find((p) => p.type === 'timeZoneName')?.value ?? timeZone;

  return {
    time: timeFmt.format(date),
    date: dateFmt.format(date),
    weekday: weekdayFmt.format(date),
    offsetLabel: offsetPart,
    timeZone,
  };
}

/**
 * Formats an ISO UTC timestamp using English month names, Western digits (0-9),
 * and clean 12h (`29 Dec 2026 — 09:30 AM`) or 24h (`29 Dec 2026 — 09:30`) output.
 */
export function formatZonedDateTime(
  isoUtc: string,
  timeZone: string,
  includeSeconds = false,
  clockFormat: '12h' | '24h' = '24h',
): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '—';

  const datePart = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);

  const timePart = new Intl.DateTimeFormat(clockFormat === '12h' ? 'en-US' : 'en-GB', {
    timeZone,
    numberingSystem: 'latn',
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: clockFormat === '12h',
  }).format(date);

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
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '—';
  const timePart = new Intl.DateTimeFormat(clockFormat === '12h' ? 'en-US' : 'en-GB', {
    timeZone,
    numberingSystem: 'latn',
    hour: '2-digit',
    minute: '2-digit',
    hour12: clockFormat === '12h',
  }).format(date);
  return `${timePart} — ${getTimezoneCityLabel(timeZone)}`;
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
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
  const parts = fmt.formatToParts(date);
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

export function isSameZonedDay(isoA: string, refDate: Date, timeZone: string): boolean {
  const a = new Date(isoA);
  if (Number.isNaN(a.getTime())) return false;
  const pa = getZonedDateParts(a, timeZone);
  const pb = getZonedDateParts(refDate, timeZone);
  return pa.year === pb.year && pa.month === pb.month && pa.day === pb.day;
}

export function isSameZonedMonth(isoA: string, refDate: Date, timeZone: string): boolean {
  const a = new Date(isoA);
  if (Number.isNaN(a.getTime())) return false;
  const pa = getZonedDateParts(a, timeZone);
  const pb = getZonedDateParts(refDate, timeZone);
  return pa.year === pb.year && pa.month === pb.month;
}

export function isInZonedWeek(
  isoA: string,
  refDate: Date,
  timeZone: string,
  weekStartDay: 0 | 1 | 6 = 0,
): boolean {
  const target = new Date(isoA);
  if (Number.isNaN(target.getTime())) return false;
  const refParts = getZonedDateParts(refDate, timeZone);
  const targetParts = getZonedDateParts(target, timeZone);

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
