import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import type {
  Booking,
  BookingEvent,
  BookingExtensionRecord,
  Customer,
  SystemNotification,
  SystemSettings,
} from '../types';
import { ApiError, apiRequest, createIdempotencyKey } from '../lib/api';
import {
  getBookingExtensionEligibility,
  getRawStatusLabelAr,
} from '../lib/bookingRules';
import { upsertSingleBookingInCache } from '../lib/browserCache';
import {
  formatEnglishDuration,
  formatZonedDateTimeWithCity,
  getTimezoneCityLabel,
} from '../lib/time';
import { GlassDateTimePicker } from './GlassDateTimePicker';

export interface ExtendBookingResult {
  ok: boolean;
  deduplicated?: boolean;
  mode: string;
  officialApiSupported?: boolean;
  booking: Booking;
  extension: BookingExtensionRecord;
  events: BookingEvent[];
  notifications: SystemNotification[];
  customer: Customer | null;
  message?: string;
}

interface ExtendBookingModalProps {
  open: boolean;
  booking: Booking | null;
  settings: SystemSettings;
  onClose: () => void;
  onSuccess: (result: ExtendBookingResult) => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

function toLocalDateTimeInput(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const p of parts) map[p.type] = p.value;
    const hr = map.hour === '24' ? '00' : map.hour;
    return `${map.year}-${map.month}-${map.day}T${hr}:${map.minute}`;
  } catch {
    return date.toISOString().slice(0, 16);
  }
}

function parseZonedInputToIso(value: string, timeZone: string): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  // Riyadh is strictly UTC+3 year-round; Cairo/other zones use browser offset approximation safely
  const offset = timeZone === 'Asia/Riyadh' ? '+03:00' : '';
  if (offset) {
    const d = new Date(`${value}:00${offset}`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function ExtendBookingModal({
  open,
  booking,
  settings,
  onClose,
  onSuccess,
  onToast,
}: ExtendBookingModalProps) {
  const tz = settings.schedule.primaryTimezone || 'Asia/Riyadh';
  const clockFormat = settings.schedule.clockFormat ?? '12h';
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [newDateInput, setNewDateInput] = useState('');
  const [note, setNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKeyRef = useRef<string>('');
  const submittingRef = useRef(false);

  const now = useMemo(() => new Date(), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const eligibility = useMemo(
    () => (booking ? getBookingExtensionEligibility(booking, now) : null),
    [booking, now],
  );

  useEffect(() => {
    if (!open || !booking) return;
    setStep('form');
    setNote('');
    setErrorMsg(null);
    setSubmitting(false);
    submittingRef.current = false;
    idempotencyKeyRef.current = createIdempotencyKey(`ext_${booking.id.slice(0, 8)}`);

    // Default suggested new date: +24 hours from NOW (or from current target date if later)
    const baseMs = Math.max(
      Date.now(),
      new Date(eligibility?.currentTargetDate ?? booking.dropoffAt).getTime() || Date.now(),
    );
    const suggestedIso = new Date(baseMs + 24 * 3600_000).toISOString();
    setNewDateInput(toLocalDateTimeInput(suggestedIso, tz));
  }, [open, booking, tz, eligibility?.currentTargetDate]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  const proposedIso = useMemo(() => parseZonedInputToIso(newDateInput, tz), [newDateInput, tz]);
  const currentTargetIso = eligibility?.currentTargetDate ?? booking?.dropoffAt ?? '';
  const targetLabel =
    eligibility?.overdueType === 'pickup' ? 'موعد الاستلام' : 'موعد التسليم / الإعادة';

  const deltaMs = useMemo(() => {
    if (!proposedIso || !currentTargetIso) return null;
    const cur = new Date(currentTargetIso).getTime();
    const next = new Date(proposedIso).getTime();
    if (!Number.isFinite(cur) || !Number.isFinite(next)) return null;
    return next - cur;
  }, [proposedIso, currentTargetIso]);

  const trimmedNote = note.trim();
  const noteValid = trimmedNote.length >= 5;
  const dateValid = Boolean(proposedIso) && deltaMs !== null && deltaMs !== 0;

  const handleProceedToConfirm = () => {
    setErrorMsg(null);
    if (!proposedIso) {
      setErrorMsg('يرجى اختيار تاريخ ووقت جديد صالح.');
      return;
    }
    if (deltaMs === 0) {
      setErrorMsg('الموعد الجديد مطابق للموعد الحالي. اختر موعداً مختلفاً.');
      return;
    }
    if (!noteValid) {
      setErrorMsg('سبب التمديد إلزامي ويجب أن يحتوي على 5 أحرف واضحة على الأقل.');
      return;
    }
    setStep('confirm');
  };

  const handleSubmit = async () => {
    if (!booking || !proposedIso || !eligibility || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const result = await apiRequest<ExtendBookingResult>(
        `/api/bookings/${encodeURIComponent(booking.id)}/extend`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': idempotencyKeyRef.current,
          },
          body: JSON.stringify({
            newDate: proposedIso,
            note: trimmedNote,
            targetField: eligibility.targetField,
            idempotencyKey: idempotencyKeyRef.current,
            expectedFingerprint: booking.dataFingerprint,
          }),
        },
      );

      // Update persistent IndexedDB browser cache immediately without refetching all bookings
      await upsertSingleBookingInCache(result.booking);

      onToast(
        result.deduplicated
          ? 'تم تسجيل طلب التمديد مسبقاً (تم منع التكرار)'
          : 'تم حفظ طلب التمديد الداخلي بانتظار التأكيد الرسمي في Rental Gate',
        result.deduplicated ? 'info' : 'success',
      );
      onSuccess(result);
      onClose();
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'تعذّر الاتصال بالخادم أثناء إرسال طلب التمديد. لم يتم تعديل الموعد الرسمي.';
      setErrorMsg(msg);
      onToast(msg, 'error');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && booking && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="تمديد موعد الحجز"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => {
              if (!submitting) onClose();
            }}
            className="fixed inset-0 bg-black/60 backdrop-blur-[5px]"
            aria-hidden="true"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="glass-panel-strong relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-[var(--border-glass)] shadow-2xl"
          >
            {/* Header */}
            <header className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-white/55 px-5 py-4 backdrop-blur-xl dark:bg-[#0c0f16]/70">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#df2531]/12 text-[#df2531]">
                    <CalendarClock className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-950 dark:text-[#F5F5F5]">
                      تمديد موعد الحجز
                    </h3>
                    <p className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-[#9298A5]">
                      #{booking.bookingNumber} · {step === 'form' ? 'إدخال الموعد الجديد والسبب' : 'مراجعة وتأكيد الطلب'}
                    </p>
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                aria-label="إغلاق"
                className="glass-btn inline-flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            {/* Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
              {/* Reservation Information */}
              <section className="glass-card rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-[#F5F5F5]">
                    <User className="h-3.5 w-3.5 text-[#df2531]" />
                    <span>{booking.customerName}</span>
                  </span>
                  <span
                    dir="ltr"
                    className="rounded-lg border border-[var(--border-glass)] bg-black/[0.04] px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700 dark:bg-white/[0.06] dark:text-zinc-200"
                  >
                    {booking.rawStatus ?? booking.bookingStatus}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 border-t border-[var(--border-subtle)] pt-2.5 sm:grid-cols-2">
                  <div>
                    <p className="text-[10px] text-slate-500 dark:text-[#9298A5]">موعد الاستلام الحالي</p>
                    <p dir="ltr" className="mt-0.5 text-right font-mono text-[11px] font-semibold tabular-nums text-slate-800 dark:text-zinc-200">
                      {formatZonedDateTimeWithCity(booking.pickupAt, tz, clockFormat)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-slate-500 dark:text-[#9298A5]">موعد التسليم الحالي</p>
                    <p dir="ltr" className="mt-0.5 text-right font-mono text-[11px] font-semibold tabular-nums text-slate-800 dark:text-zinc-200">
                      {formatZonedDateTimeWithCity(booking.dropoffAt, tz, clockFormat)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11px]">
                  <span className="text-slate-500 dark:text-[#9298A5]">
                    الحالة الرسمية: <strong className="text-slate-800 dark:text-zinc-200">{getRawStatusLabelAr(booking.rawStatus, booking.bookingStatus)}</strong>
                  </span>
                  {eligibility?.eligible && (
                    <span className="font-semibold text-[#df2531]">
                      {eligibility.overdueType === 'pickup' ? 'متأخر في الاستلام' : 'متأخر في التسليم'}
                    </span>
                  )}
                </div>
              </section>

              {/* Honest Rental Gate API Notice */}
              <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-800 dark:text-amber-300">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <p className="leading-relaxed">
                  <strong>تنبيه شفافية API:</strong> واجهة Rental Gate الموثقة حالياً تدعم القراءة والمزامنة فقط. سيتم تسجيل هذا الإجراء كـ
                  <strong> طلب تمديد داخلي معلق</strong> بانتظار التأكيد الرسمي دون تعديل الموعد الرسمي محلياً أو إيهامك بنجاح التعديل الخارجي.
                </p>
              </div>

              {step === 'form' ? (
                <>
                  {/* Target Date & New Date Picker */}
                  <div className="space-y-2">
                    <label className="flex items-center justify-between text-xs font-semibold text-slate-900 dark:text-[#F5F5F5]">
                      <span>الموعد الجديد المقترح ({targetLabel})</span>
                      <span className="font-mono text-[10px] font-normal text-slate-500 dark:text-[#9298A5]">
                        {getTimezoneCityLabel(tz)}
                      </span>
                    </label>
                    <GlassDateTimePicker
                      value={newDateInput}
                      onChange={(val) => {
                        setNewDateInput(val);
                        setErrorMsg(null);
                      }}
                      mode="datetime"
                      clockFormat={clockFormat}
                      weekStartDay={settings.schedule.weekStartDay}
                      placeholder="اختر التاريخ والوقت الجديد"
                      clearable={false}
                      triggerClassName="w-full"
                    />

                    {/* Before / After visual comparison */}
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-black/[0.02] p-2.5 dark:bg-white/[0.03]">
                      <div className="min-w-0">
                        <span className="block text-[10px] text-slate-500 dark:text-[#9298A5]">الموعد الحالي (الرسمي)</span>
                        <span dir="ltr" className="block truncate text-right font-mono text-[10px] font-semibold tabular-nums text-slate-700 dark:text-zinc-300">
                          {formatZonedDateTimeWithCity(currentTargetIso, tz, clockFormat)}
                        </span>
                      </div>
                      <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-[#df2531]" />
                      <div className="min-w-0">
                        <span className="block text-[10px] text-emerald-600 dark:text-emerald-400">المقترح الجديد</span>
                        <span dir="ltr" className="block truncate text-right font-mono text-[10px] font-bold tabular-nums text-slate-950 dark:text-[#F5F5F5]">
                          {proposedIso
                            ? formatZonedDateTimeWithCity(proposedIso, tz, clockFormat)
                            : '—'}
                        </span>
                      </div>
                    </div>

                    {deltaMs !== null && deltaMs !== 0 && (
                      <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                        <Clock className="h-3 w-3 text-sky-500" />
                        <span>
                          الفرق الزمني:{' '}
                          <span dir="ltr" className="font-mono font-bold tabular-nums">
                            {deltaMs > 0 ? '+' : '-'}
                            {formatEnglishDuration(Math.abs(deltaMs))}
                          </span>
                        </span>
                      </p>
                    )}
                  </div>

                  {/* Mandatory Reason Note */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="extend-reason-note"
                      className="flex items-center justify-between text-xs font-semibold text-slate-900 dark:text-[#F5F5F5]"
                    >
                      <span>
                        سبب التمديد <span className="text-[#df2531]">*</span>
                      </span>
                      <span
                        className={`font-mono text-[10px] tabular-nums ${
                          noteValid ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                        }`}
                      >
                        {trimmedNote.length}/5+
                      </span>
                    </label>
                    <textarea
                      id="extend-reason-note"
                      rows={3}
                      value={note}
                      maxLength={1000}
                      onChange={(e) => {
                        setNote(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="اكتب سبب التمديد بشكل واضح (مثال: تواصل العميل وطلب تمديد الإيجار لظروف السفر...)"
                      className="glass-input w-full resize-none rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 dark:text-[#F5F5F5]"
                    />
                    {!noteValid && note.length > 0 && (
                      <p className="text-[11px] font-medium text-[#df2531]">
                        يرجى إدخال سبب ذي معنى لا يقل عن 5 أحرف.
                      </p>
                    )}
                  </div>
                </>
              ) : (
                /* Step 2: Confirmation Summary */
                <section className="glass-card space-y-3 rounded-2xl border-[#df2531]/30 p-4">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-950 dark:text-[#F5F5F5]">
                    <ShieldAlert className="h-4 w-4 text-[#df2531]" />
                    <span>ملخص تأكيد طلب التمديد</span>
                  </div>
                  <dl className="space-y-2 text-[11px]">
                    <div className="flex justify-between gap-3 border-b border-[var(--border-subtle)] pb-1.5">
                      <dt className="text-slate-500 dark:text-[#9298A5]">رقم الحجز</dt>
                      <dd dir="ltr" className="font-mono font-bold tabular-nums text-slate-900 dark:text-[#F5F5F5]">
                        #{booking.bookingNumber}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3 border-b border-[var(--border-subtle)] pb-1.5">
                      <dt className="text-slate-500 dark:text-[#9298A5]">العميل</dt>
                      <dd className="font-semibold text-slate-900 dark:text-[#F5F5F5]">{booking.customerName}</dd>
                    </div>
                    <div className="flex justify-between gap-3 border-b border-[var(--border-subtle)] pb-1.5">
                      <dt className="text-slate-500 dark:text-[#9298A5]">الموعد الرسمي الحالي</dt>
                      <dd dir="ltr" className="font-mono tabular-nums text-slate-700 dark:text-zinc-300">
                        {formatZonedDateTimeWithCity(currentTargetIso, tz, clockFormat)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3 border-b border-[var(--border-subtle)] pb-1.5">
                      <dt className="text-slate-500 dark:text-[#9298A5]">الموعد الجديد المطلوب</dt>
                      <dd dir="ltr" className="font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                        {proposedIso ? formatZonedDateTimeWithCity(proposedIso, tz, clockFormat) : '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3 border-b border-[var(--border-subtle)] pb-1.5">
                      <dt className="text-slate-500 dark:text-[#9298A5]">الحالة الناتجة</dt>
                      <dd className="font-semibold text-amber-600 dark:text-amber-400">
                        طلب معلق بانتظار التأكيد الرسمي
                      </dd>
                    </div>
                    <div className="space-y-1 pt-0.5">
                      <dt className="text-slate-500 dark:text-[#9298A5]">السبب المسجل</dt>
                      <dd className="rounded-xl bg-black/[0.03] p-2.5 leading-relaxed text-slate-800 dark:bg-white/[0.04] dark:text-zinc-200">
                        {trimmedNote}
                      </dd>
                    </div>
                  </dl>
                </section>
              )}

              {errorMsg && (
                <div className="flex items-start gap-2 rounded-2xl border border-[#df2531]/35 bg-[#df2531]/10 p-3 text-[11px] font-medium text-[#b91c26] dark:text-[#ff9299]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>

            {/* Footer Actions */}
            <footer className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-white/55 px-5 py-3.5 backdrop-blur-xl dark:bg-[#0c0f16]/70">
              {step === 'confirm' ? (
                <>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setStep('form')}
                    className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:text-zinc-200"
                  >
                    تعديل البيانات
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleSubmit}
                    className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>جاري الحفظ...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>تأكيد إرسال طلب التمديد</span>
                      </>
                    )}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onClose}
                    className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                  >
                    إلغاء
                  </button>
                  <button
                    type="button"
                    disabled={!dateValid || !noteValid}
                    onClick={handleProceedToConfirm}
                    className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <CalendarClock className="h-3.5 w-3.5" />
                    <span>مراجعة وتأكيد التمديد</span>
                  </button>
                </>
              )}
            </footer>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
