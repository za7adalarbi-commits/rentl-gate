import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  Info,
  PhoneCall,
} from 'lucide-react';
import type { SystemSettings } from '../types';
import { copyTextToClipboard } from '../lib/bookingCopy';
import { buildBookingDraft } from '../lib/bookingRules';
import { formatCallNumber } from '../lib/phone';
import {
  formatArabicDuration,
  formatCountdownClock,
  formatDualZonedTimes,
} from '../lib/time';
import type { OverviewPayload } from './CommandCenterView';

interface RequiredNowViewProps {
  overview: OverviewPayload | null;
  now: Date;
  settings: SystemSettings;
  onOpenBooking: (bookingId: string) => void;
  onOpenIntegration: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function RequiredNowView({
  overview,
  now,
  settings,
  onOpenBooking,
  onOpenIntegration,
  onToast,
}: RequiredNowViewProps) {
  const [filter, setFilter] = useState<'all' | 'urgent' | 'followup' | 'info'>('all');
  const tz = settings.schedule.primaryTimezone;
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '24h';

  const items = useMemo(() => {
    const queue = overview?.priorityQueue ?? [];
    if (filter === 'urgent') return queue.filter((q) => q.tier <= 2);
    if (filter === 'followup') return queue.filter((q) => q.tier === 3 || q.tier === 4);
    if (filter === 'info') return queue.filter((q) => q.tier >= 5);
    return queue;
  }, [overview, filter]);

  const counts = useMemo(() => {
    const q = overview?.priorityQueue ?? [];
    return {
      all: q.length,
      urgent: q.filter((i) => i.tier <= 2).length,
      followup: q.filter((i) => i.tier === 3 || i.tier === 4).length,
      info: q.filter((i) => i.tier >= 5).length,
    };
  }, [overview]);

  return (
    <div className="space-y-6">
      <div className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-3xl p-5">
        <div>
          <h2 className="font-display text-xl font-bold text-zinc-950 dark:text-zinc-50">
            قائمة المطلوب الآن
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            كل ما يتطلب متابعتك أو تدخلك، مرتّب تلقائياً من الأكثر استعجالاً إلى الأقل.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-1 dark:border-white/10 dark:bg-white/[0.04]">
          {(
            [
              { key: 'all', label: `الكل (${counts.all})` },
              { key: 'urgent', label: `عاجل (${counts.urgent})` },
              { key: 'followup', label: `يحتاج متابعة (${counts.followup})` },
              { key: 'info', label: `معلومات (${counts.info})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                filter === tab.key
                  ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                  : 'text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-3xl px-6 py-16 text-center">
          <CheckCircle2 className="h-8 w-8 text-emerald-500" />
          <div className="mt-3 text-sm font-bold text-zinc-900 dark:text-zinc-100">
            كل شيء على ما يرام
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            لا توجد عناصر ضمن هذا التصنيف تتطلب تدخلاً الآن.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const isUrgent = item.tier <= 2;
            const isFollowup = item.tier === 3 || item.tier === 4;
            const b = item.booking;
            const liveDelta = item.targetTimestamp
              ? new Date(item.targetTimestamp).getTime() - now.getTime()
              : item.deltaMs;
            const overdue = isUrgent || liveDelta < 0;
            const call = b ? formatCallNumber(b.customerPhone, settings.calling) : null;
            const dualTime = b
              ? formatDualZonedTimes(item.targetTimestamp ?? b.pickupAt, tzDisplay, clockFormat)
              : [];

            return (
              <div
                key={item.id}
                className={`flex flex-col gap-4 rounded-2xl p-5 transition-all hover:-translate-y-0.5 sm:flex-row sm:items-center sm:justify-between ${
                  isUrgent
                    ? 'glass-panel-urgent'
                    : isFollowup
                      ? 'glass-panel border-amber-500/30 hover:border-amber-500/50'
                      : 'glass-panel hover:border-zinc-300 dark:hover:border-white/20'
                }`}
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {isUrgent ? (
                      <span className="inline-flex items-center gap-1 font-bold text-[#df2531]">
                        <AlertTriangle className="h-3.5 w-3.5" /> عاجل
                      </span>
                    ) : isFollowup ? (
                      <span className="inline-flex items-center gap-1 font-bold text-amber-600 dark:text-amber-400">
                        <Clock className="h-3.5 w-3.5" /> يحتاج متابعة
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-bold text-sky-600 dark:text-sky-400">
                        <Info className="h-3.5 w-3.5" /> معلومات
                      </span>
                    )}
                    <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">·</span>
                    <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                      {item.tierLabel}
                    </span>
                    {b && (
                      <>
                        <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">·</span>
                        <button
                          type="button"
                          dir="ltr"
                          onClick={() => onOpenBooking(b.id)}
                          className="font-mono font-bold text-zinc-950 hover:text-[var(--brand-primary)] hover:underline dark:text-zinc-50"
                        >
                          #{b.bookingNumber}
                        </button>
                      </>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                    <div>
                      <span className="text-zinc-500 dark:text-zinc-400">ماذا حدث: </span>
                      <span className="font-medium text-zinc-900 dark:text-zinc-100">
                        {b ? `${b.customerName} (${item.tierLabel})` : item.issueTitle}
                      </span>
                    </div>
                    <div>
                      <span className="text-zinc-500 dark:text-zinc-400">ماذا أفعل: </span>
                      <span className="font-medium text-zinc-900 dark:text-zinc-100">
                        {item.requiredAction}
                      </span>
                    </div>
                  </div>

                  {b && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span className="font-mono tabular-nums" dir="ltr">
                        {b.customerPhone}
                      </span>
                      {dualTime.map((t) => (
                        <span key={t.timeZone} className="inline-flex items-center gap-1">
                          <span aria-hidden="true">·</span>
                          <span>{t.label}:</span>
                          <span dir="ltr" className="font-mono tabular-nums">
                            {t.formatted}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 sm:shrink-0">
                  {b && item.targetTimestamp && (
                    <div className="text-right sm:text-left">
                      <div
                        dir="ltr"
                        className={`font-mono text-base font-bold tabular-nums ${
                          overdue ? 'text-[#df2531]' : 'text-zinc-900 dark:text-zinc-100'
                        }`}
                      >
                        {formatCountdownClock(liveDelta)}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {overdue ? `تأخر ${formatArabicDuration(liveDelta)}` : `متبقي ${formatArabicDuration(liveDelta)}`}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    {call?.telHref && (
                      <a
                        href={call.telHref}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
                      >
                        <PhoneCall className="h-3.5 w-3.5" />
                        <span>اتصال</span>
                      </a>
                    )}
                    {b ? (
                      <>
                        <button
                          type="button"
                          aria-label={`نسخ مسودة ${b.bookingNumber}`}
                          onClick={() => {
                            void copyTextToClipboard(
                              buildBookingDraft(b, tz, settings.calling, now),
                            ).then((ok) =>
                              onToast(
                                ok ? `تم نسخ مسودة #${b.bookingNumber}` : 'تعذر النسخ التلقائي — يمكنك التحديد يدوياً',
                                ok ? 'success' : 'info',
                              ),
                            );
                          }}
                          className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-200/80 bg-white/70 text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:bg-white/[0.1]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenBooking(b.id)}
                          className="h-9 rounded-xl border border-zinc-200/80 bg-white/70 px-3.5 text-xs font-semibold text-zinc-800 transition-colors hover:bg-zinc-100 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-100 dark:hover:bg-white/[0.1]"
                        >
                          التفاصيل
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={onOpenIntegration}
                        className="h-9 rounded-xl bg-[var(--brand-primary)] px-3.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
                      >
                        إصلاح الاتصال
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
