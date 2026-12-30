import { useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  CalendarClock,
  CheckCircle2,
  Clock,
  Database,
  Info,
  PhoneCall,
  RefreshCw,
  Server,
} from 'lucide-react';
import type {
  BookingSectionKey,
  DashboardMetrics,
  PriorityActionItem,
  SystemNotification,
  SystemSettings,
} from '../types';
import { formatCallNumber } from '../lib/phone';
import { formatArabicFullDate, getArabicGreeting } from '../lib/plainArabic';
import {
  formatArabicDuration,
  formatCountdownClock,
  formatDualZonedTimes,
  formatZonedClock,
  formatZonedDateTime,
} from '../lib/time';
import { AnimatedCounter } from './AnimatedCounter';

export interface RecentExtensionEntry {
  id: string;
  bookingId: string;
  bookingNumber: string;
  customerName: string;
  summary: string;
  actor: string;
  previousValue: string | null;
  newValue: string | null;
  createdAt: string;
}

export interface OverviewPayload {
  serverTimeUtc: string;
  metrics: DashboardMetrics;
  priorityQueue: PriorityActionItem[];
  upcomingSchedules: Array<{
    bookingId: string;
    bookingNumber: string;
    customerName: string;
    customerPhone: string;
    type: 'pickup' | 'dropoff';
    scheduledAt: string;
    deltaMs: number;
  }>;
  recentExtensions?: RecentExtensionEntry[];
  recentUpdates?: Array<{
    id: string;
    bookingNumber: string;
    customerName: string;
    bookingStatus: string;
    rawStatus: string;
    extensionStatus: string;
    sourceUpdatedAt: string;
  }>;
  chartDays: Array<{ dateKey: string; label: string; pickups: number; dropoffs: number }>;
  latestSync: { id: string; status: string; finishedAt?: string; addedCount: number; updatedCount: number } | null;
  syncNextAt?: string | null;
  activeSyncLock: { jobId: string; lockedAt: string } | null;
  systemStatus: {
    api: 'healthy' | 'down';
    database: 'healthy' | 'down';
    sync: 'healthy' | 'syncing' | 'degraded';
    lastSuccessfulSyncAt: string | null;
  };
  recentAlerts: SystemNotification[];
}

interface CommandCenterViewProps {
  overview: OverviewPayload | null;
  now: Date;
  settings: SystemSettings;
  onNavigateSection: (section: BookingSectionKey) => void;
  onOpenRequiredNow: () => void;
  onOpenBooking: (bookingId: string) => void;
  onOpenIntegration: () => void;
  onOpenHealth: () => void;
  onOpenSync: () => void;
  onOpenNotifications: () => void;
  onTriggerSyncNow: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  syncingNow: boolean;
}

function getUrgencyMeta(tier: PriorityActionItem['tier']) {
  if (tier <= 2) {
    return {
      label: 'عاجل',
      textClass: 'text-[#DF2531]',
      surfaceClass: 'glass-fluid-urgent',
      Icon: AlertTriangle,
    };
  }
  if (tier === 3 || tier === 4) {
    return {
      label: 'يحتاج متابعة',
      textClass: 'text-lime-700 dark:text-[#E3FBB0]',
      surfaceClass: 'glass-fluid-surface',
      Icon: Clock,
    };
  }
  return {
    label: 'معلومات',
    textClass: 'text-teal-700 dark:text-[#7EE8D0]',
    surfaceClass: 'glass-fluid-surface',
    Icon: Info,
  };
}

const DEFAULT_DASHBOARD_CARDS = [
  'todayBookings',
  'created',
  'pending',
  'todayPickups',
  'todayDropoffs',
  'overdue',
  'autoExtended',
];

export function CommandCenterView({
  overview,
  now,
  settings,
  onNavigateSection,
  onOpenRequiredNow,
  onOpenBooking,
  onOpenIntegration,
  onOpenHealth,
  onOpenSync,
  onOpenNotifications,
  onTriggerSyncNow,
  onToast,
  syncingNow,
}: CommandCenterViewProps) {
  const [rangeMode, setRangeMode] = useState<'today' | 'week' | 'month' | 'all'>('all');
  const tz = settings.schedule.primaryTimezone;
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '24h';
  const reduceMotion = settings.general.reduceMotion;

  if (!overview) {
    return (
      <div className="space-y-6">
        <div className="glass-panel h-28 animate-pulse rounded-2xl" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="glass-panel h-24 animate-pulse rounded-2xl" />
          ))}
        </div>
        <div className="glass-panel h-72 animate-pulse rounded-2xl" />
      </div>
    );
  }

  const m = overview.metrics;
  const greeting = getArabicGreeting(now, tz);
  const fullDate = formatArabicFullDate(now, tz);
  const hasUrgent = m.overdue > 0 || overview.systemStatus.api !== 'healthy';

  const riyadhClock = formatZonedClock(now, 'Asia/Riyadh', 'en-GB', clockFormat);
  const cairoClock = formatZonedClock(now, 'Africa/Cairo', 'en-GB', clockFormat);

  const cardMap: Record<
    string,
    {
      key: string;
      label: string;
      value: number;
      section: BookingSectionKey;
      sub: string;
      tone: 'neutral' | 'urgent' | 'warning' | 'info';
    }
  > = {
    todayBookings: {
      key: 'todayBookings',
      label: 'حجوزات اليوم',
      value: m.todayBookings,
      section: 'today',
      sub: 'نشاط اليوم',
      tone: 'neutral',
    },
    created: {
      key: 'created',
      label: 'تم الإنشاء',
      value: m.created,
      section: 'created',
      sub: 'أضيفت مؤخراً',
      tone: 'info',
    },
    pending: {
      key: 'pending',
      label: 'الحجوزات المعلقة',
      value: m.pending,
      section: 'pending',
      sub: 'تنتظر المراجعة',
      tone: m.pending > 0 ? 'warning' : 'neutral',
    },
    todayPickups: {
      key: 'todayPickups',
      label: 'استلام اليوم',
      value: m.todayPickups,
      section: 'overdue_pickup',
      sub: `${m.overduePickup} متأخر الآن`,
      tone: m.overduePickup > 0 ? 'urgent' : 'neutral',
    },
    todayDropoffs: {
      key: 'todayDropoffs',
      label: 'تسليم اليوم',
      value: m.todayDropoffs,
      section: 'overdue_dropoff',
      sub: `${m.overdueDropoff} متأخر الآن`,
      tone: m.overdueDropoff > 0 ? 'urgent' : 'neutral',
    },
    overdue: {
      key: 'overdue',
      label: 'الحجوزات المتأخرة',
      value: m.overdue,
      section: 'overdue',
      sub: 'تدخل فوري',
      tone: m.overdue > 0 ? 'urgent' : 'neutral',
    },
    autoExtended: {
      key: 'autoExtended',
      label: 'الحجوزات الممددة',
      value: m.autoExtended,
      section: 'auto_extended',
      sub: 'تم تمديدها',
      tone: m.autoExtended > 0 ? 'info' : 'neutral',
    },
  };

  const hiddenSet = new Set(settings.general.dashboardHiddenCards ?? []);
  const configuredOrder =
    settings.general.dashboardCardOrder && settings.general.dashboardCardOrder.length > 0
      ? settings.general.dashboardCardOrder
      : DEFAULT_DASHBOARD_CARDS;
  const orderedKeys = [
    ...configuredOrder.filter((k) => Boolean(cardMap[k])),
    ...DEFAULT_DASHBOARD_CARDS.filter((k) => !configuredOrder.includes(k)),
  ].filter((k) => !hiddenSet.has(k));

  const summaryCards = orderedKeys.map((k) => cardMap[k]);

  const topActions = overview.priorityQueue.slice(0, 5);
  const nextTimeline = overview.upcomingSchedules.slice(0, 6);

  const systemIndicators = [
    {
      label: 'Rental Gate API',
      ok: overview.systemStatus.api === 'healthy',
      statusText: overview.systemStatus.api === 'healthy' ? 'متصل' : 'يحتاج مراجعة',
      Icon: Server,
      onClick: onOpenIntegration,
    },
    {
      label: 'قاعدة البيانات',
      ok: overview.systemStatus.database === 'healthy',
      statusText: overview.systemStatus.database === 'healthy' ? 'تعمل بكفاءة' : 'مشكلة',
      Icon: Database,
      onClick: onOpenHealth,
    },
    {
      label: 'المزامنة',
      ok: overview.systemStatus.sync !== 'degraded',
      statusText:
        overview.systemStatus.sync === 'syncing'
          ? 'جارٍ التحديث'
          : overview.systemStatus.sync === 'degraded'
            ? 'فشل / متأخرة'
            : 'تعمل',
      Icon: RefreshCw,
      onClick: onOpenSync,
    },
    {
      label: 'الإشعارات',
      ok: true,
      statusText: m.unreadNotifications > 0 ? `${m.unreadNotifications} غير مقروء` : 'مستقرة',
      Icon: Bell,
      onClick: onOpenNotifications,
    },
  ];

  return (
    <div className="space-y-7">
      {/* Zone 1: Fluid Liquid Glass Mission Header */}
      <motion.section
        initial={reduceMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        className={`relative overflow-hidden rounded-[36px] p-6 sm:rounded-[44px] sm:p-7 ${
          hasUrgent ? 'glass-fluid-urgent' : 'glass-fluid-surface'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <span>{fullDate}</span>
              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">·</span>
              <span dir="ltr" className="font-mono tracking-[0.14em] text-[10px] uppercase text-zinc-400 dark:text-zinc-500">
                Mission Control
              </span>
            </div>
            <h2 className="font-display text-2xl font-extrabold tracking-tight text-zinc-950 sm:text-3xl dark:text-white">
              {greeting === 'أهلاً بك' ? 'أهلاً بك في' : `${greeting}، أهلاً بك في`}{' '}
              <span dir="ltr" className="text-brand">{settings.general.systemName}</span>
            </h2>
            <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              راقب كل حجز لحظة بلحظة ولا تفوّت أي موعد استلام أو تسليم.
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-sm">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                {hasUrgent ? (
                  <>
                    <AlertTriangle className="h-4 w-4 text-[#df2531]" />
                    <span className="text-[#df2531]">
                      توجد {m.overdue} حالات متأخرة تحتاج متابعة الآن
                    </span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    <span className="text-emerald-600 dark:text-emerald-400">
                      كل المواعيد والعمليات تحت السيطرة
                    </span>
                  </>
                )}
              </span>
              <span aria-hidden="true" className="hidden text-zinc-300 sm:inline dark:text-zinc-700">·</span>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                آخر تحديث:{' '}
                <span className="font-mono tabular-nums text-zinc-700 dark:text-zinc-200">
                  {overview.systemStatus.lastSuccessfulSyncAt
                    ? formatZonedDateTime(overview.systemStatus.lastSuccessfulSyncAt, tz, false, clockFormat)
                    : 'لم تتم بعد'}
                </span>
              </span>
              {overview.syncNextAt && (
                <>
                  <span aria-hidden="true" className="hidden text-zinc-300 sm:inline dark:text-zinc-700">·</span>
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">
                    التحديث التلقائي:{' '}
                    {new Date(overview.syncNextAt).getTime() - now.getTime() > 0 ? (
                      <span dir="ltr" className="font-mono tabular-nums text-zinc-700 dark:text-zinc-200">
                        {formatCountdownClock(new Date(overview.syncNextAt).getTime() - now.getTime())}
                      </span>
                    ) : (
                      <span className="font-medium text-emerald-600 dark:text-emerald-400">
                        مجدول الآن
                      </span>
                    )}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Dual Live Clocks in Mission Header */}
            <div className="flex items-center gap-2 rounded-2xl border border-zinc-200/80 bg-white/60 px-3.5 py-2 dark:border-white/10 dark:bg-white/[0.04]">
              {(tzDisplay === 'both' || tzDisplay === 'riyadh') && (
                <div className="text-center">
                  <div className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">السعودية</div>
                  <div dir="ltr" className="font-mono text-sm font-bold tabular-nums text-zinc-950 dark:text-white">
                    {riyadhClock.time}
                  </div>
                </div>
              )}
              {tzDisplay === 'both' && <div className="h-7 w-px bg-zinc-200 dark:bg-white/10" />}
              {(tzDisplay === 'both' || tzDisplay === 'cairo') && (
                <div className="text-center">
                  <div className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">مصر</div>
                  <div dir="ltr" className="font-mono text-sm font-bold tabular-nums text-zinc-950 dark:text-white">
                    {cairoClock.time}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={syncingNow}
              onClick={onTriggerSyncNow}
              className="glow-brand inline-flex h-11 items-center gap-2 rounded-2xl bg-brand px-5 text-sm font-bold text-white transition-all hover:opacity-95 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-4 w-4 ${syncingNow ? 'animate-spin' : ''}`} />
              <span>{syncingNow ? 'جارٍ التحديث...' : 'تحديث الآن'}</span>
            </button>
          </div>
        </div>
      </motion.section>

      {/* Zone 2: 7 Live Interactive Statistic Cards */}
      <section aria-label="إحصائيات لحظية" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-base font-bold text-zinc-950 dark:text-white">
            الإحصائيات اللحظية
          </h3>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-0.5 text-[11px] dark:border-white/10 dark:bg-white/[0.04]">
              {(
                [
                  { key: 'today', label: 'اليوم', count: m.todayBookings },
                  { key: 'week', label: 'الأسبوع', count: m.weekBookings },
                  { key: 'month', label: 'الشهر', count: m.monthBookings },
                  { key: 'all', label: 'الكل', count: m.total },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setRangeMode(opt.key);
                    onNavigateSection(opt.key);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold transition-colors whitespace-nowrap ${
                    rangeMode === opt.key
                      ? 'bg-[var(--brand-primary)] text-white'
                      : 'text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-white/[0.08]'
                  }`}
                >
                  <span>{opt.label}</span>
                  <span className="font-mono tabular-nums opacity-85">{opt.count}</span>
                </button>
              ))}
            </div>
            <span className="hidden text-[11px] text-zinc-500 sm:inline dark:text-zinc-400">
              اضغط على أي بطاقة لعرض الحجوزات المرتبطة
            </span>
          </div>
        </div>
        <div className="flex items-stretch gap-3 overflow-x-auto pb-1 lg:grid lg:grid-cols-4 xl:grid-cols-7 lg:overflow-visible">
          {summaryCards.map((card) => (
            <button
              key={card.key}
              type="button"
              onClick={() => onNavigateSection(card.section)}
              className={`group flex min-w-[144px] shrink-0 flex-col items-start rounded-[28px] p-4 text-right transition-all hover:-translate-y-0.5 lg:min-w-0 ${
                card.tone === 'urgent'
                  ? 'glass-fluid-urgent'
                  : 'glass-fluid-surface'
              }`}
            >
              <span className="text-[11px] font-semibold text-slate-600 dark:text-white/70">
                {card.label}
              </span>
              <AnimatedCounter
                value={card.value}
                reduceMotion={reduceMotion}
                className={`mt-2 font-mono text-2xl font-extrabold tracking-tight tabular-nums ${
                  card.tone === 'urgent'
                    ? 'text-[#DF2531]'
                    : card.tone === 'warning'
                      ? 'text-lime-700 dark:text-[#E3FBB0]'
                      : card.tone === 'info'
                        ? 'text-teal-700 dark:text-[#7EE8D0]'
                        : 'text-slate-950 dark:text-white'
                }`}
              />
              <span className="mt-1 text-[11px] text-slate-500 dark:text-white/55">{card.sub}</span>
            </button>
          ))}
        </div>

        {/* Fluid Operational Breakdown Ribbon */}
        <div className="glass-pill-dock flex items-center gap-2 overflow-x-auto rounded-[28px] p-2 sm:rounded-full">
          {[
            { label: 'إجمالي', value: m.total, section: 'all' as BookingSectionKey, cls: 'text-slate-950 dark:text-white' },
            { label: 'نشطة الآن', value: m.active, section: 'all' as BookingSectionKey, cls: 'text-teal-700 dark:text-[#7EE8D0]' },
            { label: 'استلام قادم', value: m.upcoming, section: 'week' as BookingSectionKey, cls: 'text-teal-800 dark:text-[#3CC4B4]' },
            { label: 'مكتملة', value: m.completed, section: 'all' as BookingSectionKey, cls: 'text-slate-700 dark:text-white/80' },
            { label: 'ملغية', value: m.cancelled, section: 'cancelled' as BookingSectionKey, cls: 'text-slate-500 dark:text-white/55' },
            { label: 'تحتاج انتباه', value: m.attention, section: 'overdue' as BookingSectionKey, cls: m.attention > 0 ? 'text-[#DF2531]' : 'text-[#7EE8D0]' },
          ].map((stat) => (
            <button
              key={stat.label}
              type="button"
              onClick={() => onNavigateSection(stat.section)}
              className="flex shrink-0 flex-1 items-center justify-between gap-2.5 rounded-full px-3.5 py-1.5 text-right transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07] whitespace-nowrap"
            >
              <span className="text-[11px] font-medium text-slate-500 dark:text-white/58">{stat.label}</span>
              <span className={`font-mono text-xs font-extrabold tabular-nums ${stat.cls}`}>{stat.value}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Zone 3: المطلوب الآن (Priority Operations Focal Anchor) */}
      <section aria-label="المطلوب الآن" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-bold text-zinc-950 dark:text-white">
              المطلوب الآن
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              مرتبة تلقائياً حسب درجة الاستعجال لاتخاذ القرار بسرعة
            </p>
          </div>
          {overview.priorityQueue.length > 5 && (
            <button
              type="button"
              onClick={onOpenRequiredNow}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand hover:underline"
            >
              <span>عرض الكل ({overview.priorityQueue.length})</span>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {topActions.length === 0 ? (
          <div className="glass-panel flex items-center gap-3 rounded-2xl px-6 py-8 text-sm text-zinc-600 dark:text-zinc-300">
            <CheckCircle2 className="h-5 w-5 text-emerald-500 shrink-0" />
            <span>لا توجد حجوزات متأخرة أو مهام عاجلة الآن — كل المواعيد في وقتها.</span>
          </div>
        ) : (
          <div className="space-y-2.5">
            {topActions.map((item) => {
              const meta = getUrgencyMeta(item.tier);
              const UrgencyIcon = meta.Icon;
              const b = item.booking;
              const liveDelta = item.targetTimestamp
                ? new Date(item.targetTimestamp).getTime() - now.getTime()
                : item.deltaMs;
              const isOverdue = item.tier === 1 || item.tier === 2 || liveDelta < 0;
              const call = b ? formatCallNumber(b.customerPhone, settings.calling) : null;

              return (
                <div
                  key={item.id}
                  className={`flex flex-col gap-4 rounded-[30px] px-5 py-4 transition-all sm:flex-row sm:items-center sm:justify-between ${meta.surfaceClass}`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className={`inline-flex items-center gap-1 font-bold ${meta.textClass}`}>
                        <UrgencyIcon className="h-3.5 w-3.5 shrink-0" />
                        <span>{meta.label}</span>
                      </span>
                      <span aria-hidden="true" className="text-zinc-300 dark:text-white/20">·</span>
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {item.tierLabel}
                      </span>
                      {b && (
                        <>
                          <span aria-hidden="true" className="text-zinc-300 dark:text-white/20">·</span>
                          <button
                            type="button"
                            dir="ltr"
                            onClick={() => onOpenBooking(b.id)}
                            className="font-mono font-bold text-zinc-950 hover:text-brand hover:underline dark:text-white"
                          >
                            #{b.bookingNumber}
                          </button>
                        </>
                      )}
                    </div>

                    <div className="text-sm font-semibold text-zinc-900 dark:text-white">
                      {b ? b.customerName : item.issueTitle}
                    </div>
                    <p className="text-xs text-zinc-600 dark:text-zinc-400">
                      {item.requiredAction}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 sm:shrink-0">
                    {item.targetTimestamp && b && (
                      <div className="text-right sm:text-left">
                        <div
                          dir="ltr"
                          className={`font-mono text-sm font-bold tabular-nums ${
                            isOverdue ? 'text-[#df2531]' : 'text-zinc-900 dark:text-zinc-100'
                          }`}
                        >
                          {formatCountdownClock(liveDelta)}
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          {isOverdue
                            ? `متأخر منذ ${formatArabicDuration(liveDelta)}`
                            : `متبقي ${formatArabicDuration(liveDelta)}`}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      {call?.telHref && (
                        <a
                          href={call.telHref}
                          onClick={() => onToast(`فتح الاتصال بالرقم ${call.dialString}`, 'info')}
                          aria-label={`اتصال بـ ${b?.customerName}`}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-brand px-3.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 whitespace-nowrap"
                        >
                          <PhoneCall className="h-3.5 w-3.5" />
                          <span>اتصال</span>
                        </a>
                      )}
                      {b ? (
                        <button
                          type="button"
                          onClick={() => onOpenBooking(b.id)}
                          className="inline-flex h-9 items-center rounded-xl border border-zinc-200 bg-white/80 px-3.5 text-xs font-semibold text-zinc-800 transition-colors hover:bg-zinc-50 dark:border-white/15 dark:bg-white/[0.06] dark:text-zinc-100 dark:hover:bg-white/[0.12] whitespace-nowrap"
                        >
                          التفاصيل
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={onOpenIntegration}
                          className="inline-flex h-9 items-center rounded-xl bg-brand px-3.5 text-xs font-semibold text-white"
                        >
                          تحديث البيانات
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Zone 4 & Zone 5: Upcoming Timeline + System Health Indicators */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="glass-fluid-surface rounded-[38px] p-6 lg:col-span-7">
          <div className="mb-5 flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-zinc-950 dark:text-white">
                المواعيد القادمة
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                خط زمني لأقرب عمليات الاستلام والتسليم بتوقيت السعودية ومصر
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection('today')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
            >
              <CalendarClock className="h-3.5 w-3.5" />
              <span>جدول اليوم</span>
            </button>
          </div>

          <div className="space-y-4">
            {nextTimeline.map((item, idx) => {
              const delta = new Date(item.scheduledAt).getTime() - now.getTime();
              const overdue = delta < 0;
              const isPickup = item.type === 'pickup';
              const call = formatCallNumber(item.customerPhone, settings.calling);
              const dualTimes = formatDualZonedTimes(item.scheduledAt, tzDisplay, clockFormat);

              return (
                <div
                  key={`${item.bookingId}-${item.type}`}
                  className="relative flex items-start gap-4"
                >
                  <div className="flex flex-col items-center">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                        overdue
                          ? 'border-[#df2531]/40 bg-[#df2531]/15 text-[#df2531]'
                          : isPickup
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-500'
                            : 'border-sky-500/35 bg-sky-500/10 text-sky-400'
                      }`}
                    >
                      {isPickup ? (
                        <ArrowDownLeft className="h-4 w-4" />
                      ) : (
                        <ArrowUpRight className="h-4 w-4" />
                      )}
                    </div>
                    {idx < nextTimeline.length - 1 && (
                      <div className="mt-1.5 h-6 w-px bg-zinc-200 dark:bg-white/10" />
                    )}
                  </div>

                  <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 pt-0.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span
                          className={
                            overdue
                              ? 'font-bold text-[#df2531]'
                              : isPickup
                                ? 'font-bold text-amber-600 dark:text-amber-400'
                                : 'font-bold text-sky-600 dark:text-sky-400'
                          }
                        >
                          {isPickup ? 'استلام' : 'تسليم'}
                        </span>
                        <span aria-hidden="true" className="text-zinc-400">·</span>
                        <button
                          type="button"
                          dir="ltr"
                          onClick={() => onOpenBooking(item.bookingId)}
                          className="font-mono font-bold text-zinc-900 hover:text-brand hover:underline dark:text-white"
                        >
                          #{item.bookingNumber}
                        </button>
                      </div>
                      <div className="mt-0.5 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {item.customerName}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                        {dualTimes.map((t) => (
                          <span key={t.timeZone} className="inline-flex items-center gap-1">
                            <span>{t.label}:</span>
                            <span dir="ltr" className="font-mono tabular-nums">
                              {t.formatted}
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <div
                        dir="ltr"
                        className={`font-mono text-xs font-bold tabular-nums ${
                          overdue ? 'text-[#df2531]' : 'text-zinc-700 dark:text-zinc-200'
                        }`}
                      >
                        {formatCountdownClock(delta)}
                      </div>
                      {call.telHref && (
                        <a
                          href={call.telHref}
                          aria-label={`اتصال بـ ${item.customerName}`}
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition-colors hover:border-[#df2531] hover:text-[#df2531] dark:border-white/10 dark:text-zinc-300"
                        >
                          <PhoneCall className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="glass-fluid-surface rounded-[38px] p-6 lg:col-span-5">
          <div className="mb-5">
            <h3 className="font-display text-base font-bold text-zinc-950 dark:text-white">
              حالة النظام
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              اضغط على أي مؤشر للانتقال إلى صفحة إدارته
            </p>
          </div>

          <div className="space-y-2.5">
            {systemIndicators.map((ind) => {
              const Icon = ind.Icon;
              return (
                <button
                  key={ind.label}
                  type="button"
                  onClick={ind.onClick}
                  className="flex w-full items-center justify-between gap-3 rounded-2xl border border-zinc-200/80 bg-white/50 px-4 py-3.5 text-right transition-colors hover:bg-zinc-50 dark:border-white/10 dark:bg-white/[0.03] dark:hover:bg-white/[0.07]"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-100 text-zinc-600 dark:bg-white/[0.06] dark:text-zinc-300">
                      <Icon className="h-4 w-4" />
                    </div>
                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      {ind.label}
                    </span>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      ind.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#df2531]'
                    }`}
                  >
                    {ind.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    <span>{ind.statusText}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Zone 6: 7-Day Activity Chart + Recently Updated Bookings */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="glass-fluid-surface rounded-[38px] p-6 lg:col-span-7">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-zinc-950 dark:text-white">
                حركة الاستلام والتسليم (7 أيام)
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                توزيع العمليات وفق المنطقة الزمنية الأساسية ({tz})
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#df2531]" /> استلام
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-sky-500" /> تسليم
              </span>
            </div>
          </div>

          {(() => {
            const maxVal = Math.max(
              1,
              ...(overview.chartDays ?? []).flatMap((d) => [d.pickups, d.dropoffs]),
            );
            return (
              <div className="grid grid-cols-7 items-end gap-2 pt-3" style={{ minHeight: '150px' }}>
                {(overview.chartDays ?? []).map((day) => {
                  const pPct = Math.round((day.pickups / maxVal) * 100);
                  const dPct = Math.round((day.dropoffs / maxVal) * 100);
                  return (
                    <div key={day.dateKey} className="flex flex-col items-center gap-2">
                      <div className="flex h-28 w-full items-end justify-center gap-1.5">
                        <div
                          title={`استلام: ${day.pickups}`}
                          className="w-3 rounded-t-md bg-[#df2531]/85 transition-all hover:bg-[#df2531]"
                          style={{ height: `${Math.max(day.pickups > 0 ? 12 : 3, pPct)}%` }}
                        />
                        <div
                          title={`تسليم: ${day.dropoffs}`}
                          className="w-3 rounded-t-md bg-sky-500/85 transition-all hover:bg-sky-400"
                          style={{ height: `${Math.max(day.dropoffs > 0 ? 12 : 3, dPct)}%` }}
                        />
                      </div>
                      <div className="text-center">
                        <div className="flex items-center justify-center gap-2 font-mono text-[10px] font-bold tabular-nums">
                          <span className="text-[#df2531]" title={`استلام: ${day.pickups}`}>{day.pickups}</span>
                          <span className="text-sky-400" title={`تسليم: ${day.dropoffs}`}>{day.dropoffs}</span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                          {day.label}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </section>

        <section className="glass-fluid-surface rounded-[38px] p-6 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-zinc-950 dark:text-white">
                أحدث التحديثات
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                آخر الحجوزات المحدثة من المصدر أو فريق العمليات
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection('all')}
              className="text-xs font-semibold text-brand hover:underline"
            >
              عرض الكل
            </button>
          </div>
          <div className="divide-y divide-zinc-200/70 dark:divide-white/10">
            {(overview.recentUpdates ?? []).length === 0 ? (
              <p className="py-8 text-center text-xs text-zinc-500">لا توجد تحديثات مسجلة بعد.</p>
            ) : (
              (overview.recentUpdates ?? []).map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => onOpenBooking(u.id)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-right transition-colors hover:bg-zinc-50/70 dark:hover:bg-white/[0.04]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span dir="ltr" className="font-mono font-bold text-zinc-950 dark:text-white">
                        #{u.bookingNumber}
                      </span>
                      <span dir="ltr" className="font-mono text-[10px] text-zinc-400">
                        {u.rawStatus}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-zinc-600 dark:text-zinc-300">
                      {u.customerName}
                    </div>
                  </div>
                  <span dir="ltr" className="shrink-0 font-mono text-[10px] text-zinc-500 tabular-nums">
                    {formatZonedDateTime(u.sourceUpdatedAt, tz, false, clockFormat)}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
