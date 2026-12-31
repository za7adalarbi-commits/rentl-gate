import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Clock,
  Filter,
  History,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import type { Booking, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import {
  classifyReservationCategory,
  computeHistoricalOverdueSummary,
  getBookingExtensionEligibility,
  getOverdueDeadlineInfo,
  getRawStatusLabelAr,
  RESERVATION_CLASSIFICATION_LABELS,
} from '../lib/bookingRules';
import { readBookingsCache, upsertSingleBookingInCache } from '../lib/browserCache';
import { getExtensionSummary } from '../lib/bookingCopy';
import { formatCallNumber } from '../lib/phone';
import { formatZonedDateTimeWithCity } from '../lib/time';
import { ExtendBookingModal, type ExtendBookingResult } from './ExtendBookingModal';
import { GlassDropdown } from './GlassDropdown';

interface HistoricalOverdueViewProps {
  settings: SystemSettings;
  now: Date;
  onOpenBooking: (bookingId: string, preview?: Booking) => void;
  onBookingUpdated?: (booking: Booking) => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  refreshTick: number;
}

const AR_MONTH_OPTIONS = [
  { value: 'all', label: 'كل الأشهر' },
  { value: '01', label: 'يناير (01)' },
  { value: '02', label: 'فبراير (02)' },
  { value: '03', label: 'مارس (03)' },
  { value: '04', label: 'أبريل (04)' },
  { value: '05', label: 'مايو (05)' },
  { value: '06', label: 'يونيو (06)' },
  { value: '07', label: 'يوليو (07)' },
  { value: '08', label: 'أغسطس (08)' },
  { value: '09', label: 'سبتمبر (09)' },
  { value: '10', label: 'أكتوبر (10)' },
  { value: '11', label: 'نوفمبر (11)' },
  { value: '12', label: 'ديسمبر (12)' },
];

export function HistoricalOverdueView({
  settings,
  now,
  onOpenBooking,
  onBookingUpdated,
  onToast,
  refreshTick,
}: HistoricalOverdueViewProps) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // All 10 required advanced filters
  const [monthFilter, setMonthFilter] = useState<string>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [companyFilter, setCompanyFilter] = useState<string>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [vehicleQuery, setVehicleQuery] = useState<string>('');
  const [customerQuery, setCustomerQuery] = useState<string>('');
  const [bookingNumberQuery, setBookingNumberQuery] = useState<string>('');
  const [overdueTypeFilter, setOverdueTypeFilter] = useState<'all' | 'pickup' | 'dropoff'>('all');
  const [durationFilter, setDurationFilter] = useState<'all' | '7d' | '30d' | '90d' | '180d'>('all');
  const [officialStatusFilter, setOfficialStatusFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(true);

  const [extendTarget, setExtendTarget] = useState<Booking | null>(null);

  const tz = settings.schedule.primaryTimezone || 'Asia/Riyadh';
  const clockFormat = settings.schedule.clockFormat ?? '24h';

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const cached = await readBookingsCache();
        if (cached && cached.bookings.length > 0) {
          setBookings(cached.bookings);
          setLoading(false);
        }
        // Pull server-authoritative historical overdue records (paginated safely up to 200 per page)
        const first = await apiRequest<{ items: Booking[]; total: number; totalPages: number }>(
          '/api/bookings?section=overdue_historical&page=1&pageSize=200&sortBy=pickupAt&sortDir=asc',
        );
        let collected = [...first.items];
        const maxPages = Math.min(first.totalPages || 1, 10);
        for (let p = 2; p <= maxPages; p++) {
          const next = await apiRequest<{ items: Booking[] }>(
            `/api/bookings?section=overdue_historical&page=${p}&pageSize=200&sortBy=pickupAt&sortDir=asc`,
          );
          collected = collected.concat(next.items);
        }
        setBookings(collected);
      } catch (err) {
        if (!silent) {
          onToast(err instanceof Error ? err.message : 'تعذّر تحديث الحجوزات المتأخرة من الأشهر الماضية', 'error');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onToast],
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData, refreshTick]);

  // Compute full historical overdue summary & enriched rows (strictly oldest unresolved deadline first)
  const summary = useMemo(
    () => computeHistoricalOverdueSummary(bookings, now, tz),
    [bookings, now, tz],
  );

  const enrichedRows = useMemo(() => {
    const rows: Array<{
      booking: Booking;
      info: NonNullable<ReturnType<typeof getOverdueDeadlineInfo>>;
      year: string;
      month: string;
    }> = [];

    const nowYm = summary.byYearMonth.length >= 0 ? (() => {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
      }).formatToParts(now);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      return y && m ? `${y}-${m}` : `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    })() : '';

    for (const b of bookings) {
      const info = getOverdueDeadlineInfo(b, now, tz);
      if (!info || !info.yearMonth || info.yearMonth >= nowYm) continue;
      const [year, month] = info.yearMonth.split('-');
      rows.push({ booking: b, info, year, month });
    }

    return rows.sort((a, b) => a.info.deadlineMs - b.info.deadlineMs);
  }, [bookings, now, tz, summary.byYearMonth.length]);

  const filterOptions = useMemo(() => {
    const years = new Set<string>();
    const companies = new Set<string>();
    const branches = new Set<string>();
    const statuses = new Set<string>();
    for (const r of enrichedRows) {
      if (r.year) years.add(r.year);
      if (r.booking.vehicle?.companyName) companies.add(r.booking.vehicle.companyName);
      if (r.booking.vehicle?.branch) branches.add(r.booking.vehicle.branch);
      const raw = (r.booking.rawStatus ?? r.booking.bookingStatus).trim();
      if (raw) statuses.add(raw);
    }
    return {
      years: Array.from(years).sort(),
      companies: Array.from(companies).sort(),
      branches: Array.from(branches).sort(),
      statuses: Array.from(statuses).sort(),
    };
  }, [enrichedRows]);

  const filteredRows = useMemo(() => {
    const vQ = vehicleQuery.trim().toLowerCase();
    const cQ = customerQuery.trim().toLowerCase();
    const nQ = bookingNumberQuery.trim().toLowerCase();

    return enrichedRows.filter(({ booking: b, info, year, month }) => {
      if (yearFilter !== 'all' && year !== yearFilter) return false;
      if (monthFilter !== 'all' && month !== monthFilter) return false;
      if (companyFilter !== 'all' && (b.vehicle?.companyName ?? '') !== companyFilter) return false;
      if (branchFilter !== 'all' && (b.vehicle?.branch ?? '') !== branchFilter) return false;
      if (overdueTypeFilter !== 'all' && info.type !== overdueTypeFilter) return false;
      if (officialStatusFilter !== 'all' && (b.rawStatus ?? b.bookingStatus) !== officialStatusFilter) return false;

      if (durationFilter === '7d' && info.daysOverdue < 7) return false;
      if (durationFilter === '30d' && info.daysOverdue < 30) return false;
      if (durationFilter === '90d' && info.daysOverdue < 90) return false;
      if (durationFilter === '180d' && info.daysOverdue < 180) return false;

      if (nQ && !`${b.bookingNumber} ${b.sourceId}`.toLowerCase().includes(nQ)) return false;
      if (cQ && !`${b.customerName} ${b.customerPhone}`.toLowerCase().includes(cQ)) return false;
      if (vQ) {
        const vehicleText = `${b.vehicle?.make ?? ''} ${b.vehicle?.model ?? ''} ${b.vehicle?.year ?? ''} ${b.vehicle?.plateNumber ?? ''}`.toLowerCase();
        if (!vehicleText.includes(vQ)) return false;
      }
      return true;
    });
  }, [
    enrichedRows,
    yearFilter,
    monthFilter,
    companyFilter,
    branchFilter,
    overdueTypeFilter,
    officialStatusFilter,
    durationFilter,
    vehicleQuery,
    customerQuery,
    bookingNumberQuery,
  ]);

  const activeFilterCount =
    (monthFilter !== 'all' ? 1 : 0) +
    (yearFilter !== 'all' ? 1 : 0) +
    (companyFilter !== 'all' ? 1 : 0) +
    (branchFilter !== 'all' ? 1 : 0) +
    (vehicleQuery.trim() ? 1 : 0) +
    (customerQuery.trim() ? 1 : 0) +
    (bookingNumberQuery.trim() ? 1 : 0) +
    (overdueTypeFilter !== 'all' ? 1 : 0) +
    (durationFilter !== 'all' ? 1 : 0) +
    (officialStatusFilter !== 'all' ? 1 : 0);

  const resetFilters = () => {
    setMonthFilter('all');
    setYearFilter('all');
    setCompanyFilter('all');
    setBranchFilter('all');
    setVehicleQuery('');
    setCustomerQuery('');
    setBookingNumberQuery('');
    setOverdueTypeFilter('all');
    setDurationFilter('all');
    setOfficialStatusFilter('all');
  };

  const handleExtended = async (result: ExtendBookingResult) => {
    setBookings((prev) =>
      prev.map((item) => (item.id === result.booking.id ? result.booking : item)),
    );
    await upsertSingleBookingInCache(result.booking);
    onBookingUpdated?.(result.booking);
    setExtendTarget(null);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#df2531]/35 bg-[#df2531]/14 text-[#df2531]">
            <History className="h-5 w-5" />
          </span>
          <div>
            <h1 className="tg-page-title text-slate-950 dark:text-white">
              حجوزات متأخرة من الأشهر الماضية
            </h1>
            <p className="text-xs text-slate-500 dark:text-white/62">
              تشمل جميع الحجوزات التشغيلية غير المحسومة التي تجاوزت موعد الاستلام أو التسليم في أشهر أو سنوات سابقة، مرتبة من الأقدم تأخراً.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold ${
              activeFilterCount > 0 ? 'border-[#df2531]/40 text-[#df2531]' : 'text-slate-700 dark:text-zinc-200'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>الفلاتر المتقدمة</span>
            {activeFilterCount > 0 && (
              <span className="rounded-md bg-[#df2531]/15 px-1.5 py-0.5 font-mono text-[10px] font-bold">
                {activeFilterCount}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadData(false)}
            className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'جارٍ التحديث...' : 'تحديث'}</span>
          </button>
        </div>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-white/60">إجمالي المتأخرات التاريخية</p>
          <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-[#df2531]">
            {summary.total}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-white/50">
            مستبعد منها: المكتملة وFINISHED_BY_DRIVER والملغية والمرفوضة وCREATED
          </p>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-white/60">تأخر استلام تاريخي</p>
          <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-amber-600 dark:text-amber-300">
            {summary.pickupCount}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-white/50">
            حجوزات مؤكدة لم يُنفّذ استلامها
          </p>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-white/60">تأخر تسليم / إعادة تاريخي</p>
          <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-rose-600 dark:text-rose-300">
            {summary.dropoffCount}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-white/50">
            مركبات مسلّمة لم يتم إغلاق إعادتها
          </p>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-white/60">أقدم حجز غير محسوم</p>
          {summary.oldest ? (
            <button
              type="button"
              onClick={() => onOpenBooking(summary.oldest!.booking.id, summary.oldest!.booking)}
              className="mt-1 flex w-full items-center justify-between gap-2 text-right group"
            >
              <div className="min-w-0">
                <div dir="ltr" className="font-mono text-sm font-bold text-slate-950 group-hover:text-[#df2531] dark:text-white">
                  #{summary.oldest.booking.bookingNumber}
                </div>
                <div className="truncate text-[11px] text-slate-500 dark:text-white/60">
                  متأخر {summary.oldest.info.daysOverdue} يوم · {summary.oldest.info.yearMonth}
                </div>
              </div>
              <ArrowUpRight className="h-4 w-4 shrink-0 text-[#df2531]" />
            </button>
          ) : (
            <p className="mt-1 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
              لا توجد متأخرات تاريخية
            </p>
          )}
        </div>
      </div>

      {/* Month & Year Breakdown Chips */}
      {summary.byYearMonth.length > 0 && (
        <div className="glass-panel rounded-2xl p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-800 dark:text-white">
              التوزيع حسب الشهر والسنة
            </span>
            {(yearFilter !== 'all' || monthFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setYearFilter('all');
                  setMonthFilter('all');
                }}
                className="text-[11px] font-semibold text-[#df2531] hover:underline"
              >
                عرض كل الأشهر
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {summary.byYearMonth.map((g) => {
              const gMonth = String(g.month).padStart(2, '0');
              const active = yearFilter === String(g.year) && monthFilter === gMonth;
              return (
                <button
                  key={g.yearMonth}
                  type="button"
                  onClick={() => {
                    if (active) {
                      setYearFilter('all');
                      setMonthFilter('all');
                    } else {
                      setYearFilter(String(g.year));
                      setMonthFilter(gMonth);
                    }
                  }}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-[#df2531]/50 bg-[#df2531] text-white'
                      : 'border-[var(--border-glass)] bg-black/[0.03] text-slate-800 hover:bg-black/[0.06] dark:bg-white/[0.04] dark:text-white/85 dark:hover:bg-white/[0.08]'
                  }`}
                >
                  <span>{g.label}</span>
                  <span className={`font-mono text-[11px] font-bold tabular-nums ${active ? 'text-white' : 'text-[#df2531]'}`}>
                    {g.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Advanced Filters Panel (All 10 Filters) */}
      {showFilters && (
        <div className="glass-panel rounded-2xl p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-xs font-bold text-slate-900 dark:text-white">
              تصفية الحجوزات المتأخرة التاريخية
            </h2>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-[#df2531] hover:bg-[#df2531]/10"
              >
                <RotateCcw className="h-3 w-3" />
                <span>إعادة ضبط</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">الشهر</label>
              <GlassDropdown<string>
                size="sm"
                ariaLabel="الشهر"
                value={monthFilter}
                onChange={setMonthFilter}
                options={AR_MONTH_OPTIONS}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">السنة</label>
              <GlassDropdown<string>
                size="sm"
                ariaLabel="السنة"
                value={yearFilter}
                onChange={setYearFilter}
                options={[
                  { value: 'all', label: 'كل السنوات' },
                  ...filterOptions.years.map((y) => ({ value: y, label: y })),
                ]}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">شركة التأجير</label>
              <GlassDropdown<string>
                size="sm"
                ariaLabel="شركة التأجير"
                value={companyFilter}
                onChange={setCompanyFilter}
                options={[
                  { value: 'all', label: 'كل الشركات' },
                  ...filterOptions.companies.map((c) => ({ value: c, label: c })),
                ]}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">الفرع</label>
              <GlassDropdown<string>
                size="sm"
                ariaLabel="الفرع"
                value={branchFilter}
                onChange={setBranchFilter}
                options={[
                  { value: 'all', label: 'كل الفروع' },
                  ...filterOptions.branches.map((br) => ({ value: br, label: br })),
                ]}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">نوع التأخر</label>
              <GlassDropdown<'all' | 'pickup' | 'dropoff'>
                size="sm"
                ariaLabel="نوع التأخر"
                value={overdueTypeFilter}
                onChange={setOverdueTypeFilter}
                options={[
                  { value: 'all', label: 'الكل (استلام + تسليم)' },
                  { value: 'pickup', label: 'تأخر استلام' },
                  { value: 'dropoff', label: 'تأخر تسليم / إعادة' },
                ]}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">مدة التأخر</label>
              <GlassDropdown<'all' | '7d' | '30d' | '90d' | '180d'>
                size="sm"
                ariaLabel="مدة التأخر"
                value={durationFilter}
                onChange={setDurationFilter}
                options={[
                  { value: 'all', label: 'أي مدة' },
                  { value: '7d', label: '7 أيام فأكثر' },
                  { value: '30d', label: '30 يوماً فأكثر' },
                  { value: '90d', label: '90 يوماً فأكثر' },
                  { value: '180d', label: '180 يوماً فأكثر' },
                ]}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">الحالة الرسمية</label>
              <GlassDropdown<string>
                size="sm"
                ariaLabel="الحالة الرسمية"
                value={officialStatusFilter}
                onChange={setOfficialStatusFilter}
                options={[
                  { value: 'all', label: 'كل الحالات الرسمية' },
                  ...filterOptions.statuses.map((s) => ({
                    value: s,
                    label: `${getRawStatusLabelAr(s)} (${s})`,
                  })),
                ]}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">رقم الحجز</label>
              <div className="relative">
                <Search className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={bookingNumberQuery}
                  onChange={(e) => setBookingNumberQuery(e.target.value)}
                  placeholder="بحث بالرقم..."
                  className="glass-input w-full rounded-xl py-1.5 pr-8 pl-2.5 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">العميل</label>
              <input
                type="text"
                value={customerQuery}
                onChange={(e) => setCustomerQuery(e.target.value)}
                placeholder="اسم أو جوال العميل..."
                className="glass-input w-full rounded-xl px-3 py-1.5 text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-white/60">المركبة</label>
              <input
                type="text"
                value={vehicleQuery}
                onChange={(e) => setVehicleQuery(e.target.value)}
                placeholder="نوع، موديل أو لوحة..."
                className="glass-input w-full rounded-xl px-3 py-1.5 text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>
        </div>
      )}

      {/* Results Table */}
      <div className="glass-panel overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
            <AlertTriangle className="h-4 w-4 text-[#df2531]" />
            <span>قائمة المتأخرات التاريخية (مرتبة من الأقدم موعداً)</span>
          </div>
          <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums dark:text-white/60">
            {filteredRows.length} / {summary.total}
          </span>
        </div>

        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl bg-black/[0.04] dark:bg-white/[0.05]" />
            ))}
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-14 text-center">
            <Clock className="h-8 w-8 text-emerald-500" />
            <p className="mt-2 text-sm font-bold text-slate-800 dark:text-white">
              {summary.total === 0
                ? 'لا توجد حجوزات متأخرة من الأشهر الماضية'
                : 'لا توجد نتائج مطابقة للفلاتر المحددة'}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-white/55">
              {summary.total === 0
                ? 'جميع الحجوزات السابقة محسومة أو غير مصنّفة كمتأخرة وفق القواعد الرسمية.'
                : 'جرّب تعديل خيارات البحث أو إعادة ضبط الفلاتر.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1160px] text-right text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-black/[0.025] text-[11px] font-bold text-slate-600 dark:bg-white/[0.03] dark:text-white/70">
                <tr>
                  <th className="px-4 py-3">رقم الحجز</th>
                  <th className="px-4 py-3">العميل والهاتف</th>
                  <th className="px-4 py-3">الشركة / المركبة</th>
                  <th className="px-4 py-3">موعد الاستلام / التسليم الأصلي</th>
                  <th className="px-4 py-3">الموعد المتأخر الفعلي</th>
                  <th className="px-4 py-3">أيام التأخر</th>
                  <th className="px-4 py-3">الحالة الرسمية / التصنيف</th>
                  <th className="px-4 py-3">آخر تحديث / التمديدات</th>
                  <th className="px-4 py-3">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredRows.map(({ booking: b, info }) => {
                  const call = formatCallNumber(b.customerPhone, settings.calling);
                  const cls = classifyReservationCategory(b, now);
                  const extSummary = getExtensionSummary(b);
                  const extEligibility = getBookingExtensionEligibility(b, now);
                  const vehicleLabel =
                    [b.vehicle?.make, b.vehicle?.model, b.vehicle?.year].filter(Boolean).join(' ') || 'غير محدد';

                  return (
                    <tr
                      key={b.id}
                      className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.035]"
                    >
                      <td className="px-4 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => onOpenBooking(b.id, b)}
                          dir="ltr"
                          className="font-mono font-bold text-slate-950 hover:text-[#df2531] dark:text-white"
                        >
                          #{b.bookingNumber}
                        </button>
                        <div className="mt-0.5 font-mono text-[10px] text-slate-500 dark:text-white/50" dir="ltr">
                          {info.yearMonth}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="font-semibold text-slate-900 dark:text-white">{b.customerName}</div>
                        {call.telHref ? (
                          <a
                            href={call.telHref}
                            dir="ltr"
                            className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-teal-700 hover:underline dark:text-[#7EE8D0]"
                          >
                            <PhoneCall className="h-3 w-3" />
                            <span>{b.customerPhone}</span>
                          </a>
                        ) : (
                          <div dir="ltr" className="mt-0.5 font-mono text-[11px] text-slate-500">
                            {b.customerPhone || 'غير متوفر'}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {b.vehicle?.companyName || 'غير محدد'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-600 dark:text-white/65">
                          {vehicleLabel}
                        </div>
                        {b.vehicle?.branch && (
                          <div className="mt-0.5 text-[10px] text-slate-500 dark:text-white/50">
                            {b.vehicle.branch}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top text-[11px]">
                        <div className="text-slate-600 dark:text-white/70">
                          استلام:{' '}
                          <span dir="ltr" className="font-mono tabular-nums">
                            {formatZonedDateTimeWithCity(b.pickupAt, tz, clockFormat)}
                          </span>
                        </div>
                        <div className="mt-0.5 text-slate-600 dark:text-white/70">
                          تسليم:{' '}
                          <span dir="ltr" className="font-mono tabular-nums">
                            {formatZonedDateTimeWithCity(b.originalDropoffAt ?? b.dropoffAt, tz, clockFormat)}
                          </span>
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <span
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold ${
                            info.type === 'pickup'
                              ? 'bg-amber-500/14 text-amber-700 dark:text-amber-300'
                              : 'bg-[#df2531]/14 text-[#df2531] dark:text-[#ff8a92]'
                          }`}
                        >
                          {info.type === 'pickup' ? 'موعد استلام' : 'موعد تسليم'}
                        </span>
                        <div dir="ltr" className="mt-1 font-mono text-[11px] font-bold tabular-nums text-[#df2531]">
                          {formatZonedDateTimeWithCity(info.deadlineIso, tz, clockFormat)}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <span className="font-mono text-sm font-extrabold tabular-nums text-[#df2531]">
                          {info.daysOverdue}
                        </span>
                        <span className="mr-1 text-[11px] text-slate-500 dark:text-white/55">يوم</span>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="text-[11px] font-bold text-slate-900 dark:text-white">
                          {RESERVATION_CLASSIFICATION_LABELS[cls]}
                        </div>
                        <div dir="ltr" className="mt-0.5 font-mono text-[10px] text-slate-500 dark:text-white/55">
                          {b.rawStatus ?? b.bookingStatus}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top text-[11px]">
                        <div dir="ltr" className="font-mono tabular-nums text-slate-600 dark:text-white/65">
                          {formatZonedDateTimeWithCity(b.sourceUpdatedAt, tz, clockFormat)}
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-500 dark:text-white/55">
                          {extSummary.count > 0
                            ? `تمديدات: ${extSummary.count} (مؤكد ${extSummary.confirmedCount} / معلق ${extSummary.pendingCount})`
                            : 'لا توجد تمديدات سابقة'}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-col gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenBooking(b.id, b)}
                            className="glass-btn inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 whitespace-nowrap dark:text-white"
                          >
                            <span>عرض التفاصيل</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                          {extEligibility.eligible && (
                            <button
                              type="button"
                              onClick={() => setExtendTarget(b)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/12 px-2.5 py-1.5 text-[11px] font-semibold text-amber-700 transition-colors hover:bg-amber-500/20 whitespace-nowrap dark:text-amber-300"
                            >
                              <CalendarClock className="h-3 w-3" />
                              <span>تمديد موعد الحجز</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {extendTarget && (
        <ExtendBookingModal
          open={Boolean(extendTarget)}
          booking={extendTarget}
          settings={settings}
          onClose={() => setExtendTarget(null)}
          onSuccess={(res) => void handleExtended(res)}
          onToast={onToast}
        />
      )}
    </div>
  );
}
