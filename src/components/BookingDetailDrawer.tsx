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
  CANCELLATION_REASON_UNAVAILABLE,
  EXECUTION_STATUS_LABELS,
  EXTENSION_STATUS_LABELS,
  getBookingExtensionEligibility,
  getRawStatusLabelAr,
  isDropoffOverdue,
  isEffectivelyCompleted,
  isPickupOverdue,
  REJECTION_REASON_UNAVAILABLE,
  resolveOperationalClassification,
} from '../lib/bookingRules';
import { upsertSingleBookingInCache } from '../lib/browserCache';
import { formatCallNumber } from '../lib/phone';
import {
  formatCurrencyEn,
  formatDualZonedTimes,
  formatEnglishDuration,
  formatZonedDateTimeWithCity,
  getTimezoneCityLabel,
} from '../lib/time';
import { ExtendBookingModal, type ExtendBookingResult } from './ExtendBookingModal';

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
  confirmed: { text: 'مؤكد رسمياً', cls: 'text-emerald-600 dark:text-emerald-400' },
  local_recorded: { text: 'مسجل محلياً', cls: 'text-sky-600 dark:text-sky-400' },
  pending: { text: 'معلق بانتظار التأكيد الرسمي', cls: 'text-amber-600 dark:text-amber-400' },
  rejected: { text: 'مرفوض', cls: 'text-[#df2531]' },
  failed: { text: 'فشل', cls: 'text-[#df2531]' },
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
  initialBooking?: Booking | null;
  onClose: () => void;
  settings: SystemSettings;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  onOpenCustomer: (customerId: string) => void;
  onOpenSyncLogs: () => void;
  onBookingUpdated: (updated?: Booking) => void;
}

export function BookingDetailDrawer({
  bookingId,
  initialBooking,
  onClose,
  settings,
  onToast,
  onOpenCustomer,
  onOpenSyncLogs,
  onBookingUpdated,
}: BookingDetailDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [booking, setBooking] = useState<Booking | null>(initialBooking ?? null);
  const [events, setEvents] = useState<BookingEvent[]>([]);
  const [notifications, setNotifications] = useState<SystemNotification[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [extendModalOpen, setExtendModalOpen] = useState(false);
  const [resolvingExtId, setResolvingExtId] = useState<string | null>(null);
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
      setExtendModalOpen(false);
      setCopyMenuOpen(false);
      return;
    }
    setExtendModalOpen(false);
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

    // Show cached preview IMMEDIATELY (0ms) when available so drawer never stalls on a blank skeleton
    const hasMatchingPreview =
      initialBooking && (initialBooking.id === bookingId || initialBooking.bookingNumber === bookingId);
    if (hasMatchingPreview) {
      setBooking(initialBooking);
      setLoading(false);
    } else {
      setBooking(null);
      setLoading(true);
    }

    const controller = new AbortController();
    apiRequest<{
      booking: Booking;
      events: BookingEvent[];
      notifications: SystemNotification[];
      customer: Customer | null;
    }>(`/api/bookings/${encodeURIComponent(bookingId)}`, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.booking) setBooking(res.booking);
        setEvents(Array.isArray(res.events) ? res.events : []);
        setNotifications(Array.isArray(res.notifications) ? res.notifications : []);
        setCustomer(res.customer ?? null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        if (!hasMatchingPreview && err instanceof Error) {
          onToast(err.message, 'error');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [bookingId, onToast]); // eslint-disable-line react-hooks/exhaustive-deps

  const copyText = async (text: string, label: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      onToast(`تم نسخ ${label}`, 'success');
    } else {
      onToast('تعذّر النسخ التلقائي — يمكنك التحديد يدوياً', 'info');
    }
  };

  const patchBooking = async (payload: Record<string, unknown>, successMsg: string) => {
    if (!booking || saving) return;
    setSaving(true);
    try {
      const res = await apiRequest<{
        booking: Booking;
        events?: BookingEvent[];
        notifications?: SystemNotification[];
        customer?: Customer | null;
      }>(`/api/bookings/${booking.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setBooking(res.booking);
      if (res.events) setEvents(res.events);
      if (res.notifications) setNotifications(res.notifications);
      if (res.customer !== undefined) setCustomer(res.customer);
      await upsertSingleBookingInCache(res.booking);
      onToast(successMsg, 'success');
      onBookingUpdated(res.booking);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحديث الحجز', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExtensionSuccess = (result: ExtendBookingResult) => {
    setBooking(result.booking);
    setEvents(result.events);
    setNotifications(result.notifications);
    setCustomer(result.customer);
    setOpenSections((prev) => ({ ...prev, extensions: true }));
    onBookingUpdated(result.booking);
  };

  const handleResolveExtension = async (extensionId: string, action: 'confirm' | 'reject') => {
    if (!booking || resolvingExtId) return;
    setResolvingExtId(extensionId);
    try {
      const res = await apiRequest<{
        ok: boolean;
        booking: Booking;
        events: BookingEvent[];
        notifications: SystemNotification[];
        customer: Customer | null;
      }>(`/api/bookings/${encodeURIComponent(booking.id)}/extensions/${encodeURIComponent(extensionId)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setBooking(res.booking);
      setEvents(res.events);
      setNotifications(res.notifications);
      setCustomer(res.customer);
      await upsertSingleBookingInCache(res.booking);
      onToast(
        action === 'confirm'
          ? 'تم تأكيد التمديد رسمياً وإعادة حساب حالة التأخر'
          : 'تم رفض طلب التمديد وبقي الموعد الرسمي دون تغيير',
        action === 'confirm' ? 'success' : 'info',
      );
      onBookingUpdated(res.booking);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحديث حالة طلب التمديد', 'error');
    } finally {
      setResolvingExtId(null);
    }
  };

  const now = new Date();
  const callInfo = booking ? formatCallNumber(booking.customerPhone, settings.calling) : null;
  const overduePickup = booking ? isPickupOverdue(booking, now) : false;
  const overdueDropoff = booking ? isDropoffOverdue(booking, now) : false;
  const extEligibility = booking ? getBookingExtensionEligibility(booking, now) : null;
  const opStatus = booking ? getOperationalStatusLabel(booking, now) : null;
  const extSummary = booking ? getExtensionSummary(booking) : null;
  const currency = booking?.payment?.currency;

  // Strict non-fabrication: only display official remainingAmount reported by Rental Gate.
  const remainingAmount = booking?.payment?.remainingAmount;

  const paymentMeta = booking?.payment?.paymentStatus
    ? PAYMENT_STATUS_LABEL[booking.payment.paymentStatus]
    : undefined;

  const isTerminal = booking
    ? booking.bookingStatus === 'cancelled' ||
      booking.bookingStatus === 'rejected' ||
      isEffectivelyCompleted(booking)
    : false;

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
                    {booking && (
                      <span
                        dir="rtl"
                        title="الحالة الرسمية الأصلية من Rental Gate API"
                        className="inline-flex items-center gap-1 rounded-lg border border-[#0d9488]/35 bg-[#0d9488]/10 px-2 py-0.5 text-[11px] font-bold text-[#0f766e] whitespace-nowrap dark:text-[#7ee8d0]"
                      >
                        <span className="font-sans text-[10px] font-medium opacity-80">الحالة الأصلية:</span>
                        <span dir="auto" className="font-mono">{booking.officialStatus ?? booking.rawStatus ?? 'غير متوفر'}</span>
                      </span>
                    )}
                    {booking && opStatus && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${statusToneClass}`}
                      >
                        {opStatus.label}
                      </span>
                    )}
                    {booking && resolveOperationalClassification(booking) === 'PICKED_UP' && (
                      <span
                        dir="ltr"
                        title="التصنيف التشغيلي الداخلي (منفصل عن الحالة الرسمية)"
                        className="inline-flex items-center rounded-lg border border-teal-500/35 bg-teal-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-teal-800 whitespace-nowrap dark:text-[#7ee8d0]"
                      >
                        PICKED_UP
                      </span>
                    )}
                    {booking && resolveOperationalClassification(booking) === 'AWAITING_PICKUP' && (
                      <span
                        dir="ltr"
                        title="التصنيف التشغيلي الداخلي (منفصل عن الحالة الرسمية)"
                        className="inline-flex items-center rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-800 whitespace-nowrap dark:text-[#6ee7b7]"
                      >
                        AWAITING_PICKUP
                      </span>
                    )}
                  </div>
                  {booking && (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-[#9298A5]">
                      <span>{getRawStatusLabelAr(booking.rawStatus, booking.bookingStatus)}</span>
                      {booking.vehicle?.companyName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-700 dark:text-zinc-300">
                            {booking.vehicle.companyName}
                          </span>
                        </>
                      )}
                      {booking.isDriverDeliveredCompleted && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                            مكتمل تلقائياً
                          </span>
                        </>
                      )}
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

                  {/* Official Cancellation Details (verbatim from Rental Gate API) */}
                  {booking.bookingStatus === 'cancelled' && (
                    <section
                      aria-label="بيانات الإلغاء الرسمية"
                      className="rounded-2xl border border-slate-300/70 bg-slate-100/70 p-4 text-xs dark:border-zinc-700/80 dark:bg-zinc-900/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-bold text-slate-900 dark:text-white">بيانات الإلغاء الرسمية</h3>
                        <span dir="ltr" className="font-mono text-[10px] font-semibold text-slate-500 dark:text-zinc-400">
                          {booking.officialStatus ?? booking.rawStatus ?? 'CANCELLED'}
                        </span>
                      </div>
                      <p className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-white/70 px-3 py-2 text-xs font-semibold text-slate-900 dark:bg-white/[0.04] dark:text-zinc-100">
                        {booking.cancellation?.reason?.trim() || CANCELLATION_REASON_UNAVAILABLE}
                      </p>
                      <dl className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2">
                        {booking.cancellation?.cancelledAt && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">تاريخ الإلغاء</dt>
                            <dd dir="ltr" className="font-mono font-semibold text-slate-800 dark:text-zinc-200">
                              {formatZonedDateTimeWithCity(booking.cancellation.cancelledAt, tz, clockFormat)}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.reasonCode && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">رمز السبب</dt>
                            <dd dir="ltr" className="font-mono font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.cancellation.reasonCode}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.actor && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">جهة الإلغاء</dt>
                            <dd className="font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.cancellation.actor}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.source && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">المصدر</dt>
                            <dd className="font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.cancellation.source}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.refundAmount !== undefined && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">مبلغ الاسترداد</dt>
                            <dd dir="ltr" className="font-mono font-semibold text-slate-800 dark:text-zinc-200">
                              {formatCurrencyEn(booking.cancellation.refundAmount, currency)}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.refundStatus && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">حالة الاسترداد</dt>
                            <dd className="font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.cancellation.refundStatus}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.description && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">وصف الإلغاء الرسمي</dt>
                            <dd className="mt-0.5 text-slate-800 dark:text-zinc-200">
                              {booking.cancellation.description}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.notes && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">ملاحظات الإلغاء الرسمية</dt>
                            <dd className="mt-0.5 text-slate-800 dark:text-zinc-200">
                              {booking.cancellation.notes}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.references && booking.cancellation.references.length > 0 && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">مراجع الإلغاء الرسمية</dt>
                            <dd dir="ltr" className="mt-0.5 font-mono text-[10.5px] text-slate-700 dark:text-zinc-300">
                              {booking.cancellation.references.join(' · ')}
                            </dd>
                          </div>
                        )}
                        {booking.cancellation?.history && booking.cancellation.history.length > 0 && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">سجل الإلغاء الرسمي</dt>
                            <dd className="mt-1 space-y-1">
                              {booking.cancellation.history.map((h, i) => (
                                <div key={i} className="rounded-lg bg-black/[0.03] px-2 py-1 text-[10.5px] dark:bg-white/[0.05]">
                                  {[h.status, h.reason, h.note, h.actor].filter(Boolean).join(' · ')}
                                  {h.at ? <span dir="ltr" className="mr-2 font-mono opacity-70">{formatZonedDateTimeWithCity(h.at, tz, clockFormat)}</span> : null}
                                </div>
                              ))}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </section>
                  )}

                  {/* Official Rejection Details (verbatim from Rental Gate API) */}
                  {booking.bookingStatus === 'rejected' && (
                    <section
                      aria-label="بيانات الرفض الرسمية"
                      className="rounded-2xl border border-[#df2531]/35 bg-[#df2531]/[0.07] p-4 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-bold text-[#df2531] dark:text-[#ff8a92]">بيانات الرفض الرسمية</h3>
                        <span dir="ltr" className="font-mono text-[10px] font-semibold text-[#df2531]/80 dark:text-[#ff8a92]/80">
                          {booking.officialStatus ?? booking.rawStatus ?? 'REJECTED'}
                        </span>
                      </div>
                      <p className="mt-2 rounded-xl border border-[#df2531]/25 bg-white/75 px-3 py-2 text-xs font-semibold text-slate-900 dark:bg-black/25 dark:text-zinc-100">
                        {booking.rejection?.reason?.trim() || REJECTION_REASON_UNAVAILABLE}
                      </p>
                      <dl className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2">
                        {booking.rejection?.rejectedAt && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">تاريخ الرفض</dt>
                            <dd dir="ltr" className="font-mono font-semibold text-slate-800 dark:text-zinc-200">
                              {formatZonedDateTimeWithCity(booking.rejection.rejectedAt, tz, clockFormat)}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.reasonCode && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">رمز سبب الرفض</dt>
                            <dd dir="ltr" className="font-mono font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.rejection.reasonCode}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.category && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">تصنيف الرفض</dt>
                            <dd className="font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.rejection.category}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.actor && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">جهة الرفض</dt>
                            <dd className="font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.rejection.actor}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.source && (
                          <div>
                            <dt className="text-slate-500 dark:text-zinc-400">المصدر</dt>
                            <dd className="font-semibold text-slate-800 dark:text-zinc-200">
                              {booking.rejection.source}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.description && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">وصف الرفض الرسمي</dt>
                            <dd className="mt-0.5 text-slate-800 dark:text-zinc-200">
                              {booking.rejection.description}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.notes && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">ملاحظات الرفض الرسمية</dt>
                            <dd className="mt-0.5 text-slate-800 dark:text-zinc-200">
                              {booking.rejection.notes}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.references && booking.rejection.references.length > 0 && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">مراجع الرفض الرسمية</dt>
                            <dd dir="ltr" className="mt-0.5 font-mono text-[10.5px] text-slate-700 dark:text-zinc-300">
                              {booking.rejection.references.join(' · ')}
                            </dd>
                          </div>
                        )}
                        {booking.rejection?.history && booking.rejection.history.length > 0 && (
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500 dark:text-zinc-400">سجل الرفض الرسمي</dt>
                            <dd className="mt-1 space-y-1">
                              {booking.rejection.history.map((h, i) => (
                                <div key={i} className="rounded-lg bg-black/[0.03] px-2 py-1 text-[10.5px] dark:bg-white/[0.05]">
                                  {[h.status, h.reason, h.note, h.actor].filter(Boolean).join(' · ')}
                                  {h.at ? <span dir="ltr" className="mr-2 font-mono opacity-70">{formatZonedDateTimeWithCity(h.at, tz, clockFormat)}</span> : null}
                                </div>
                              ))}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </section>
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
                      {extEligibility?.eligible && (
                        <button
                          type="button"
                          onClick={() => setExtendModalOpen(true)}
                          className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                        >
                          <CalendarClock className="h-3.5 w-3.5" />
                          <span>تمديد موعد الحجز</span>
                        </button>
                      )}
                    </section>
                  )}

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
                        label="الاستلام الفعلي"
                        value={booking.actualPickupAt ? formatZonedDateTimeWithCity(booking.actualPickupAt, tz, clockFormat) : 'غير متوفر'}
                        mono
                      />
                      <DetailRow
                        label="التسليم الفعلي"
                        value={booking.actualDropoffAt ? formatZonedDateTimeWithCity(booking.actualDropoffAt, tz, clockFormat) : 'غير متوفر'}
                        mono
                      />
                      <DetailRow
                        label="حالة الاستلام / التسليم"
                        value={`${EXECUTION_STATUS_LABELS[booking.pickupExecutionStatus]} / ${EXECUTION_STATUS_LABELS[booking.dropoffExecutionStatus]}`}
                      />
                      <DetailRow
                        label="آخر تحديث من المصدر"
                        value={booking.sourceUpdatedAt ? formatZonedDateTimeWithCity(booking.sourceUpdatedAt, tz, clockFormat) : 'غير متوفر'}
                        mono
                      />
                      {booking.rawTimestamps && (
                        <DetailRow
                          label="الطوابع الزمنية الأصلية (API)"
                          value={
                            <div dir="ltr" className="space-y-0.5 text-left text-[10px] text-slate-500 dark:text-zinc-400">
                              {booking.rawTimestamps.createdAt && <div>created: {booking.rawTimestamps.createdAt}</div>}
                              {booking.rawTimestamps.pickupAt && <div>pickup: {booking.rawTimestamps.pickupAt}</div>}
                              {booking.rawTimestamps.dropoffAt && <div>dropoff: {booking.rawTimestamps.dropoffAt}</div>}
                              {booking.rawTimestamps.actualPickupAt && <div>actualPickup: {booking.rawTimestamps.actualPickupAt}</div>}
                              {booking.rawTimestamps.actualDropoffAt && <div>actualDropoff: {booking.rawTimestamps.actualDropoffAt}</div>}
                            </div>
                          }
                          mono
                        />
                      )}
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
                                    Original: {formatZonedDateTimeWithCity(ext.previousDropoffAt, tz, clockFormat)}
                                  </div>
                                  {ext.requestedNewDropoffAt && (
                                    <div dir="ltr" className="text-right text-amber-700 dark:text-amber-300">
                                      Requested: {formatZonedDateTimeWithCity(ext.requestedNewDropoffAt, tz, clockFormat)}
                                    </div>
                                  )}
                                  {ext.confirmedOfficialDate && (
                                    <div dir="ltr" className="text-right text-emerald-700 dark:text-emerald-400">
                                      Confirmed: {formatZonedDateTimeWithCity(ext.confirmedOfficialDate, tz, clockFormat)}
                                    </div>
                                  )}
                                  {ext.amount !== undefined && (
                                    <div dir="ltr" className="text-right text-slate-900 dark:text-[#F5F5F5]">
                                      Fee: {formatCurrencyEn(ext.amount, ext.currency ?? currency)}
                                    </div>
                                  )}
                                </div>
                                {ext.note && (
                                  <p className="mt-2 rounded-lg bg-black/[0.03] px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-800 dark:bg-white/[0.04] dark:text-zinc-200">
                                    <strong>السبب:</strong> {ext.note}
                                  </p>
                                )}
                                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-[#9298A5]">
                                  <span>بواسطة: {ext.actor ?? (ext.source === 'rental_gate' ? 'Rental Gate' : 'مدير العمليات')}</span>
                                  <span dir="ltr" className="font-mono tabular-nums">
                                    {formatZonedDateTimeWithCity(ext.recordedAt ?? ext.extendedAt, tz, clockFormat)}
                                  </span>
                                </div>
                                {ext.apiResponseSummary && (
                                  <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500 dark:text-[#9298A5]">
                                    {ext.apiResponseSummary}
                                  </p>
                                )}
                                {ext.status === 'pending' && !isTerminal && (
                                  <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2">
                                    <button
                                      type="button"
                                      disabled={resolvingExtId === ext.id}
                                      onClick={() => handleResolveExtension(ext.id, 'confirm')}
                                      className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-emerald-700 disabled:opacity-50 dark:text-emerald-400"
                                    >
                                      تأكيد بعد التحديث الرسمي
                                    </button>
                                    <button
                                      type="button"
                                      disabled={resolvingExtId === ext.id}
                                      onClick={() => handleResolveExtension(ext.id, 'reject')}
                                      className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-[#df2531] disabled:opacity-50"
                                    >
                                      رفض الطلب
                                    </button>
                                  </div>
                                )}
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
                      <DetailRow label="حالة الدفع" value={paymentMeta?.text ?? booking.payment?.paymentStatusRaw ?? 'غير متوفر'} />
                      <DetailRow label="طريقة الدفع" value={booking.payment?.paymentMethod ?? 'غير متوفر'} />
                      <DetailRow label="العملة" value={booking.payment?.currency ?? 'غير متوفر'} mono />
                      {booking.payment?.refundAmount !== undefined && (
                        <DetailRow label="مبلغ الاسترداد" value={fmtMoney(booking.payment.refundAmount, currency)} mono />
                      )}
                      {booking.payment?.refundStatus && (
                        <DetailRow label="حالة الاسترداد" value={booking.payment.refundStatus} />
                      )}
                      {booking.payment?.transactions && booking.payment.transactions.length > 0 && (
                        <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">
                          <div className="mb-1.5 text-[11px] font-bold text-slate-600 dark:text-[#9298A5]">
                            سجل المعاملات المالية ({booking.payment.transactions.length})
                          </div>
                          <div className="space-y-1.5">
                            {booking.payment.transactions.map((tx, idx) => (
                              <div key={tx.id ?? tx.reference ?? idx} className="rounded-lg border border-[var(--border-subtle)] bg-black/[0.02] px-2.5 py-1.5 text-[11px] dark:bg-white/[0.03]">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-900 dark:text-zinc-100">
                                    {tx.method ?? tx.type ?? 'معاملة مالية'}
                                  </span>
                                  <span dir="ltr" className="font-mono font-bold tabular-nums">
                                    {fmtMoney(tx.amount, tx.currency ?? currency)}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-slate-500 dark:text-zinc-400">
                                  {tx.status && <span>{tx.status}</span>}
                                  {tx.reference && <span dir="ltr" className="font-mono">ref: {tx.reference}</span>}
                                  {tx.paidAt && <span dir="ltr" className="font-mono">{formatZonedDateTimeWithCity(tx.paidAt, tz, clockFormat)}</span>}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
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
                          {booking.rawSourcePayload && (
                            <details className="mt-2 rounded-lg border border-[var(--border-subtle)] bg-black/[0.03] p-2 dark:bg-white/[0.03]">
                              <summary className="cursor-pointer text-[10px] font-semibold text-slate-600 dark:text-zinc-300">
                                البيانات الأصلية كما وردت من Rental Gate ({Object.keys(booking.rawSourcePayload).length} حقل)
                              </summary>
                              <pre
                                dir="ltr"
                                className="mt-2 max-h-56 overflow-auto rounded-md bg-black/5 p-2 text-left font-mono text-[10px] leading-relaxed text-slate-700 dark:bg-black/40 dark:text-zinc-200"
                              >
                                {JSON.stringify(booking.rawSourcePayload, null, 2)}
                              </pre>
                            </details>
                          )}
                          <div className="flex flex-wrap gap-2 pt-2">
                            <button
                              type="button"
                              onClick={() => copyText(JSON.stringify(booking.rawSourcePayload ?? booking, null, 2), 'بيانات المصدر')}
                              className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-zinc-300"
                            >
                              نسخ JSON الأصلي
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
          <ExtendBookingModal
            open={extendModalOpen}
            booking={booking}
            settings={settings}
            onClose={() => setExtendModalOpen(false)}
            onSuccess={handleExtensionSuccess}
            onToast={onToast}
          />
        </div>
      )}
    </AnimatePresence>
  );
}
