import { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowUpDown,
  Calendar,
  Car,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FilePlus2,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  User,
  Users,
  X,
} from 'lucide-react';
import type { Booking, SystemSettings } from '../types';
import { ApiError, apiRequest } from '../lib/api';
import { copyTextToClipboard } from '../lib/bookingCopy';
import {
  CREATED_RAW_STATUS,
  CREATED_RESERVATIONS_SOURCE_URL,
} from '../lib/createdReservations';
import { formatCallNumber } from '../lib/phone';
import { formatZonedDateTime } from '../lib/time';
import { AnimatedCounter } from './AnimatedCounter';
import { GlassDateTimePicker } from './GlassDateTimePicker';
import { GlassDropdown } from './GlassDropdown';
import { SkeletonBlock, TableSkeleton } from './Skeleton';

interface CreatedReservationsResponse {
  items: Booking[];
  total: number;
  displayedCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  stats: {
    totalCreated: number;
    createdToday: number;
    pickupToday: number;
    uniqueCustomers: number;
    withMissingInfo: number;
  };
  customers: Array<{ id: string; name: string; phone: string; count: number }>;
  sourceUrl: string;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  tokenConfigured: boolean;
  tokenStatus: string;
  queryLatencyMs: number;
}

interface SyncResponse {
  ok: boolean;
  discovered?: number;
  added?: number;
  updated?: number;
  unchanged?: number;
  skippedNonCreated?: number;
  syncedAt?: string;
  error?: string;
  hint?: string;
  httpStatus?: number;
}

interface CreatedReservationsViewProps {
  settings: SystemSettings;
  onOpenBooking: (bookingId: string) => void;
  onOpenCustomer: (customerId: string) => void;
  onOpenIntegration: () => void;
  onSyncCompleted?: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  refreshTick: number;
  embedded?: boolean;
}

export function CreatedReservationsView({
  settings,
  onOpenBooking,
  onOpenCustomer,
  onOpenIntegration,
  onSyncCompleted,
  onToast,
  refreshTick,
  embedded = false,
}: CreatedReservationsViewProps) {
  const tz = settings.schedule.primaryTimezone;
  const clockFormat = settings.schedule.clockFormat ?? '24h';
  const weekStartDay = settings.schedule.weekStartDay ?? 0;

  const [data, setData] = useState<CreatedReservationsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<{ message: string; hint?: string; httpStatus?: number } | null>(null);

  // Inline filters
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [customerId, setCustomerId] = useState('all');
  const [dateField, setDateField] = useState<'createdAt' | 'pickupAt' | 'dropoffAt'>('createdAt');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>(CREATED_RAW_STATUS);
  const [sortBy, setSortBy] = useState<'createdAt' | 'pickupAt' | 'dropoffAt' | 'bookingNumber' | 'customerName'>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState('25');

  // Debounce search input cleanly
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const fetchList = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize,
        sortBy,
        sortDir,
        dateField,
        status: statusFilter,
      });
      if (searchQuery) qs.set('search', searchQuery);
      if (customerId && customerId !== 'all') qs.set('customerId', customerId);
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);

      const res = await apiRequest<CreatedReservationsResponse>(`/api/reservations/created?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'تعذّر تحميل الحجوزات المنشأة');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, sortBy, sortDir, dateField, statusFilter, searchQuery, customerId, dateFrom, dateTo]);

  useEffect(() => {
    fetchList();
  }, [fetchList, refreshTick]);

  const handleRefreshFromSource = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      const res = await apiRequest<SyncResponse>('/api/reservations/created/sync', {
        method: 'POST',
      });
      onToast(
        `تم تحديث قسم تم الإنشاء من المصدر: ${res.added ?? 0} جديد، ${res.updated ?? 0} محدث، ${res.unchanged ?? 0} دون تغيير`,
        'success',
      );
      await fetchList();
      onSyncCompleted?.();
    } catch (err) {
      if (err instanceof ApiError) {
        const payload = err.data as { hint?: string; httpStatus?: number } | undefined;
        setSyncError({
          message: err.message,
          hint: payload?.hint,
          httpStatus: payload?.httpStatus ?? err.status,
        });
      } else {
        setSyncError({
          message: err instanceof Error ? err.message : 'تعذّر الاتصال بمصدر RentalGate حالياً.',
        });
      }
      onToast('تعذّر سحب أحدث حجوزات تم الإنشاء من المصدر — راجع التفاصيل أعلى الجدول', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const toggleSort = (col: typeof sortBy) => {
    if (sortBy === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'bookingNumber' || col === 'customerName' ? 'asc' : 'desc');
    }
    setPage(1);
  };

  const hasActiveFilters = Boolean(searchInput || customerId !== 'all' || dateFrom || dateTo);

  const resetFilters = () => {
    setSearchInput('');
    setSearchQuery('');
    setCustomerId('all');
    setDateField('createdAt');
    setDateFrom('');
    setDateTo('');
    setStatusFilter(CREATED_RAW_STATUS);
    setPage(1);
  };

  const handleCopyBooking = async (bookingNumber: string) => {
    const ok = await copyTextToClipboard(bookingNumber);
    onToast(ok ? `تم نسخ رقم الحجز ${bookingNumber}` : 'تعذّر النسخ', ok ? 'success' : 'error');
  };

  const stats = data?.stats;
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  const safePage = data?.page ?? 1;
  const numericPageSize = Number(pageSize) || 25;
  const startIndex = total === 0 ? 0 : (safePage - 1) * numericPageSize + 1;
  const endIndex = Math.min(total, safePage * numericPageSize);

  const customerOptions = [
    { value: 'all', label: 'كل العملاء', description: 'عرض جميع عملاء حجوزات تم الإنشاء' },
    ...(data?.customers ?? []).map((c) => ({
      value: c.id,
      label: c.name,
      description: c.phone || 'بدون رقم هاتف',
      badge: String(c.count),
    })),
  ];

  const HeadingTag = embedded ? 'h2' : 'h1';

  return (
    <div className={embedded ? 'space-y-4' : 'space-y-5'}>
      {/* Header Banner */}
      <section className={embedded ? 'glass-panel relative overflow-hidden rounded-2xl p-4 sm:p-5' : 'glass-panel-spatial relative overflow-hidden rounded-[28px] p-5 sm:p-6'}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-2">
            <div className="flex items-start gap-2.5">
              <div className="sidebar-active-cinematic flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-white">
                <FilePlus2 className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <HeadingTag className={embedded ? 'tg-section-title text-slate-950 dark:text-white' : 'tg-page-title text-slate-950 dark:text-white'}>
                    تم الإنشاء
                  </HeadingTag>
                  <span dir="ltr" className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/12 px-2.5 py-0.5 font-mono text-[11px] font-bold text-sky-700 dark:text-sky-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    statuses=CREATED
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
                  الحجوزات بحالة تم الإنشاء فقط — تُسحب مباشرة من واجهة Rental Gate API مع عزل كامل عن الحجوزات المؤكدة والنشطة.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[11.5px] text-slate-500 dark:text-zinc-400">
              <a
                href={CREATED_RESERVATIONS_SOURCE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1 font-mono text-sky-700 transition-colors hover:underline dark:text-sky-300"
                dir="ltr"
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span className="truncate text-[10.5px] sm:text-[11px]">
                  api.rentalgate.net/api/reservations/filter?page=0&amp;size=10&amp;statuses=CREATED
                </span>
              </a>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <Clock className="h-3 w-3" />
                <span>
                  آخر مزامنة:{' '}
                  {data?.lastSyncAt ? (
                    <span className="font-mono tabular-nums" dir="ltr">
                      {formatZonedDateTime(data.lastSyncAt, tz, false, clockFormat)}
                    </span>
                  ) : (
                    'لم تتم بعد'
                  )}
                </span>
              </span>
            </div>
          </div>

          <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
            <button
              type="button"
              onClick={handleRefreshFromSource}
              disabled={syncing}
              className="glass-btn-primary inline-flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold text-white transition-all hover:opacity-95 disabled:opacity-60 sm:w-auto"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'جاري السحب من API...' : 'سحب أحدث حجوزات تم الإنشاء'}</span>
            </button>
          </div>
        </div>

        {/* Inline Count Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="glass-card rounded-2xl p-3.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold leading-tight text-slate-500 sm:text-[11.5px] dark:text-zinc-400">
              <span>إجمالي تم الإنشاء</span>
              <FilePlus2 className="h-4 w-4 shrink-0 text-sky-500" />
            </div>
            <div className="mt-2 font-mono text-2xl font-extrabold text-slate-950 tabular-nums dark:text-white">
              {loading && !stats ? <SkeletonBlock className="h-7 w-14" /> : <AnimatedCounter value={stats?.totalCreated ?? 0} />}
            </div>
            <div className="mt-1 text-[10.5px] text-slate-500 dark:text-zinc-400">حالة API أصلية غير معدّلة</div>
          </div>

          <div className="glass-card rounded-2xl p-3.5">
            <div className="flex items-center justify-between text-[11.5px] font-semibold text-slate-500 dark:text-zinc-400">
              <span>أُنشئت اليوم</span>
              <Calendar className="h-4 w-4 text-emerald-500" />
            </div>
            <div className="mt-2 font-mono text-2xl font-extrabold text-slate-950 tabular-nums dark:text-white">
              {loading && !stats ? <SkeletonBlock className="h-7 w-14" /> : <AnimatedCounter value={stats?.createdToday ?? 0} />}
            </div>
            <div className="mt-1 text-[10.5px] text-slate-500 dark:text-zinc-400">بتوقيت {tz === 'Africa/Cairo' ? 'القاهرة' : 'الرياض'}</div>
          </div>

          <div className="glass-card rounded-2xl p-3.5">
            <div className="flex items-center justify-between text-[11.5px] font-semibold text-slate-500 dark:text-zinc-400">
              <span>استلام اليوم</span>
              <Clock className="h-4 w-4 text-amber-500" />
            </div>
            <div className="mt-2 font-mono text-2xl font-extrabold text-slate-950 tabular-nums dark:text-white">
              {loading && !stats ? <SkeletonBlock className="h-7 w-14" /> : <AnimatedCounter value={stats?.pickupToday ?? 0} />}
            </div>
            <div className="mt-1 text-[10.5px] text-slate-500 dark:text-zinc-400">بانتظار الاعتماد والاستلام</div>
          </div>

          <div className="glass-card rounded-2xl p-3.5">
            <div className="flex items-center justify-between text-[11.5px] font-semibold text-slate-500 dark:text-zinc-400">
              <span>العملاء الفريدون</span>
              <Users className="h-4 w-4 text-violet-500" />
            </div>
            <div className="mt-2 font-mono text-2xl font-extrabold text-slate-950 tabular-nums dark:text-white">
              {loading && !stats ? <SkeletonBlock className="h-7 w-14" /> : <AnimatedCounter value={stats?.uniqueCustomers ?? 0} />}
            </div>
            <div className="mt-1 text-[10.5px] text-slate-500 dark:text-zinc-400">
              {stats?.withMissingInfo ? `${stats.withMissingInfo} سجل ينقصه بعض البيانات` : 'جميع البيانات مكتملة'}
            </div>
          </div>
        </div>
      </section>

      {/* Honest Sync Error Banner (No fabricated fallback data) */}
      {syncError && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          role="alert"
          className="glass-panel rounded-2xl border border-[#df2531]/35 bg-[#df2531]/[0.08] p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#df2531]" />
              <div className="space-y-1">
                <div className="text-xs font-bold text-[#df2531] dark:text-[#fda4af]">
                  تعذّر السحب المباشر من RentalGate{syncError.httpStatus ? ` (HTTP ${syncError.httpStatus})` : ''}
                </div>
                <p className="text-xs text-slate-700 dark:text-zinc-200">{syncError.message}</p>
                {syncError.hint && (
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">{syncError.hint}</p>
                )}
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  لم تتم إضافة أي بيانات وهمية؛ تبقى الحجوزات المنشأة المحفوظة سابقاً معروضة أدناه بأمان.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onOpenIntegration}
                className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 bg-white/70 px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-white dark:border-white/15 dark:bg-white/10 dark:text-white dark:hover:bg-white/15"
              >
                <Settings className="h-3.5 w-3.5" />
                <span>إعدادات التكامل</span>
              </button>
              <button
                type="button"
                onClick={handleRefreshFromSource}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#df2531] px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>إعادة المحاولة</span>
              </button>
              <button
                type="button"
                aria-label="إغلاق التنبيه"
                onClick={() => setSyncError(null)}
                className="rounded-xl p-1.5 text-slate-500 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </motion.div>
      )}

      {/* Integrated Search & Visible Filters Bar */}
      <section className="glass-panel rounded-[24px] p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 lg:max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="ابحث برقم الحجز، اسم العميل، أو رقم الهاتف..."
              aria-label="بحث في الحجوزات المنشأة"
              className="w-full rounded-xl border border-[var(--border-glass)] bg-[var(--surface-input)] py-2 pr-9 pl-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[var(--brand-primary)] focus:outline-none dark:text-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <GlassDropdown
              value={customerId}
              onChange={(val) => {
                setCustomerId(val);
                setPage(1);
              }}
              options={customerOptions}
              searchable
              searchPlaceholder="ابحث باسم أو رقم العميل..."
              ariaLabel="تصفية حسب العميل"
              icon={<User className="h-3.5 w-3.5" />}
              size="sm"
              triggerClassName="min-w-[150px]"
            />

            <GlassDropdown
              value={dateField}
              onChange={(val) => {
                setDateField(val as 'createdAt' | 'pickupAt' | 'dropoffAt');
                setPage(1);
              }}
              options={[
                { value: 'createdAt', label: 'تاريخ الإنشاء' },
                { value: 'pickupAt', label: 'تاريخ الاستلام' },
                { value: 'dropoffAt', label: 'تاريخ الإرجاع' },
              ]}
              ariaLabel="نوع التاريخ للتصفية"
              icon={<Calendar className="h-3.5 w-3.5" />}
              size="sm"
            />

            <GlassDateTimePicker
              value={dateFrom}
              onChange={(val) => {
                setDateFrom(val);
                setPage(1);
              }}
              mode="date"
              placeholder="من تاريخ"
              ariaLabel="من تاريخ"
              weekStartDay={weekStartDay}
              clearable
              compact
            />

            <GlassDateTimePicker
              value={dateTo}
              onChange={(val) => {
                setDateTo(val);
                setPage(1);
              }}
              mode="date"
              placeholder="إلى تاريخ"
              ariaLabel="إلى تاريخ"
              weekStartDay={weekStartDay}
              clearable
              compact
            />

            <GlassDropdown
              value={statusFilter}
              onChange={(val) => {
                setStatusFilter(val);
                setPage(1);
              }}
              options={[
                {
                  value: CREATED_RAW_STATUS,
                  label: 'تم الإنشاء (CREATED)',
                  description: 'الحجوزات المنشأة فقط — دون خلط بالمؤكدة',
                },
              ]}
              ariaLabel="حالة الحجز الأصلية"
              icon={<ShieldCheck className="h-3.5 w-3.5 text-sky-500" />}
              size="sm"
            />

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-xl border border-black/10 bg-black/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-black/[0.08] dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-200 dark:hover:bg-white/[0.12]"
              >
                <X className="h-3.5 w-3.5" />
                <span>مسح</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Main Table & Responsive Cards Container */}
      <section className="glass-panel overflow-hidden rounded-[26px]">
        {loading && !data ? (
          <div className="p-2">
            <TableSkeleton rows={6} cols={7} />
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#df2531]/14 text-[#df2531]">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h2 className="mt-4 text-sm font-bold text-slate-950 dark:text-white">
              حدث خطأ أثناء تحميل الحجوزات المنشأة
            </h2>
            <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-zinc-400">{loadError}</p>
            <button
              type="button"
              onClick={fetchList}
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[var(--brand-primary)] px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-500">
              <FilePlus2 className="h-7 w-7" />
            </div>
            <h2 className="mt-4 text-sm font-bold text-slate-950 dark:text-white">
              {hasActiveFilters ? 'لا توجد حجوزات تم الإنشاء تطابق البحث أو الفلاتر' : 'لا توجد حجوزات بحالة تم الإنشاء حالياً'}
            </h2>
            <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-zinc-400">
              {hasActiveFilters
                ? 'جرّب تعديل كلمات البحث أو مسح نطاق التاريخ لإظهار جميع الحجوزات.'
                : 'اضغط على «سحب أحدث حجوزات تم الإنشاء» لسحب أحدث البيانات من Rental Gate API.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="rounded-xl border border-black/10 bg-black/[0.04] px-4 py-2 text-xs font-semibold text-slate-800 dark:border-white/15 dark:bg-white/[0.08] dark:text-white"
                >
                  مسح الفلاتر
                </button>
              )}
              <button
                type="button"
                onClick={handleRefreshFromSource}
                disabled={syncing}
                className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>سحب من RentalGate</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Desktop Interactive Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-black/[0.025] text-[10.5px] font-bold text-slate-500 dark:bg-white/[0.03] dark:text-zinc-400">
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('bookingNumber')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                      >
                        <span>رقم الحجز</span>
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('customerName')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                      >
                        <span>العميل</span>
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('createdAt')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                      >
                        <span>الإنشاء</span>
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('pickupAt')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                      >
                        <span>الاستلام</span>
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('dropoffAt')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                      >
                        <span>الإرجاع</span>
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">شركة التأجير</th>
                    <th className="px-2.5 py-3 whitespace-nowrap">المركبة / الفرع</th>
                    <th className="px-2.5 py-3 whitespace-nowrap">الحالة</th>
                    <th className="px-2.5 py-3 text-left whitespace-nowrap">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {items.map((b) => {
                    const callInfo = b.customerPhone
                      ? formatCallNumber(b.customerPhone, settings.calling)
                      : null;
                    return (
                      <tr
                        key={b.id}
                        onClick={() => onOpenBooking(b.id)}
                        className="group cursor-pointer transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.045]"
                      >
                        <td className="px-2.5 py-3 align-top whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1 whitespace-nowrap">
                            <span className="font-mono text-[11.5px] font-bold text-slate-950 whitespace-nowrap dark:text-white" dir="ltr">
                              #{b.bookingNumber}
                            </span>
                            <span
                              dir="ltr"
                              className="rounded border border-sky-500/30 bg-sky-500/10 px-1 py-0.5 font-mono text-[9.5px] font-bold text-sky-700 dark:text-sky-300"
                            >
                              {b.officialStatus ?? b.rawStatus ?? CREATED_RAW_STATUS}
                            </span>
                            <button
                              type="button"
                              aria-label={`نسخ رقم الحجز ${b.bookingNumber}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCopyBooking(b.bookingNumber);
                              }}
                              className="rounded-md p-0.5 text-slate-400 opacity-0 transition-opacity hover:bg-black/5 hover:text-slate-900 group-hover:opacity-100 dark:hover:bg-white/10 dark:hover:text-white"
                            >
                              <Copy className="h-3 w-3" />
                            </button>
                          </div>
                          {b.dataIntegrityIssue && (
                            <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                              <AlertTriangle className="h-3 w-3" />
                              بيانات ناقصة
                            </span>
                          )}
                        </td>

                        <td className="max-w-[165px] px-2.5 py-3 align-top">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenCustomer(b.customerId);
                            }}
                            title={b.customerName}
                            className="block max-w-full truncate text-right text-[11.5px] font-semibold text-slate-900 transition-colors hover:text-[var(--brand-primary)] dark:text-white"
                          >
                            {b.customerName}
                          </button>
                          <div className="mt-0.5 font-mono text-[10.5px] whitespace-nowrap text-slate-500 tabular-nums dark:text-zinc-400" dir="ltr">
                            {b.customerPhone || 'غير متوفر'}
                          </div>
                        </td>

                        <td className="px-2.5 py-3 align-top font-mono text-[10.5px] whitespace-nowrap text-slate-700 tabular-nums dark:text-zinc-300" dir="ltr">
                          {formatZonedDateTime(b.createdAt, tz, false, clockFormat)}
                        </td>

                        <td className="px-2.5 py-3 align-top font-mono text-[10.5px] whitespace-nowrap text-slate-700 tabular-nums dark:text-zinc-300" dir="ltr">
                          {formatZonedDateTime(b.pickupAt, tz, false, clockFormat)}
                        </td>

                        <td className="px-2.5 py-3 align-top font-mono text-[10.5px] whitespace-nowrap text-slate-700 tabular-nums dark:text-zinc-300" dir="ltr">
                          {formatZonedDateTime(b.dropoffAt, tz, false, clockFormat)}
                        </td>

                        <td className="max-w-[140px] px-2.5 py-3 align-top text-[11.5px] font-medium text-slate-800 dark:text-zinc-200">
                          <span className="block truncate" title={b.vehicle?.companyName || 'غير متوفر'}>
                            {b.vehicle?.companyName || 'غير متوفر'}
                          </span>
                        </td>

                        <td className="max-w-[150px] px-2.5 py-3 align-top">
                          <div
                            title={b.vehicle?.make || b.vehicle?.model ? `${b.vehicle.make ?? ''} ${b.vehicle.model ?? ''}`.trim() : 'غير محدد'}
                            className="flex items-center gap-1 text-[11.5px] font-medium text-slate-900 dark:text-zinc-100"
                          >
                            <Car className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="truncate">
                              {b.vehicle?.make || b.vehicle?.model
                                ? `${b.vehicle.make ?? ''} ${b.vehicle.model ?? ''}`.trim()
                                : 'غير محدد'}
                            </span>
                          </div>
                          {b.vehicle?.branch && (
                            <div title={b.vehicle.branch} className="mt-0.5 truncate text-[10.5px] text-slate-500 dark:text-zinc-400">
                              {b.vehicle.branch}
                            </div>
                          )}
                        </td>

                        <td className="px-2.5 py-3 align-top whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/12 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-700 dark:text-sky-300">
                            {b.rawStatus || CREATED_RAW_STATUS}
                          </span>
                        </td>

                        <td className="px-4 py-3.5 align-top text-left">
                          <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                            {callInfo?.telHref && (
                              <a
                                href={callInfo.telHref}
                                aria-label={`اتصال بالعميل ${b.customerName}`}
                                title={`اتصال: ${callInfo.dialString}`}
                                className="flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
                              >
                                <PhoneCall className="h-3.5 w-3.5" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenCustomer(b.customerId)}
                              aria-label={`ملف العميل ${b.customerName}`}
                              title="فتح ملف العميل"
                              className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--border-glass)] bg-black/[0.03] text-slate-600 transition-colors hover:bg-black/[0.08] hover:text-slate-950 dark:bg-white/[0.06] dark:text-zinc-300 dark:hover:bg-white/[0.12] dark:hover:text-white"
                            >
                              <User className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenBooking(b.id)}
                              className="rounded-xl border border-[var(--border-glass)] bg-black/[0.04] px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 transition-colors hover:bg-black/[0.08] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.15]"
                            >
                              التفاصيل
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Responsive Card List */}
            <div className="divide-y divide-[var(--border-subtle)] md:hidden">
              {items.map((b) => {
                const callInfo = b.customerPhone
                  ? formatCallNumber(b.customerPhone, settings.calling)
                  : null;
                return (
                  <article key={b.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5" dir="ltr">
                          <span className="font-mono text-sm font-bold text-slate-950 dark:text-white">
                            #{b.bookingNumber}
                          </span>
                          <span className="inline-flex items-center rounded-lg border border-sky-500/30 bg-sky-500/12 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-700 dark:text-sky-300">
                            {b.officialStatus ?? b.rawStatus ?? CREATED_RAW_STATUS}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenCustomer(b.customerId)}
                          className="mt-0.5 text-xs font-semibold text-slate-800 dark:text-zinc-100"
                        >
                          {b.customerName}
                        </button>
                        <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-zinc-400">
                          الشركة: {b.vehicle?.companyName || 'غير متوفر'}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 rounded-2xl bg-black/[0.03] p-3 text-[11px] dark:bg-white/[0.04]">
                      <div>
                        <div className="text-slate-500 dark:text-zinc-400">الإنشاء</div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums dark:text-zinc-100" dir="ltr">
                          {formatZonedDateTime(b.createdAt, tz, false, clockFormat)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 dark:text-zinc-400">الاستلام</div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums dark:text-zinc-100" dir="ltr">
                          {formatZonedDateTime(b.pickupAt, tz, false, clockFormat)}
                        </div>
                      </div>
                      <div className="col-span-2">
                        <div className="text-slate-500 dark:text-zinc-400">الإرجاع</div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums dark:text-zinc-100" dir="ltr">
                          {formatZonedDateTime(b.dropoffAt, tz, false, clockFormat)}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-slate-500 dark:text-zinc-400" dir="ltr">
                        {b.customerPhone || 'بدون هاتف'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {callInfo?.telHref && (
                          <a
                            href={callInfo.telHref}
                            className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
                          >
                            <PhoneCall className="h-3.5 w-3.5" />
                            اتصال
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenCustomer(b.customerId)}
                          className="rounded-xl border border-[var(--border-glass)] bg-black/[0.04] px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 dark:bg-white/[0.08] dark:text-white"
                        >
                          العميل
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenBooking(b.id)}
                          className="glass-btn-primary rounded-xl px-3 py-1.5 text-[11px] font-semibold text-white"
                        >
                          التفاصيل
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-black/[0.02] px-4 py-3 text-xs dark:bg-white/[0.02]">
              <div className="flex items-center gap-3 text-slate-600 dark:text-zinc-400">
                <span>
                  عرض <strong className="font-mono text-slate-900 dark:text-white">{startIndex}–{endIndex}</strong> من أصل{' '}
                  <strong className="font-mono text-slate-900 dark:text-white">{total}</strong>
                </span>
                <GlassDropdown
                  value={pageSize}
                  onChange={(val) => {
                    setPageSize(val);
                    setPage(1);
                  }}
                  options={[
                    { value: '10', label: '10 / صفحة' },
                    { value: '25', label: '25 / صفحة' },
                    { value: '50', label: '50 / صفحة' },
                    { value: '100', label: '100 / صفحة' },
                  ]}
                  ariaLabel="عدد الصفوف في الصفحة"
                  size="sm"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="الصفحة السابقة"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--border-glass)] bg-black/[0.03] text-slate-700 disabled:opacity-40 dark:bg-white/[0.06] dark:text-zinc-200"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <span className="font-mono text-xs font-semibold text-slate-800 tabular-nums dark:text-zinc-200">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="الصفحة التالية"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--border-glass)] bg-black/[0.03] text-slate-700 disabled:opacity-40 dark:bg-white/[0.06] dark:text-zinc-200"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
