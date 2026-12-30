import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  Car,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  CreditCard,
  History,
  PhoneCall,
  RefreshCw,
  Tag,
  User,
  X,
} from 'lucide-react';
import type { Booking, BookingEvent, Customer, SystemNotification, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import {
  type BookingCopyScope,
  copyTextToClipboard,
  formatBookingCopyText,
  getExtensionSummary,
  getOperationalStatusLabel,
} from '../lib/bookingCopy';
import {
  BOOKING_STATUS_LABELS,
  EXECUTION_STATUS_LABELS,
  EXTENSION_STATUS_LABELS,
  isDropoffOverdue,
  isPickupOverdue,
} from '../lib/bookingRules';
import { formatCallNumber } from '../lib/phone';
import {
  formatCurrencyEn,
  formatDualZonedTimes,
  formatEnglishDuration,
  formatZonedDateTimeWithCity,
  getTimezoneCityLabel,
} from '../lib/time';

type AccordionKey =
  | 'customer'
  | 'vehicle'
  | 'timeline'
  | 'extensions'
  | 'financial'
  | 'discounts'
  | 'activity';

const COPY_MENU_OPTIONS: Array<{ scope: BookingCopyScope; label: string; hint: string }> = [
  { scope: 'supportSummary', label: 'نسخ ملخص سريع', hint: 'ملخص تشغيلي موجز للحجز' },
  { scope: 'full', label: 'نسخ الحجز كامل', hint: 'جميع بيانات TOP GUN' },
  { scope: 'bookingNumber', label: 'نسخ رقم الحجز', hint: 'الرقم المرجعي فقط' },
  { scope: 'customer', label: 'نسخ بيانات العميل', hint: 'الاسم، الجوال، الهوية، البريد' },
  { scope: 'vehicle', label: 'نسخ بيانات السيارة', hint: 'النوع، الموديل، اللوحة، الفرع' },
  { scope: 'schedule', label: 'نسخ المواعيد', hint: 'الاستلام والتسليم بالتوقيتين' },
  { scope: 'financial', label: 'نسخ التفاصيل المالية', hint: 'الإجمالي، المدفوع، المتبقي' },
  { scope: 'extensions', label: 'نسخ التمديدات', hint: 'عدد ومرات ومدة التمديد' },
];

const PAYMENT_STATUS_LABEL: Record<string, { text: string; tone: string }> = {
  paid: { text: 'مدفوع', tone: 'text-emerald-600 dark:text-emerald-400' },
  partial: { text: 'مدفوع جزئياً', tone: 'text-amber-600 dark:text-amber-400' },
  unpaid: { text: 'غير مدفوع', tone: 'text-[#df2531]' },
  refunded: { text: 'مسترد', tone: 'text-sky-600 dark:text-sky-400' },
};

const EXT_RECORD_STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  confirmed: { text: 'مؤكد', cls: 'text-emerald-600 dark:text-emerald-400' },
  local_recorded: { text: 'مسجل محلياً', cls: 'text-sky-600 dark:text-sky-400' },
  pending: { text: 'معلق', cls: 'text-amber-600 dark:text-amber-400' },
  rejected: { text: 'مرفوض', cls: 'text-[#df2531]' },
};

function fmtMoney(amount: number | undefined, currency?: string): string {
  if (amount === undefined || Number.isNaN(amount)) return 'غير متوفر';
  return formatCurrencyEn(amount, currency);
}

function DetailRow({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] py-2 text-xs last:border-b-0">
      <span className="shrink-0 text-slate-500 dark:text-[#9298A5]">{label}</span>
      <span className={`min-w-0 text-left font-medium text-slate-900 dark:text-[#F5F5F5] ${mono ? 'font-mono tabular-nums' : ''}`}>
        {value}
      </span>
    </div>
  );
}

function AccordionSection({
  title,
  icon,
  meta,
  open,
  onToggle,
  children,
}: {
  title: string;
  icon: ReactNode;
  meta?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="glass-card overflow-hidden rounded-2xl">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-right transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-[var(--border-glass)] bg-black/[0.03] text-slate-600 dark:bg-white/[0.05] dark:text-[#9298A5]">
            {icon}
          </span>
          <span className="truncate text-xs font-bold text-slate-900 dark:text-[#F5F5F5]">{title}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {meta && <span className="tabular-nums text-[11px] font-medium text-slate-500 dark:text-[#9298A5]">{meta}</span>}
          <ChevronDown
            className={`h-4 w-4 text-slate-400 transition-transform duration-200 dark:text-[#9298A5] ${
              open ? 'rotate-180 text-[#df2531]' : ''
            }`}
          />
        </div>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="border-t border-[var(--border-subtle)] px-4 py-3">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

interface BookingDetailDrawerProps {
  bookingId: string | null;
  onClose: () => void;
  settings: SystemSettings;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  onOpenCustomer: (customerId: string) => void;
  onOpenSyncLogs: () => void;
  onBookingUpdated: () => void;
}

export function BookingDetailDrawer({
  bookingId,
  onClose,
  settings,
  onToast,
  onOpenCustomer,
  onOpenSyncLogs,
  onBookingUpdated,
}: BookingDetailDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [events, setEvents] = useState<BookingEvent[]>([]);
  const [notifications, setNotifications] = useState<SystemNotification[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [extendHours, setExtendHours] = useState(24);
  const [showExtendBox, setShowExtendBox] = useState(false);
  const [copyMenuOpen, setCopyMenuOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Record<AccordionKey, boolean>>({
    customer: false,
    vehicle: false,
    timeline: false,
    extensions: false,
    financial: false,
    discounts: false,
    activity: false,
  });
  const copyMenuRef = useRef<HTMLDivElement | null>(null);

  const tz = settings.schedule.primaryTimezone;
  const secondaryTz = tz === 'Asia/Riyadh' ? 'Africa/Cairo' : 'Asia/Riyadh';
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '12h';

  const toggleSection = (key: AccordionKey) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  useEffect(() => {
    if (!copyMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (copyMenuRef.current && !copyMenuRef.current.contains(e.target as Node)) {
        setCopyMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [copyMenuOpen]);

  useEffect(() => {
    if (!bookingId) {
      setBooking(null);
      setCopyMenuOpen(false);
      return;
    }
    setShowExtendBox(false);
    setCopyMenuOpen(false);
    setOpenSections({
      customer: false,
      vehicle: false,
      timeline: false,
      extensions: false,
      financial: false,
      discounts: false,
      activity: false,
    });
    let cancelled = false;
    setLoading(true);
    apiRequest<{
      booking: Booking;
      events: BookingEvent[];
      notifications: SystemNotification[];
      customer: Customer | null;
    }>(`/api/bookings/${encodeURIComponent(bookingId)}`)
      .then((res) => {
        if (cancelled) return;
        setBooking(res.booking);
        setEvents(res.events);
        setNotifications(res.notifications);
        setCustomer(res.customer);
      })
      .catch((err: Error) => {
        if (!cancelled) onToast(err.message, 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookingId, onToast]);

  const copyText = async (text: string, label: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      onToast(`تم نسخ ${label}`, 'success');
    } else {
      onToast('تعذّر النسخ التلقائي — يمكنك التحديد يدوياً', 'info');
    }
  };

  const patchBooking = async (payload: Record<string, unknown>, successMsg: string) => {
    if (!booking) return;
    setSaving(true);
    try {
      const res = await apiRequest<{ booking: Booking }>(`/api/bookings/${booking.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setBooking(res.booking);
      onToast(successMsg, 'success');
      onBookingUpdated();
      const detail = await apiRequest<{
        booking: Booking;
        events: BookingEvent[];
        notifications: SystemNotification[];
        customer: Customer | null;
      }>(`/api/bookings/${booking.id}`);
      setEvents(detail.events);
      setNotifications(detail.notifications);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحديث الحجز', 'error');
    } finally {
      setSaving(false);
    }
  };

  const now = new Date();
  const callInfo = booking ? formatCallNumber(booking.customerPhone, settings.calling) : null;
  const overduePickup = booking ? isPickupOverdue(booking, now) : false;
  const overdueDropoff = booking ? isDropoffOverdue(booking, now) : false;
  const opStatus = booking ? getOperationalStatusLabel(booking, now) : null;
  const extSummary = booking ? getExtensionSummary(booking) : null;
  const currency = booking?.payment?.currency;

  const remainingAmount =
    booking?.payment?.remainingAmount !== undefined
      ? booking.payment.remainingAmount
      : booking?.payment?.totalAmount !== undefined && booking?.payment?.paidAmount !== undefined
        ? Math.max(0, booking.payment.totalAmount - booking.payment.paidAmount)
        : undefined;

  const paymentMeta = booking?.payment?.paymentStatus
    ? PAYMENT_STATUS_LABEL[booking.payment.paymentStatus]
    : undefined;

  const isTerminal =
    booking?.bookingStatus === 'cancelled' ||
    booking?.bookingStatus === 'rejected' ||
    booking?.bookingStatus === 'completed';

  const vehicleName = booking
    ? [booking.vehicle?.make, booking.vehicle?.model].filter(Boolean).join(' ') || 'غير محدد'
    : '';

  const statusToneClass =
    opStatus?.tone === 'urgent'
      ? 'text-[#df2531] bg-[#df2531]/12 border-[#df2531]/30'
      : opStatus?.tone === 'warning'
        ? 'text-amber-600 dark:text-amber-400 bg-amber-500/12 border-amber-500/25'
        : opStatus?.tone === 'info'
          ? 'text-sky-600 dark:text-sky-400 bg-sky-500/12 border-sky-500/25'
          : opStatus?.tone === 'success'
            ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/12 border-emerald-500/25'
            : 'text-slate-700 dark:text-zinc-300 bg-black/[0.04] dark:bg-white/[0.06] border-[var(--border-glass)]';

  return (
    <AnimatePresence>
      {bookingId && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="تفاصيل الحجز"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 bg-black/55 backdrop-blur-[4px]"
            onClick={onClose}
            aria-hidden="true"
          />

          <motion.aside
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="glass-panel-strong relative z-10 flex h-full w-full max-w-xl flex-col border-r border-[var(--border-glass)] shadow-2xl lg:max-w-[600px]"
          >
            {/* Compact Sticky Liquid Glass Header */}
            <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-white/55 px-5 py-4 backdrop-blur-xl dark:bg-[#0c0f16]/70">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      dir="ltr"
                      className="font-mono text-lg font-bold tracking-tight tabular-nums text-slate-950 dark:text-[#F5F5F5]"
                    >
                      {booking ? `#${booking.bookingNumber}` : 'Loading...'}
                    </h2>
                    {booking && opStatus && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${statusToneClass}`}
                      >
                        {opStatus.label}
                      </span>
                    )}
                  </div>
                  {booking && (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-[#9298A5]">
                      <span>API Status:</span>
                      <span dir="ltr" className="font-mono font-semibold text-slate-700 dark:text-zinc-300">
                        {booking.rawStatus ?? booking.bookingStatus}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{BOOKING_STATUS_LABELS[booking.bookingStatus]}</span>
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {booking && (
                    <div ref={copyMenuRef} className="relative flex items-center">
                      <button
                        type="button"
                        onClick={() =>
                          copyText(
                            formatBookingCopyText(booking, 'supportSummary', settings, now),
                            'ملخص الحجز',
                          )
                        }
                        title="نسخ ملخص الحجز"
                        className="glass-btn inline-flex h-8 items-center gap-1.5 rounded-r-xl rounded-l-none border-l-0 px-2.5 text-[11px] font-semibold text-slate-800 whitespace-nowrap dark:text-[#F5F5F5]"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>نسخ</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCopyMenuOpen((v) => !v)}
                        aria-label="خيارات النسخ"
                        className="glass-btn inline-flex h-8 w-7 items-center justify-center rounded-l-xl rounded-r-none text-slate-600 dark:text-[#9298A5]"
                      >
                        <ChevronDown className="h-3.5 w-3.5" />
                      </button>
                      <AnimatePresence>
                        {copyMenuOpen && (
                          <motion.div
                            initial={{ opacity: 0, y: 6, scale: 0.98 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 4, scale: 0.98 }}
                            transition={{ duration: 0.14 }}
                            className="glass-popover absolute left-0 top-10 z-30 w-64 overflow-hidden rounded-2xl p-1.5"
                          >
                            {COPY_MENU_OPTIONS.map((opt) => (
                              <button
                                key={opt.scope}
                                type="button"
                                onClick={() => {
                                  setCopyMenuOpen(false);
                                  copyText(
                                    formatBookingCopyText(booking, opt.scope, settings, now),
                                    opt.label,
                                  );
                                }}
                                className="flex w-full flex-col rounded-xl px-3 py-2 text-right transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                              >
                                <span className="text-xs font-semibold text-slate-900 dark:text-[#F5F5F5]">
                                  {opt.label}
                                </span>
                                <span className="text-[11px] text-slate-500 dark:text-[#9298A5]">
                                  {opt.hint}
                                </span>
                              </button>
                            ))}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  )}

                  {booking && callInfo?.dialString && (
                    <a
                      href={`tel:${callInfo.dialString}`}
                      className="glass-btn-primary inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-[11px] font-semibold whitespace-nowrap"
                    >
                      <PhoneCall className="h-3.5 w-3.5" />
                      <span>اتصال</span>
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="إغلاق التفاصيل"
                    className="glass-btn inline-flex h-8 w-8 items-center justify-center rounded-xl text-slate-600 dark:text-[#9298A5]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </header>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4">
              {loading ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className="glass-card h-24 animate-pulse rounded-2xl" />
                    ))}
                  </div>
                  <div className="space-y-2 pt-2">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div key={i} className="glass-card h-12 animate-pulse rounded-2xl" />
                    ))}
                  </div>
                </div>
              ) : !booking ? (
                <div className="glass-card flex h-48 flex-col items-center justify-center rounded-2xl text-center">
                  <p className="text-sm font-semibold text-slate-700 dark:text-zinc-300">لم يتم العثور على الحجز</p>
                  <button type="button" onClick={onClose} className="glass-btn mt-3 rounded-xl px-4 py-1.5 text-xs">
                    إغلاق
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Alert Banner — only shown when action/attention is genuinely required */}
                  {(overduePickup || overdueDropoff || booking.dataIntegrityIssue || booking.missingFromSourceAt) && (
                    <div className="glass-panel-urgent flex items-start gap-3 rounded-2xl p-3.5 text-xs">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#df2531]" />
                      <div className="space-y-1 text-slate-900 dark:text-[#F5F5F5]">
                        {overduePickup && (
                          <p className="font-semibold">
                            استلام متأخر منذ{' '}
                            <span dir="ltr" className="font-mono tabular-nums text-[#df2531]">
                              {formatEnglishDuration(now.getTime() - new Date(booking.pickupAt).getTime())}
                            </span>
                          </p>
                        )}
                        {overdueDropoff && (
                          <p className="font-semibold">
                            تسليم متأخر منذ{' '}
                            <span dir="ltr" className="font-mono tabular-nums text-[#df2531]">
                              {formatEnglishDuration(now.getTime() - new Date(booking.dropoffAt).getTime())}
                            </span>
                          </p>
                        )}
                        {booking.dataIntegrityIssue && (
                          <p className="text-amber-600 dark:text-amber-400">{booking.dataIntegrityIssue}</p>
                        )}
                        {booking.missingFromSourceAt && (
                          <p className="text-slate-600 dark:text-[#9298A5]">
                            غائب مؤقتاً عن آخر مزامنة — محفوظ محلياً بأمان.
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {/* MANDATORY 6-CARD CONCISE SUMMARY GRID */}
                  <section aria-label="ملخص الحجز الأساسي" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {/* 1. Customer */}
                    <div className="glass-card rounded-2xl p-3.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-[#9298A5]">
                        <User className="h-3.5 w-3.5 text-[#df2531]" />
                        <span>العميل</span>
                      </div>
                      <p className="mt-1.5 truncate text-sm font-bold text-slate-950 dark:text-[#F5F5F5]">
                        {booking.customerName}
                      </p>
                      <p dir="ltr" className="mt-0.5 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-[#9298A5]">
                        {booking.customerPhone || '—'}
                      </p>
                    </div>

                    {/* 2. Vehicle */}
                    <div className="glass-card rounded-2xl p-3.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-[#9298A5]">
                        <Car className="h-3.5 w-3.5 text-sky-500" />
                        <span>السيارة</span>
                      </div>
                      <p className="mt-1.5 truncate text-sm font-bold text-slate-950 dark:text-[#F5F5F5]">
                        {vehicleName}
                        {booking.vehicle?.year ? (
                          <span className="mr-1.5 font-mono text-xs font-medium tabular-nums text-slate-500 dark:text-[#9298A5]">
                            {booking.vehicle.year}
                          </span>
                        ) : null}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-600 dark:text-[#9298A5]">
                        {booking.vehicle?.companyName || booking.vehicle?.branch || 'غير محدد'}
                      </p>
                    </div>

                    {/* 3. Pickup */}
                    <div className="glass-card rounded-2xl p-3.5">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-[#9298A5]">
                        <span className="inline-flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-emerald-500" />
                          <span>الاستلام</span>
                        </span>
                        <span className="font-mono text-[10px]">{getTimezoneCityLabel(tz)}</span>
                      </div>
                      <p dir="ltr" className="mt-1.5 text-right font-mono text-xs font-bold tabular-nums text-slate-950 dark:text-[#F5F5F5]">
                        {formatZonedDateTimeWithCity(booking.pickupAt, tz, clockFormat)}
                      </p>
                      {tzDisplay === 'both' && (
                        <p dir="ltr" className="mt-0.5 text-right font-mono text-[11px] tabular-nums text-slate-500 dark:text-[#9298A5]">
                          {formatZonedDateTimeWithCity(booking.pickupAt, secondaryTz, clockFormat)}
                        </p>
                      )}
                    </div>

                    {/* 4. Return */}
                    <div className={`glass-card rounded-2xl p-3.5 ${overdueDropoff ? 'border-[#df2531]/40' : ''}`}>
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-[#9298A5]">
                        <span className="inline-flex items-center gap-1.5">
                          <CalendarClock className={`h-3.5 w-3.5 ${overdueDropoff ? 'text-[#df2531]' : 'text-amber-500'}`} />
                          <span>التسليم الحالي</span>
                        </span>
                        <span className="font-mono text-[10px]">{getTimezoneCityLabel(tz)}</span>
                      </div>
                      <p
                        dir="ltr"
                        className={`mt-1.5 text-right font-mono text-xs font-bold tabular-nums ${
                          overdueDropoff ? 'text-[#df2531]' : 'text-slate-950 dark:text-[#F5F5F5]'
                        }`}
                      >
                        {formatZonedDateTimeWithCity(booking.dropoffAt, tz, clockFormat)}
                      </p>
                      {extSummary && extSummary.confirmedCount > 0 ? (
                        <p className="mt-0.5 text-[11px] text-sky-600 dark:text-sky-400">
                          ممدّد ({extSummary.totalHours > 0 ? `${extSummary.totalHours}h` : extSummary.confirmedCount})
                        </p>
                      ) : tzDisplay === 'both' ? (
                        <p dir="ltr" className="mt-0.5 text-right font-mono text-[11px] tabular-nums text-slate-500 dark:text-[#9298A5]">
                          {formatZonedDateTimeWithCity(booking.dropoffAt, secondaryTz, clockFormat)}
                        </p>
                      ) : null}
                    </div>

                    {/* 5. Financial Summary */}
                    <div className="glass-card rounded-2xl p-3.5">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-[#9298A5]">
                        <span className="inline-flex items-center gap-1.5">
                          <CreditCard className="h-3.5 w-3.5 text-emerald-500" />
                          <span>الإجمالي المالي</span>
                        </span>
                        {paymentMeta && <span className={`font-bold ${paymentMeta.tone}`}>{paymentMeta.text}</span>}
                      </div>
                      <p dir="ltr" className="mt-1.5 text-right font-mono text-base font-bold tabular-nums text-slate-950 dark:text-[#F5F5F5]">
                        {booking.payment?.totalAmount !== undefined
                          ? formatCurrencyEn(booking.payment.totalAmount, currency)
                          : 'غير متوفر'}
                      </p>
                      {remainingAmount !== undefined && remainingAmount > 0 && (
                        <p className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">
                          المتبقي:{' '}
                          <span dir="ltr" className="font-mono font-semibold tabular-nums">
                            {formatCurrencyEn(remainingAmount, currency)}
                          </span>
                        </p>
                      )}
                    </div>

                    {/* 6. Extensions */}
                    <div className="glass-card rounded-2xl p-3.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-[#9298A5]">
                        <RefreshCw className="h-3.5 w-3.5 text-sky-500" />
                        <span>التمديدات</span>
                      </div>
                      <p className="mt-1.5 font-mono text-base font-bold tabular-nums text-slate-950 dark:text-[#F5F5F5]">
                        {extSummary?.count ?? 0}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-600 dark:text-[#9298A5]">
                        {extSummary && extSummary.confirmedCount > 0
                          ? `مؤكد: ${extSummary.confirmedCount}${extSummary.totalHours > 0 ? ` · ${extSummary.totalHours}h` : ''}`
                          : 'لا توجد تمديدات مؤكدة'}
                        {extSummary && extSummary.pendingCount > 0 && (
                          <span className="mr-1.5 text-amber-600 dark:text-amber-400">
                            · معلق: {extSummary.pendingCount}
                          </span>
                        )}
                      </p>
                    </div>
                  </section>

                  {/* Quick Operational Actions (only when booking is not terminal) */}
                  {!isTerminal && (
                    <section className="flex flex-wrap items-center gap-2">
                      {booking.pickupExecutionStatus !== 'completed' && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => patchBooking({ pickupExecutionStatus: 'completed' }, 'تم تأكيد تنفيذ الاستلام')}
                          className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-emerald-700 disabled:opacity-50 dark:text-emerald-400"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>تأكيد الاستلام</span>
                        </button>
                      )}
                      {booking.dropoffExecutionStatus !== 'completed' && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            patchBooking(
                              { dropoffExecutionStatus: 'completed', bookingStatus: 'completed' },
                              'تم تأكيد التسليم وإغلاق الحجز',
                            )
                          }
                          className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 disabled:opacity-50 dark:text-[#F5F5F5]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>تأكيد التسليم</span>
                        </button>
                      )}
                      {booking.bookingStatus === 'pending' && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => patchBooking({ bookingStatus: 'confirmed' }, 'تم اعتماد الحجز')}
                          className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-sky-700 disabled:opacity-50 dark:text-sky-400"
                        >
                          <span>اعتماد الحجز</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowExtendBox((v) => !v)}
                        className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 dark:text-zinc-300"
                      >
                        <CalendarClock className="h-3.5 w-3.5" />
                        <span>تسجيل تمديد</span>
                      </button>
                    </section>
                  )}

                  {/* Inline Extension Recorder */}
                  <AnimatePresence>
                    {showExtendBox && !isTerminal && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden"
                      >
                        <div className="glass-card flex flex-wrap items-center gap-2 rounded-2xl p-3">
                          <label htmlFor="extend-hours" className="text-xs font-medium text-slate-600 dark:text-[#9298A5]">
                            مدة التمديد (ساعات):
                          </label>
                          <input
                            id="extend-hours"
                            type="number"
                            min={1}
                            max={720}
                            value={extendHours}
                            onChange={(e) => setExtendHours(Math.max(1, Number(e.target.value) || 24))}
                            className="glass-input w-24 rounded-xl px-3 py-1.5 text-center font-mono text-xs tabular-nums text-slate-900 dark:text-[#F5F5F5]"
                          />
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => {
                              patchBooking({ extendHours }, `تم تمديد الحجز ${extendHours} ساعة`);
                              setShowExtendBox(false);
                            }}
                            className="glass-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                          >
                            حفظ التمديد
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* 7 COLLAPSIBLE SECONDARY ACCORDIONS (ALL COLLAPSED BY DEFAULT) */}
                  <section aria-label="التفاصيل الإضافية" className="space-y-2 pt-1">
                    {/* 1. Customer Details */}
                    <AccordionSection
                      title="بيانات العميل"
                      icon={<User className="h-3.5 w-3.5" />}
                      meta={booking.customerNationalId ? 'Complete' : undefined}
                      open={openSections.customer}
                      onToggle={() => toggleSection('customer')}
                    >
                      <DetailRow label="الاسم الكامل" value={booking.customerName} />
                      <DetailRow label="رقم الجوال" value={booking.customerPhone || 'غير متوفر'} mono />
                      {callInfo?.dialString && (
                        <DetailRow label="رقم الاتصال المباشر" value={callInfo.dialString} mono />
                      )}
                      <DetailRow label="رقم الهوية" value={booking.customerNationalId || 'غير متوفر'} mono />
                      <DetailRow label="البريد الإلكتروني" value={booking.customerEmail || 'غير متوفر'} mono />
                      {customer && (
                        <div className="pt-3">
                          <button
                            type="button"
                            onClick={() => onOpenCustomer(customer.id)}
                            className="glass-btn w-full rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-[#F5F5F5]"
                          >
                            فتح ملف العميل الكامل
                          </button>
                        </div>
                      )}
                    </AccordionSection>

                    {/* 2. Vehicle Details */}
                    <AccordionSection
                      title="بيانات السيارة والموقع"
                      icon={<Car className="h-3.5 w-3.5" />}
                      meta={booking.vehicle?.plateNumber || undefined}
                      open={openSections.vehicle}
                      onToggle={() => toggleSection('vehicle')}
                    >
                      <DetailRow label="السيارة" value={vehicleName} />
                      <DetailRow label="الموديل" value={booking.vehicle?.year ?? 'غير متوفر'} mono />
                      <DetailRow label="رقم اللوحة" value={booking.vehicle?.plateNumber || 'غير متوفر'} mono />
                      <DetailRow label="الفئة" value={booking.vehicle?.category || 'غير متوفر'} />
                      <DetailRow label="شركة التأجير" value={booking.vehicle?.companyName || 'غير متوفر'} />
                      <DetailRow label="الفرع" value={booking.vehicle?.branch || 'غير متوفر'} />
                      <DetailRow label="موقع الاستلام" value={booking.pickupLocation || 'غير متوفر'} />
                      <DetailRow label="موقع التسليم" value={booking.returnLocation || 'غير متوفر'} />
                    </AccordionSection>

                    {/* 3. Booking Timeline */}
                    <AccordionSection
                      title="الجدول الزمني للحجز"
                      icon={<Clock className="h-3.5 w-3.5" />}
                      meta={getTimezoneCityLabel(tz)}
                      open={openSections.timeline}
                      onToggle={() => toggleSection('timeline')}
                    >
                      <DetailRow
                        label="تاريخ الإنشاء"
                        value={formatZonedDateTimeWithCity(booking.createdAt, tz, clockFormat)}
                        mono
                      />
                      <DetailRow
                        label="الاستلام"
                        value={
                          <div className="space-y-0.5">
                            {formatDualZonedTimes(booking.pickupAt, tzDisplay, clockFormat).map((t) => (
                              <div key={t.timeZone} dir="ltr">
                                {t.formatted} — {t.label}
                              </div>
                            ))}
                          </div>
                        }
                        mono
                      />
                      <DetailRow
                        label="التسليم الأصلي"
                        value={formatZonedDateTimeWithCity(
                          booking.originalDropoffAt ?? booking.dropoffAt,
                          tz,
                          clockFormat,
                        )}
                        mono
                      />
                      <DetailRow
                        label="التسليم الحالي"
                        value={
                          <div className="space-y-0.5">
                            {formatDualZonedTimes(booking.dropoffAt, tzDisplay, clockFormat).map((t) => (
                              <div key={t.timeZone} dir="ltr">
                                {t.formatted} — {t.label}
                              </div>
                            ))}
                          </div>
                        }
                        mono
                      />
                      <DetailRow
                        label="حالة الاستلام / التسليم"
                        value={`${EXECUTION_STATUS_LABELS[booking.pickupExecutionStatus]} / ${EXECUTION_STATUS_LABELS[booking.dropoffExecutionStatus]}`}
                      />
                      <DetailRow
                        label="آخر تحديث من المصدر"
                        value={formatZonedDateTimeWithCity(booking.sourceUpdatedAt, tz, clockFormat)}
                        mono
                      />
                    </AccordionSection>

                    {/* 4. Extension History */}
                    <AccordionSection
                      title="سجل التمديدات"
                      icon={<RefreshCw className="h-3.5 w-3.5" />}
                      meta={`${extSummary?.count ?? 0}`}
                      open={openSections.extensions}
                      onToggle={() => toggleSection('extensions')}
                    >
                      <div className="mb-2 text-[11px] text-slate-500 dark:text-[#9298A5]">
                        الحالة: <span className="font-semibold text-slate-800 dark:text-zinc-200">{EXTENSION_STATUS_LABELS[booking.extensionStatus]}</span>
                      </div>
                      {booking.extensions && booking.extensions.length > 0 ? (
                        <div className="space-y-2">
                          {booking.extensions.map((ext) => {
                            const st = EXT_RECORD_STATUS_LABEL[ext.status] ?? {
                              text: ext.status,
                              cls: 'text-slate-500',
                            };
                            return (
                              <div
                                key={ext.id}
                                className="rounded-xl border border-[var(--border-subtle)] bg-black/[0.02] p-3 text-xs dark:bg-white/[0.025]"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className={`font-bold ${st.cls}`}>{st.text}</span>
                                  <span dir="ltr" className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-[#9298A5]">
                                    {ext.durationHours}h · {ext.source === 'rental_gate' ? 'API' : 'Local'}
                                  </span>
                                </div>
                                <div className="mt-2 space-y-1 font-mono text-[11px] tabular-nums text-slate-700 dark:text-zinc-300">
                                  <div dir="ltr" className="text-right">
                                    From: {formatZonedDateTimeWithCity(ext.previousDropoffAt, tz, clockFormat)}
                                  </div>
                                  <div dir="ltr" className="text-right">
                                    {ext.status === 'pending' ? 'Requested' : 'To'}:{' '}
                                    {formatZonedDateTimeWithCity(
                                      ext.requestedNewDropoffAt ?? ext.newDropoffAt,
                                      tz,
                                      clockFormat,
                                    )}
                                  </div>
                                  {ext.amount !== undefined && (
                                    <div dir="ltr" className="text-right text-slate-900 dark:text-[#F5F5F5]">
                                      Fee: {formatCurrencyEn(ext.amount, ext.currency ?? currency)}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-500 dark:text-[#9298A5]">
                          لا توجد سجلات تمديد مفصلة لهذا الحجز.
                        </p>
                      )}
                    </AccordionSection>

                    {/* 5. Financial Breakdown */}
                    <AccordionSection
                      title="التفاصيل المالية الكاملة"
                      icon={<CreditCard className="h-3.5 w-3.5" />}
                      meta={booking.payment?.totalAmount !== undefined ? formatCurrencyEn(booking.payment.totalAmount, currency) : undefined}
                      open={openSections.financial}
                      onToggle={() => toggleSection('financial')}
                    >
                      {booking.payment?.dailyRate !== undefined && (
                        <DetailRow label="السعر اليومي" value={fmtMoney(booking.payment.dailyRate, currency)} mono />
                      )}
                      {booking.payment?.rentalDays !== undefined && (
                        <DetailRow label="عدد الأيام" value={booking.payment.rentalDays} mono />
                      )}
                      <DetailRow label="القيمة الأساسية" value={fmtMoney(booking.payment?.baseAmount, currency)} mono />
                      {booking.payment?.insuranceAmount !== undefined && (
                        <DetailRow label="التأمين" value={fmtMoney(booking.payment.insuranceAmount, currency)} mono />
                      )}
                      {booking.payment?.addonAmount !== undefined && (
                        <DetailRow label="الإضافات" value={fmtMoney(booking.payment.addonAmount, currency)} mono />
                      )}
                      <DetailRow label="رسوم التمديد" value={fmtMoney(booking.payment?.extensionFee, currency)} mono />
                      {booking.payment?.adminFee !== undefined && (
                        <DetailRow label="الرسوم الإدارية" value={fmtMoney(booking.payment.adminFee, currency)} mono />
                      )}
                      {booking.payment?.otherCharges !== undefined && (
                        <DetailRow label="رسوم أخرى" value={fmtMoney(booking.payment.otherCharges, currency)} mono />
                      )}
                      <DetailRow label="الخصومات" value={fmtMoney(booking.discounts?.discountAmount ?? booking.payment?.discountAmount, currency)} mono />
                      <DetailRow label="الضرائب" value={fmtMoney(booking.payment?.taxAmount, currency)} mono />
                      <DetailRow label="الإجمالي" value={fmtMoney(booking.payment?.totalAmount, currency)} mono />
                      <DetailRow label="المدفوع" value={fmtMoney(booking.payment?.paidAmount, currency)} mono />
                      <DetailRow label="المتبقي" value={fmtMoney(remainingAmount, currency)} mono />
                      <DetailRow label="حالة الدفع" value={paymentMeta?.text ?? 'غير متوفر'} />
                      {booking.payment?.paymentMethod && (
                        <DetailRow label="طريقة الدفع" value={booking.payment.paymentMethod} />
                      )}
                    </AccordionSection>

                    {/* 6. Discounts & Points */}
                    <AccordionSection
                      title="الخصومات والنقاط"
                      icon={<Tag className="h-3.5 w-3.5" />}
                      meta={booking.discounts?.couponCode || undefined}
                      open={openSections.discounts}
                      onToggle={() => toggleSection('discounts')}
                    >
                      {booking.discounts ? (
                        <>
                          <DetailRow label="كود الخصم" value={booking.discounts.couponCode || 'غير متوفر'} mono />
                          <DetailRow
                            label="قيمة الخصم"
                            value={fmtMoney(booking.discounts.discountAmount, booking.discounts.currency ?? currency)}
                            mono
                          />
                          {booking.discounts.discountPercent !== undefined && (
                            <DetailRow label="نسبة الخصم" value={`${booking.discounts.discountPercent}%`} mono />
                          )}
                          {booking.discounts.offerName && (
                            <DetailRow label="اسم العرض" value={booking.discounts.offerName} />
                          )}
                          <DetailRow
                            label="النقاط المستخدمة"
                            value={
                              booking.discounts.pointsUsed !== undefined
                                ? booking.discounts.pointsUsed.toLocaleString('en-US')
                                : 'غير متوفر'
                            }
                            mono
                          />
                          {booking.discounts.pointsValue !== undefined && (
                            <DetailRow
                              label="قيمة النقاط"
                              value={fmtMoney(booking.discounts.pointsValue, booking.discounts.currency ?? currency)}
                              mono
                            />
                          )}
                          {booking.discounts.pointsBalanceBefore !== undefined && (
                            <DetailRow
                              label="رصيد النقاط قبل"
                              value={booking.discounts.pointsBalanceBefore.toLocaleString('en-US')}
                              mono
                            />
                          )}
                          {booking.discounts.pointsBalanceAfter !== undefined && (
                            <DetailRow
                              label="رصيد النقاط بعد"
                              value={booking.discounts.pointsBalanceAfter.toLocaleString('en-US')}
                              mono
                            />
                          )}
                          {booking.discounts.transactionRef && (
                            <DetailRow label="مرجع العملية" value={booking.discounts.transactionRef} mono />
                          )}
                        </>
                      ) : (
                        <p className="text-xs text-slate-500 dark:text-[#9298A5]">
                          لا توجد بيانات خصومات أو نقاط مرتبطة بهذا الحجز.
                        </p>
                      )}
                    </AccordionSection>

                    {/* 7. Activity History */}
                    <AccordionSection
                      title="سجل النشاط والتنبيهات"
                      icon={<History className="h-3.5 w-3.5" />}
                      meta={`${events.length + notifications.length}`}
                      open={openSections.activity}
                      onToggle={() => toggleSection('activity')}
                    >
                      {events.length === 0 && notifications.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-[#9298A5]">لا توجد أحداث مسجلة بعد.</p>
                      ) : (
                        <div className="space-y-2">
                          {events.slice(0, 12).map((ev) => (
                            <div
                              key={ev.id}
                              className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-2 text-xs last:border-b-0"
                            >
                              <div className="min-w-0">
                                <p className="font-medium text-slate-900 dark:text-[#F5F5F5]">{ev.summary}</p>
                                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-[#9298A5]">{ev.actor}</p>
                              </div>
                              <span dir="ltr" className="shrink-0 font-mono text-[10px] tabular-nums text-slate-500 dark:text-[#9298A5]">
                                {formatZonedDateTimeWithCity(ev.createdAt, tz, clockFormat)}
                              </span>
                            </div>
                          ))}
                          {notifications.length > 0 && (
                            <div className="pt-2">
                              <p className="mb-1.5 inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-[#9298A5]">
                                <Bell className="h-3 w-3" />
                                <span>التنبيهات المرتبطة ({notifications.length})</span>
                              </p>
                              {notifications.slice(0, 5).map((n) => (
                                <div key={n.id} className="py-1 text-xs text-slate-700 dark:text-zinc-300">
                                  {n.title}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Nested collapsible technical metadata (strictly hidden by default) */}
                      <details className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-black/[0.02] p-2.5 dark:bg-white/[0.02]">
                        <summary className="cursor-pointer text-[11px] font-semibold text-slate-500 dark:text-[#9298A5]">
                          بيانات فنية للمراجعة
                        </summary>
                        <div className="mt-2 space-y-1 text-[11px]">
                          <DetailRow label="Source ID" value={booking.sourceId} mono />
                          <DetailRow label="Raw API Status" value={booking.rawStatus ?? booking.bookingStatus} mono />
                          <DetailRow label="Fingerprint" value={booking.dataFingerprint.slice(0, 16)} mono />
                          <div className="flex flex-wrap gap-2 pt-2">
                            <button
                              type="button"
                              onClick={() => copyText(JSON.stringify(booking, null, 2), 'بيانات JSON')}
                              className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-zinc-300"
                            >
                              نسخ JSON
                            </button>
                            <button
                              type="button"
                              onClick={onOpenSyncLogs}
                              className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-zinc-300"
                            >
                              فتح سجل المزامنة
                            </button>
                          </div>
                        </div>
                      </details>
                    </AccordionSection>
                  </section>
                </div>
              )}
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
