import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowUpRight,
  Clock,
  Eye,
  EyeOff,
  History,
  List,
  Pause,
  PhoneCall,
  Play,
  Radar,
  RefreshCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Booking, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import { computeHistoricalOverdueSummary } from '../lib/bookingRules';
import { getExtensionSummary, getOperationalStatusLabel } from '../lib/bookingCopy';
import { formatCallNumber } from '../lib/phone';
import {
  RADAR_CATEGORY_META,
  RADAR_FILTER_ORDER,
  classifyRadarBlips,
  countRadarCategories,
  getRadarRingLabels,
  spreadRadarBlips,
  type RadarCategory,
} from '../lib/radar';
import { formatCountdownClock, formatDualZonedTimes } from '../lib/time';
import { FluidRadarInstrument } from './FluidRadarInstrument';
import { GlassDropdown } from './GlassDropdown';
import { RadarSkeleton } from './Skeleton';

interface RadarViewProps {
  settings: SystemSettings;
  now: Date;
  onOpenBooking: (bookingId: string, preview?: Booking) => void;
  onOpenHistoricalOverdue?: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  refreshTick: number;
}

const RADAR_ITEMS_VISIBLE_KEY = 'topgun.radar.itemsVisible.v1';

function readRadarItemsVisible(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    const saved = window.localStorage.getItem(RADAR_ITEMS_VISIBLE_KEY);
    if (saved === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function RadarView({
  settings,
  now,
  onOpenBooking,
  onOpenHistoricalOverdue,
  onToast,
  refreshTick,
}: RadarViewProps) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'radar' | 'timeline'>('radar');
  const [rangeHours, setRangeHours] = useState<number>(settings.monitor?.radarRangeHours ?? 24);
  const [activeCategory, setActiveCategory] = useState<'all' | RadarCategory>('all');
  const [hideLowPriority, setHideLowPriority] = useState(false);
  const [radarItemsVisible, setRadarItemsVisible] = useState<boolean>(readRadarItemsVisible);
  const [speed, setSpeed] = useState<'slow' | 'normal' | 'fast'>(
    settings.monitor?.radarSpeed ?? 'normal',
  );
  const [sweepPaused, setSweepPaused] = useState(false);
  const [radarZoom, setRadarZoom] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const toggleRadarItemsVisible = useCallback(() => {
    setRadarItemsVisible((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(RADAR_ITEMS_VISIBLE_KEY, String(next));
      } catch {
        // Ignore storage errors (private browsing / quota).
      }
      return next;
    });
  }, []);

  const reduceMotion = settings.general.reduceMotion;
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '12h';

  const loadBookings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ items: Booking[] }>(
        '/api/bookings?section=all&page=1&pageSize=200',
      );
      setBookings(data.items);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحميل بيانات رادار الحجوزات', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    loadBookings();
  }, [loadBookings, refreshTick]);

  const primaryTz = settings.schedule.primaryTimezone || 'Asia/Riyadh';

  // Separate summary for historical overdue reservations (previous months/years)
  const historicalSummary = useMemo(
    () => computeHistoricalOverdueSummary(bookings, now, primaryTz),
    [bookings, now, primaryTz],
  );

  // All unfiltered blips for current operational radar (historical months excluded from live radar clutter)
  const allBlipsInWindow = useMemo(
    () =>
      classifyRadarBlips(bookings, now, {
        rangeHours,
        category: 'all',
        hideLowPriority,
        timeZone: primaryTz,
        excludeHistoricalOverdue: true,
      }),
    [bookings, now, rangeHours, hideLowPriority, primaryTz],
  );

  const categoryCounts = useMemo(
    () => countRadarCategories(allBlipsInWindow),
    [allBlipsInWindow],
  );

  const visibleBlips = useMemo(() => {
    const filtered =
      activeCategory === 'all'
        ? allBlipsInWindow
        : allBlipsInWindow.filter((item) => item.category === activeCategory);
    return spreadRadarBlips(filtered);
  }, [allBlipsInWindow, activeCategory]);

  const timelineItems = useMemo(
    () => [...visibleBlips].sort((a, b) => a.deltaMs - b.deltaMs).slice(0, 24),
    [visibleBlips],
  );

  const activeBlip = useMemo(
    () =>
      visibleBlips.find((item) => item.id === (hoveredId ?? selectedId)) ??
      allBlipsInWindow.find((item) => item.id === selectedId) ??
      null,
    [visibleBlips, allBlipsInWindow, hoveredId, selectedId],
  );

  const ringLabels = getRadarRingLabels(rangeHours);
  const overdueTotal = categoryCounts.overdue ?? 0;
  const deadlineTotal = categoryCounts.deadline_soon ?? 0;
  const pickupTotal = categoryCounts.pickup_soon ?? 0;
  const dropoffTotal = categoryCounts.dropoff_soon ?? 0;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Slim Floating Spatial Command Header (No Heavy Box) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <span
              className={`flex h-9 w-9 items-center justify-center rounded-full border backdrop-blur-xl ${
                overdueTotal > 0
                  ? 'border-[#DF2531]/40 bg-[#DF2531]/14 text-[#DF2531]'
                  : 'border-[#7EE8D0]/35 bg-[#3CC4B4]/12 text-[#0f766e] dark:text-[#7EE8D0]'
              }`}
            >
              <Radar className="h-4.5 w-4.5" />
            </span>
            <div>
              <h1 className="tg-page-title text-slate-950 dark:text-white">
                رادار الحجوزات المكاني
              </h1>
              <p className="text-xs text-slate-500 dark:text-white/62">
                {!radarItemsVisible
                  ? 'الحجوزات مخفية بصرياً من الرادار — المزامنة والمراقبة والتنبيهات مستمرة في الخلفية'
                  : overdueTotal > 0
                    ? `${overdueTotal} حالات حرجة في القلب الداخلي · ${visibleBlips.length} حجز ضمن نطاق ${rangeHours} ساعة`
                    : `جميع العمليات مستقرة · ${visibleBlips.length} حجز ضمن نطاق ${rangeHours} ساعة`}
              </p>
            </div>
          </div>
        </div>

        {/* Floating Pill Control Dock */}
        <div className="glass-pill-dock flex w-full flex-wrap items-center justify-between gap-1.5 rounded-[26px] p-1.5 sm:w-auto sm:justify-start sm:rounded-full">
          {/* Radar / Timeline Switch */}
          <div className="inline-flex items-center rounded-full bg-black/[0.05] p-0.5 dark:bg-white/[0.06]">
            <button
              type="button"
              onClick={() => setViewMode('radar')}
              className={`relative inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                viewMode === 'radar'
                  ? 'text-white'
                  : 'text-slate-600 hover:text-slate-950 dark:text-white/70 dark:hover:text-white'
              }`}
            >
              {viewMode === 'radar' && (
                <motion.span
                  layoutId="radar-mode-pill"
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  className="glass-btn-primary absolute inset-0 -z-10 rounded-full"
                  aria-hidden="true"
                />
              )}
              <Radar className="relative z-10 h-3.5 w-3.5" />
              <span className="relative z-10">الرادار</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('timeline')}
              className={`relative inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                viewMode === 'timeline'
                  ? 'text-white'
                  : 'text-slate-600 hover:text-slate-950 dark:text-white/70 dark:hover:text-white'
              }`}
            >
              {viewMode === 'timeline' && (
                <motion.span
                  layoutId="radar-mode-pill"
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  className="glass-btn-primary absolute inset-0 -z-10 rounded-full"
                  aria-hidden="true"
                />
              )}
              <List className="relative z-10 h-3.5 w-3.5" />
              <span className="relative z-10">الجدول الزمني</span>
            </button>
          </div>

          <GlassDropdown<string>
            size="sm"
            ariaLabel="نطاق الرادار الزمني"
            value={String(rangeHours)}
            onChange={(val) => setRangeHours(Number(val))}
            triggerClassName="rounded-full border-transparent bg-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
            options={[
              { value: '6', label: '6 ساعات' },
              { value: '12', label: '12 ساعة' },
              { value: '24', label: '24 ساعة' },
              { value: '72', label: '3 أيام' },
              { value: '168', label: '7 أيام' },
            ]}
          />

          <GlassDropdown<'slow' | 'normal' | 'fast'>
            size="sm"
            ariaLabel="سرعة المسح"
            value={speed}
            onChange={setSpeed}
            triggerClassName="rounded-full border-transparent bg-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
            options={[
              { value: 'slow', label: 'هادئ' },
              { value: 'normal', label: 'متوازن' },
              { value: 'fast', label: 'سريع' },
            ]}
          />

          <button
            type="button"
            onClick={() => setSweepPaused((v) => !v)}
            aria-label={sweepPaused ? 'استئناف المسح' : 'إيقاف المسح'}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
              sweepPaused
                ? 'bg-amber-400/18 text-amber-600 dark:text-amber-300'
                : 'text-slate-700 hover:bg-black/[0.05] dark:text-[#7EE8D0] dark:hover:bg-white/[0.08]'
            }`}
          >
            {sweepPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span>{sweepPaused ? 'استئناف' : 'إيقاف'}</span>
          </button>

          <button
            type="button"
            onClick={toggleRadarItemsVisible}
            aria-pressed={!radarItemsVisible}
            data-testid="radar-visibility-toggle"
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
              !radarItemsVisible
                ? 'bg-[#3CC4B4]/20 text-[#0f766e] dark:text-[#7EE8D0]'
                : 'text-slate-700 hover:bg-black/[0.05] dark:text-white/85 dark:hover:bg-white/[0.08]'
            }`}
          >
            {radarItemsVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{radarItemsVisible ? 'إخفاء الحجوزات' : 'إظهار الحجوزات'}</span>
          </button>

          <button
            type="button"
            onClick={() => setHideLowPriority((v) => !v)}
            aria-label="وضع التركيز على الحالات الأهم"
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
              hideLowPriority
                ? 'bg-[#DF2531]/16 text-[#DF2531]'
                : 'text-slate-700 hover:bg-black/[0.05] dark:text-white/75 dark:hover:bg-white/[0.08]'
            }`}
          >
            {hideLowPriority ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>تركيز</span>
          </button>

          <button
            type="button"
            onClick={loadBookings}
            aria-label="تحديث الرادار"
            className="glass-icon-orb flex h-8 w-8 items-center justify-center rounded-full text-slate-700 dark:text-white/80"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Organic Filter Ribbon (scrollable on mobile, never wraps into clutter) */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setActiveCategory('all')}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
            activeCategory === 'all'
              ? 'glass-btn-primary'
              : 'glass-metric-capsule text-slate-700 dark:text-white/78'
          }`}
        >
          <span>الكل</span>
          <span className="font-mono tabular-nums opacity-85">{categoryCounts.all}</span>
        </button>
        {RADAR_FILTER_ORDER.filter((cat) => categoryCounts[cat] > 0 || activeCategory === cat).map(
          (cat) => {
            const meta = RADAR_CATEGORY_META[cat];
            const isSelected = activeCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory((prev) => (prev === cat ? 'all' : cat))}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
                  isSelected
                    ? 'glass-btn-primary'
                    : 'glass-metric-capsule text-slate-700 dark:text-white/78'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor: isSelected ? '#FFFFFF' : meta.hex,
                    boxShadow: isSelected ? undefined : `0 0 8px ${meta.glowRgba}`,
                  }}
                />
                <span>{meta.label}</span>
                <span className="font-mono tabular-nums opacity-75">{categoryCounts[cat]}</span>
              </button>
            );
          },
        )}
      </div>

      {/* Main Content Area */}
      {loading && bookings.length === 0 ? (
        <RadarSkeleton />
      ) : (
        <AnimatePresence mode="wait">
          {viewMode === 'radar' ? (
            <motion.div
              key="radar-stage"
              initial={{ opacity: 0, scale: 0.985, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.985, y: -6 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              className={`relative rounded-[44px] px-3 py-4 sm:rounded-[58px] sm:px-6 sm:py-5 lg:py-6 ${
                overdueTotal > 0 ? 'glass-radar-cradle-alert' : 'glass-radar-cradle'
              }`}
            >
              {/* Soft Asymmetric Ambient Glow Blobs inside Cradle */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-12 right-[18%] h-56 w-56 rounded-full opacity-20 blur-3xl"
                style={{ backgroundColor: overdueTotal > 0 ? '#DF2531' : '#3CC4B4' }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-16 left-[14%] h-64 w-64 rounded-full bg-[#3CC4B4] opacity-14 blur-3xl"
              />

              <div className="relative z-10 grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
                {/* Centerpiece Circular Holographic Radar */}
                <div className="flex flex-col items-center gap-4 lg:col-span-7 xl:col-span-8">
                  <FluidRadarInstrument
                    blips={radarItemsVisible ? visibleBlips : []}
                    ringLabels={ringLabels}
                    speed={speed}
                    paused={sweepPaused}
                    reduceMotion={reduceMotion}
                    zoom={radarZoom}
                    selectedId={radarItemsVisible ? selectedId : null}
                    hoveredId={radarItemsVisible ? hoveredId : null}
                    onSelect={(id) => setSelectedId((prev) => (prev === id ? null : id))}
                    onHover={setHoveredId}
                    testId="main-radar-instrument"
                  />

                  {/* Subtle Floating Zoom & Legend Capsule Below Radar */}
                  <div className="glass-pill-dock flex flex-wrap items-center justify-center gap-2.5 rounded-[24px] px-4 py-1.5 text-[11px] sm:rounded-full">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setRadarZoom((z) => Math.max(0.85, Number((z - 0.1).toFixed(2))))}
                        aria-label="تصغير الرادار"
                        disabled={radarZoom <= 0.85}
                        className="rounded-full p-1 text-slate-600 transition-colors hover:bg-black/[0.06] disabled:opacity-35 dark:text-white/75 dark:hover:bg-white/[0.1]"
                      >
                        <ZoomOut className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setRadarZoom(1)}
                        className="px-1.5 font-mono text-[10.5px] font-bold text-slate-700 tabular-nums dark:text-[#7EE8D0]"
                      >
                        {Math.round(radarZoom * 100)}%
                      </button>
                      <button
                        type="button"
                        onClick={() => setRadarZoom((z) => Math.min(1.3, Number((z + 0.1).toFixed(2))))}
                        aria-label="تكبير الرادار"
                        disabled={radarZoom >= 1.3}
                        className="rounded-full p-1 text-slate-600 transition-colors hover:bg-black/[0.06] disabled:opacity-35 dark:text-white/75 dark:hover:bg-white/[0.1]"
                      >
                        <ZoomIn className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <span aria-hidden="true" className="h-3.5 w-px bg-black/10 dark:bg-white/14" />

                    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-slate-600 dark:text-white/68">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[#DF2531]" />
                        <span>حرج</span>
                        <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">{overdueTotal}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[#E3FBB0]" />
                        <span>عاجل قادم</span>
                        <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">{deadlineTotal}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[#7EE8D0]" />
                        <span>استلام</span>
                        <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">{pickupTotal}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[#3CC4B4]" />
                        <span>تسليم</span>
                        <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">{dropoffTotal}</span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Flowing Asymmetrical Side Intelligence Stream (Zero Heavy Nested Boxes) */}
                <div className="flex flex-col gap-5 lg:col-span-5 xl:col-span-4">
                  {/* Contextual Selected / Hovered Preview */}
                  <AnimatePresence mode="wait">
                    {radarItemsVisible && activeBlip ? (
                      <motion.div
                        key={`insp-${activeBlip.id}`}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                        className={`rounded-[32px] p-5 ${
                          activeBlip.isCritical ? 'glass-fluid-urgent' : 'glass-fluid-surface'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <span
                              className={`text-[11px] font-bold ${RADAR_CATEGORY_META[activeBlip.category].textClass}`}
                            >
                              {RADAR_CATEGORY_META[activeBlip.category].label} · {activeBlip.label}
                            </span>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <h2
                                dir="ltr"
                                className="text-right font-mono text-xl font-extrabold text-slate-950 dark:text-white"
                              >
                                #{activeBlip.booking.bookingNumber}
                              </h2>
                              {(activeBlip.booking.officialStatus ?? activeBlip.booking.rawStatus) && (
                                <span
                                  dir="auto"
                                  className="inline-flex items-center rounded-full border border-[#3CC4B4]/35 bg-[#3CC4B4]/12 px-2 py-0.5 text-[10px] font-bold text-[#0f766e] dark:text-[#7EE8D0]"
                                >
                                  {activeBlip.booking.officialStatus ?? activeBlip.booking.rawStatus}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-sm font-semibold text-slate-800 dark:text-white/88">
                              {activeBlip.booking.customerName}
                            </div>
                          </div>
                          {selectedId && (
                            <button
                              type="button"
                              onClick={() => setSelectedId(null)}
                              aria-label="إغلاق المعاينة"
                              className="glass-icon-orb flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-500 dark:text-white/65"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          )}
                        </div>

                        <div className="mt-4 divide-y divide-black/[0.06] text-xs dark:divide-white/[0.08]">
                          <div className="flex items-center justify-between py-2">
                            <span className="text-slate-500 dark:text-white/58">العداد الزمني</span>
                            <span
                              dir="ltr"
                              className={`font-mono text-sm font-extrabold tabular-nums ${
                                activeBlip.deltaMs < 0
                                  ? 'text-[#DF2531]'
                                  : 'text-teal-700 dark:text-[#7EE8D0]'
                              }`}
                            >
                              {formatCountdownClock(activeBlip.deltaMs)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between py-2">
                            <span className="text-slate-500 dark:text-white/58">الحالة التشغيلية</span>
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {getOperationalStatusLabel(activeBlip.booking, now).label}
                            </span>
                          </div>
                          <div className="flex items-center justify-between py-2">
                            <span className="text-slate-500 dark:text-white/58">التمديدات</span>
                            <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-white">
                              {getExtensionSummary(activeBlip.booking).count}
                            </span>
                          </div>
                          {formatDualZonedTimes(
                            activeBlip.targetTimestamp,
                            tzDisplay,
                            clockFormat,
                          ).map((t) => (
                            <div key={t.timeZone} className="flex items-center justify-between py-2">
                              <span className="text-slate-500 dark:text-white/58">{t.label}</span>
                              <span
                                dir="ltr"
                                className="font-mono text-[11px] tabular-nums text-slate-800 dark:text-white/86"
                              >
                                {t.formatted}
                              </span>
                            </div>
                          ))}
                        </div>

                        <div className="mt-4 flex items-center gap-2">
                          {formatCallNumber(activeBlip.booking.customerPhone, settings.calling)
                            .telHref && (
                            <a
                              href={
                                formatCallNumber(activeBlip.booking.customerPhone, settings.calling)
                                  .telHref!
                              }
                              className="glass-btn-primary inline-flex flex-1 items-center justify-center gap-1.5 rounded-full py-2.5 text-xs font-bold"
                            >
                              <PhoneCall className="h-3.5 w-3.5" />
                              <span>اتصال</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenBooking(activeBlip.booking.id)}
                            className="glass-btn inline-flex flex-1 items-center justify-center gap-1.5 rounded-full py-2.5 text-xs font-bold text-slate-900 dark:text-white"
                          >
                            <span>فتح التفاصيل</span>
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </motion.div>
                    ) : (
                      <motion.div
                        key="insp-empty"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="glass-fluid-surface rounded-[30px] px-5 py-6 text-center text-xs leading-relaxed text-slate-600 dark:text-white/62"
                      >
                        مرّر المؤشر أو اضغط على أي نقطة داخل الرادار لمعاينة بيانات الحجز الفعلية وموعده فوراً.
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Flowing Nearest Active Targets (Hairline separated, airy) */}
                  <div className="glass-fluid-surface rounded-[34px] p-5">
                    <div className="mb-3 flex items-center justify-between gap-2 px-1">
                      <h3 className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                        <Clock className="h-3.5 w-3.5 text-[#3CC4B4]" />
                        <span>أقرب الحالات في النطاق</span>
                      </h3>
                      <span className="font-mono text-[11px] font-semibold text-slate-500 tabular-nums dark:text-white/55">
                        {radarItemsVisible ? visibleBlips.length : 'مخفي'}
                      </span>
                    </div>

                    {!radarItemsVisible ? (
                      <div
                        data-testid="radar-hidden-state"
                        className="flex flex-col items-center justify-center gap-2.5 py-8 text-center"
                      >
                        <EyeOff className="h-6 w-6 text-slate-400 dark:text-white/40" />
                        <p className="text-xs font-semibold text-slate-700 dark:text-white/80">
                          الحجوزات مخفية من عرض الرادار حالياً
                        </p>
                        <p className="max-w-[240px] text-[11px] leading-relaxed text-slate-500 dark:text-white/55">
                          تستمر المزامنة والمراقبة والإشعارات في الخلفية بشكل طبيعي دون تأثر.
                        </p>
                        <button
                          type="button"
                          onClick={toggleRadarItemsVisible}
                          className="glass-btn inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>إظهار الحجوزات</span>
                        </button>
                      </div>
                    ) : visibleBlips.length === 0 ? (
                      <p className="py-8 text-center text-xs text-slate-500 dark:text-white/55">
                        لا توجد حجوزات مطابقة ضمن هذا النطاق الزمني.
                      </p>
                    ) : (
                      <div className="max-h-[260px] divide-y divide-black/[0.06] overflow-y-auto pl-1 dark:divide-white/[0.07]">
                        {visibleBlips.slice(0, 14).map((blip) => {
                          const meta = RADAR_CATEGORY_META[blip.category];
                          const isSelected = blip.id === selectedId;
                          return (
                            <button
                              key={blip.id}
                              type="button"
                              onMouseEnter={() => setHoveredId(blip.id)}
                              onMouseLeave={() => setHoveredId(null)}
                              onClick={() => setSelectedId((prev) => (prev === blip.id ? null : blip.id))}
                              className={`flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-2.5 text-right text-xs transition-colors ${
                                isSelected
                                  ? 'bg-[#DF2531]/14 text-slate-950 dark:text-white'
                                  : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.055]'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span
                                    aria-hidden="true"
                                    className="h-2 w-2 shrink-0 rounded-full"
                                    style={{
                                      backgroundColor: meta.hex,
                                      boxShadow: `0 0 8px ${meta.glowRgba}`,
                                    }}
                                  />
                                  <span
                                    dir="ltr"
                                    className="font-mono font-bold text-slate-950 dark:text-white"
                                  >
                                    #{blip.booking.bookingNumber}
                                  </span>
                                </div>
                                <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-white/58">
                                  {blip.booking.customerName}
                                </div>
                              </div>
                              <div className="shrink-0 text-left">
                                <span
                                  dir="ltr"
                                  className={`block font-mono text-[11px] font-bold tabular-nums ${
                                    blip.deltaMs < 0 ? 'text-[#DF2531]' : meta.textClass
                                  }`}
                                >
                                  {formatCountdownClock(blip.deltaMs)}
                                </span>
                                <span className={`mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold ${meta.textClass}`}>
                                  {blip.category === 'overdue' && <AlertTriangle className="h-2.5 w-2.5" />}
                                  <span>{meta.shortLabel}</span>
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          ) : (
            /* Fluid Chronological Timeline View */
            <motion.section
              key="timeline-stage"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              aria-label="التسلسل الزمني للرادار"
              className="glass-fluid-surface rounded-[42px] p-6 sm:p-8"
            >
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="tg-section-title text-slate-950 dark:text-white">
                    التسلسل الزمني التشغيلي
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-white/58">
                    ترتيب مباشر للمتأخرات، المواعيد العاجلة القادمة، والتمديدات الفعلية.
                  </p>
                </div>
                <span className="font-mono text-xs font-semibold text-teal-700 tabular-nums dark:text-[#7EE8D0]">
                  {radarItemsVisible ? `${timelineItems.length} حالة` : 'مخفي'}
                </span>
              </div>

              {!radarItemsVisible ? (
                <div className="flex flex-col items-center justify-center gap-2.5 py-12 text-center">
                  <EyeOff className="h-6 w-6 text-slate-400 dark:text-white/40" />
                  <p className="text-xs font-semibold text-slate-700 dark:text-white/80">
                    الحجوزات مخفية من عرض الرادار حالياً
                  </p>
                  <button
                    type="button"
                    onClick={toggleRadarItemsVisible}
                    className="glass-btn inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>إظهار الحجوزات</span>
                  </button>
                </div>
              ) : timelineItems.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500 dark:text-white/55">
                  لا توجد أحداث ضمن النطاق الحالي.
                </p>
              ) : (
                <ol className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                  {timelineItems.map((item) => {
                    const meta = RADAR_CATEGORY_META[item.category];
                    const dual = formatDualZonedTimes(
                      item.targetTimestamp,
                      tzDisplay,
                      clockFormat,
                    );
                    return (
                      <li key={`tl-${item.id}`} className="py-2 first:pt-0 last:pb-0">
                        <button
                          type="button"
                          onClick={() => onOpenBooking(item.booking.id)}
                          className="flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl px-3 py-3 text-right transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.055]"
                        >
                          <div className="flex min-w-0 items-center gap-3.5">
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{
                                backgroundColor: meta.hex,
                                boxShadow: `0 0 10px ${meta.glowRgba}`,
                              }}
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className={`font-bold ${meta.textClass}`}>{meta.label}</span>
                                <span aria-hidden="true" className="text-slate-400 dark:text-white/25">
                                  ·
                                </span>
                                <span
                                  dir="ltr"
                                  className="font-mono font-bold text-slate-950 dark:text-white"
                                >
                                  #{item.booking.bookingNumber}
                                </span>
                                <span className="truncate font-semibold text-slate-700 dark:text-white/85">
                                  {item.booking.customerName}
                                </span>
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-[11px] text-slate-500 dark:text-white/55">
                                <span>{item.label}</span>
                                {dual.map((t) => (
                                  <span key={t.timeZone}>
                                    · {t.label}:{' '}
                                    <span dir="ltr" className="font-mono tabular-nums">
                                      {t.formatted}
                                    </span>
                                  </span>
                                ))}
                              </div>
                            </div>
                          </div>
                          <span
                            dir="ltr"
                            className={`shrink-0 font-mono text-xs font-extrabold tabular-nums ${
                              item.deltaMs < 0
                                ? 'text-[#DF2531]'
                                : 'text-teal-700 dark:text-[#7EE8D0]'
                            }`}
                          >
                            {formatCountdownClock(item.deltaMs)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </motion.section>
          )}
        </AnimatePresence>
      )}

      {/* Separate Historical Overdue Monitoring Panel (Does NOT clutter live current radar) */}
      <section
        aria-label="مراقبة المتأخرات من الأشهر الماضية"
        className="glass-fluid-surface rounded-[30px] p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-[#DF2531]/35 bg-[#DF2531]/14 text-[#DF2531]">
              <History className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-slate-950 dark:text-white">
                مراقبة المتأخرات من الأشهر الماضية
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-white/60">
                تُعرض المتأخرات التاريخية في لوحة منفصلة حتى يبقى الرادار الحالي مخصصاً لمتابعة الشهر الحالي والأحداث القادمة.
              </p>
            </div>
          </div>

          {onOpenHistoricalOverdue && (
            <button
              type="button"
              onClick={onOpenHistoricalOverdue}
              className="glass-btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold text-white"
            >
              <span>فتح حجوزات متأخرة من الأشهر الماضية</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-black/[0.025] p-3.5 dark:bg-white/[0.035]">
            <p className="text-[11px] text-slate-500 dark:text-white/55">الإجمالي التاريخي</p>
            <p className="mt-1 font-mono text-xl font-extrabold tabular-nums text-[#DF2531]">
              {historicalSummary.total}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-black/[0.025] p-3.5 dark:bg-white/[0.035]">
            <p className="text-[11px] text-slate-500 dark:text-white/55">تأخر استلام تاريخي</p>
            <p className="mt-1 font-mono text-xl font-extrabold tabular-nums text-amber-600 dark:text-amber-300">
              {historicalSummary.pickupCount}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-black/[0.025] p-3.5 dark:bg-white/[0.035]">
            <p className="text-[11px] text-slate-500 dark:text-white/55">تأخر تسليم تاريخي</p>
            <p className="mt-1 font-mono text-xl font-extrabold tabular-nums text-rose-600 dark:text-rose-300">
              {historicalSummary.dropoffCount}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-black/[0.025] p-3.5 dark:bg-white/[0.035]">
            <p className="text-[11px] text-slate-500 dark:text-white/55">أقدم حجز غير محسوم</p>
            {historicalSummary.oldest ? (
              <button
                type="button"
                onClick={() =>
                  onOpenBooking(historicalSummary.oldest!.booking.id, historicalSummary.oldest!.booking)
                }
                className="mt-1 flex w-full items-center justify-between gap-2 text-right group"
              >
                <span dir="ltr" className="font-mono text-xs font-bold text-slate-950 group-hover:text-[#DF2531] dark:text-white">
                  #{historicalSummary.oldest.booking.bookingNumber}
                </span>
                <span className="font-mono text-[11px] font-bold text-[#DF2531]">
                  {historicalSummary.oldest.info.daysOverdue}d
                </span>
              </button>
            ) : (
              <p className="mt-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                لا يوجد
              </p>
            )}
          </div>
        </div>

        {historicalSummary.byYearMonth.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {historicalSummary.byYearMonth.map((g) => (
              <span
                key={g.yearMonth}
                className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-glass)] bg-black/[0.03] px-3 py-1 text-[11px] font-semibold text-slate-700 dark:bg-white/[0.04] dark:text-white/80"
              >
                <span>{g.label}</span>
                <span className="font-mono font-bold text-[#DF2531] tabular-nums">{g.count}</span>
              </span>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
