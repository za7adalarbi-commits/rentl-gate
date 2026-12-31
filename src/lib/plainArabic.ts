import { getZonedDateParts, resolveSafeTimeZone } from './time.ts';

/**
 * Maps technical API/sync/auth strings into calm, plain Arabic messages
 * for non-technical operators while retaining raw technical details separately.
 */
export function humanizeSystemError(raw?: string | null): {
  title: string;
  description: string;
  technical: string;
} {
  if (!raw || !raw.trim()) {
    return {
      title: 'حدث خطأ غير متوقع',
      description: 'تعذّر إتمام الطلب حالياً. جرّب التحديث مرة أخرى بعد قليل.',
      technical: 'No error detail provided',
    };
  }
  const lower = raw.toLowerCase();
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('expired') || lower.includes('توكن')) {
    return {
      title: 'تعذّر تحديث الحجوزات — بيانات الدخول تحتاج إلى تحديث',
      description: 'انتهت صلاحية مفتاح الاتصال أو لم يتم قبوله. افتح إعدادات تكامل Rental Gate لإدخال مفتاح جديد.',
      technical: raw,
    };
  }
  if (lower.includes('403') || lower.includes('forbidden')) {
    return {
      title: 'صلاحية الوصول غير كافية',
      description: 'حساب الاتصال الحالي لا يملك إذن قراءة الحجوزات من Rental Gate.',
      technical: raw,
    };
  }
  if (lower.includes('timeout') || lower.includes('abort') || lower.includes('مهلة')) {
    return {
      title: 'استغرق الاتصال وقتاً أطول من المعتاد',
      description: 'خادم الحجوزات بطيء مؤقتاً. ستستمر البيانات المحفوظة بالعمل حتى يعود الاتصال.',
      technical: raw,
    };
  }
  if (lower.includes('network') || lower.includes('unreachable') || lower.includes('تعذر الوصول')) {
    return {
      title: 'تعذّر الاتصال بمصدر الحجوزات مؤقتاً',
      description: 'تحقق من حالة الشبكة أو حاول الاختبار مرة أخرى بعد دقيقة.',
      technical: raw,
    };
  }
  if (lower.includes('mismatch') || lower.includes('اختلاف') || lower.includes('غائب')) {
    return {
      title: 'يوجد فرق في عدد الحجوزات مع المصدر',
      description: 'لم يُحذف أي حجز محلي. راجع قائمة المطابقة للتحقق من السجل غير الظاهر.',
      technical: raw,
    };
  }
  return {
    title: 'تعذّر إتمام العملية',
    description: raw,
    technical: raw,
  };
}

/**
 * Returns a natural Arabic greeting based on the current hour in the active timezone.
 */
export function getArabicGreeting(date: Date, timeZone = 'Asia/Riyadh'): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'أهلاً بك';
  const tz = resolveSafeTimeZone(timeZone);
  const hourStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    hour12: false,
  }).format(date);
  const hour = Number(hourStr);
  if (hour >= 5 && hour < 12) return 'صباح الخير';
  if (hour >= 12 && hour < 17) return 'مساء الخير';
  return 'أهلاً بك';
}

/**
 * Returns a readable Arabic date string e.g. "الأربعاء، 30 ديسمبر 2026".
 */
export function formatArabicFullDate(date: Date, timeZone = 'Asia/Riyadh'): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '—';
  const tz = resolveSafeTimeZone(timeZone);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    calendar: 'gregory',
    numberingSystem: 'latn',
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/**
 * Converts a Date into a YYYY-MM-DD key inside the requested IANA timezone.
 * Returns '' for invalid dates so callers never hit RangeError: Invalid time value.
 */
export function toZonedDateKey(date: Date, timeZone = 'Asia/Riyadh'): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const tz = resolveSafeTimeZone(timeZone);
  const { year, month, day } = getZonedDateParts(date, tz);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function buildCalendarMonthDays(
  year: number,
  monthIndex: number, // 0..11
  weekStartDay: 0 | 1 | 6 = 0,
): Array<{ dateKey: string; day: number; inMonth: boolean }> {
  const firstOfMonth = new Date(Date.UTC(year, monthIndex, 1, 12, 0, 0));
  const firstWeekday = firstOfMonth.getUTCDay();
  const leadingOffset = (firstWeekday - weekStartDay + 7) % 7;

  const grid: Array<{ dateKey: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(Date.UTC(year, monthIndex, 1 - leadingOffset + i, 12, 0, 0));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const day = d.getUTCDate();
    grid.push({
      dateKey: `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      day,
      inMonth: m === monthIndex,
    });
  }
  return grid;
}

export function buildCalendarWeekDays(
  anchorDateKey: string,
  weekStartDay: 0 | 1 | 6 = 0,
): Array<{ dateKey: string; day: number; weekdayLabel: string }> {
  const [y, m, d] = anchorDateKey.split('-').map(Number);
  const anchor = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  const wk = anchor.getUTCDay();
  const diff = (wk - weekStartDay + 7) % 7;
  const start = new Date(anchor.getTime() - diff * 86400000);
  const fmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });

  return Array.from({ length: 7 }, (_, i) => {
    const cur = new Date(start.getTime() + i * 86400000);
    const cy = cur.getUTCFullYear();
    const cm = cur.getUTCMonth() + 1;
    const cd = cur.getUTCDate();
    return {
      dateKey: `${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`,
      day: cd,
      weekdayLabel: fmt.format(cur),
    };
  });
}

export const DESIGN_TOKENS = {
  accentPresets: [
    { name: 'أحمر TOP GUN', value: '#df2531' },
    { name: 'أزرق عمليات', value: '#2563eb' },
    { name: 'زمردي هادئ', value: '#059669' },
    { name: 'كهرماني', value: '#d97706' },
  ],
} as const;
