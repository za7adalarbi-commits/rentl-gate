import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  Building2,
  CalendarDays,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  GitMerge,
  Mail,
  PhoneCall,
  Search,
  ShieldCheck,
  Table2,
  User,
  Wallet,
  X,
} from 'lucide-react';
import type {
  Booking,
  BookingEvent,
  Customer,
  CustomerMergeRecord,
  SystemSettings,
} from '../types';
import { apiRequest } from '../lib/api';
import { BOOKING_STATUS_LABELS, isCreatedBooking, isDropoffOverdue, isPickupOverdue } from '../lib/bookingRules';
import {
  type CustomerReportStats,
  downloadCustomerCsv,
  downloadCustomerExcel,
  getBookingCompanyLabel,
  getBookingVehicleLabel,
  printCustomerPdfReport,
} from '../lib/customerReport';
import { formatCallNumber } from '../lib/phone';
import { formatDualZonedTimes, formatZonedDateTime } from '../lib/time';
import { GlassDropdown } from './GlassDropdown';
import { CustomerProfileSkeleton, SkeletonBlock } from './Skeleton';

interface EnrichedCustomer extends Customer {
  stats: CustomerReportStats;
  bookings: Booking[];
  events?: BookingEvent[];
}

interface CustomersViewProps {
  selectedCustomerId: string | null;
  onSelectCustomer: (id: string | null) => void;
  onOpenBooking: (bookingId: string) => void;
  settings: SystemSettings;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

type HistoryStatusFilter = 'all' | 'active' | 'overdue' | 'completed' | 'cancelled' | 'rejected';
type HistorySortOrder = 'pickup_desc' | 'pickup_asc' | 'created_desc' | 'amount_desc';
type ProfileTab = 'history' | 'timeline';

function getCustomerStatusMeta(stats: CustomerReportStats): { label: string; className: string } {
  if (stats.overdue > 0) {
    return {
      label: 'يحتاج متابعة',
      className: 'bg-[#df2531]/14 text-[#df2531] border border-[#df2531]/30',
    };
  }
  if (stats.active > 0) {
    return {
      label: 'عميل نشط',
      className: 'bg-[#3cc4b4]/15 text-[#0d9488] dark:text-[#7ee8d0] border border-[#3cc4b4]/30',
    };
  }
  if (stats.completed > 0) {
    return {
      label: 'مكتمل السجل',
      className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25',
    };
  }
  return {
    label: 'سجل مسجل',
    className: 'bg-zinc-500/12 text-zinc-600 dark:text-zinc-300 border border-zinc-500/20',
  };
}

export function CustomersView({
  selectedCustomerId,
  onSelectCustomer,
  onOpenBooking,
  settings,
  onToast,
}: CustomersViewProps) {
  const [customers, setCustomers] = useState<EnrichedCustomer[]>([]);
  const [duplicates, setDuplicates] = useState<
    Array<{ primary: Customer; duplicate: Customer; matchReason: 'national_id' | 'normalized_phone' }>
  >([]);
  const [mergeHistory, setMergeHistory] = useState<CustomerMergeRecord[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [merging, setMerging] = useState(false);

  // Per-customer history controls
  const [profileTab, setProfileTab] = useState<ProfileTab>('history');
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatus, setHistoryStatus] = useState<HistoryStatusFilter>('all');
  const [historySort, setHistorySort] = useState<HistorySortOrder>('pickup_desc');

  const tz = settings.schedule.primaryTimezone;
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '12h';
  const now = useMemo(() => new Date(), [customers]);

  const fetchCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const data = await apiRequest<{
        customers: EnrichedCustomer[];
        duplicates: Array<{
          primary: Customer;
          duplicate: Customer;
          matchReason: 'national_id' | 'normalized_phone';
        }>;
        mergeHistory: CustomerMergeRecord[];
      }>(`/api/customers${qs}`);
      setCustomers(data.customers);
      setDuplicates(data.duplicates);
      setMergeHistory(data.mergeHistory);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحميل بيانات العملاء', 'error');
    } finally {
      setLoading(false);
    }
  }, [search, onToast]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  const activeCustomer =
    customers.find((c) => c.id === selectedCustomerId) ?? customers[0] ?? null;

  useEffect(() => {
    setHistorySearch('');
    setHistoryStatus('all');
  }, [activeCustomer?.id]);

  const handleSafeMerge = async (primaryId: string, duplicateId: string) => {
    setMerging(true);
    try {
      await apiRequest('/api/customers/merge', {
        method: 'POST',
        body: JSON.stringify({ primaryCustomerId: primaryId, duplicateCustomerId: duplicateId }),
      });
      onToast('تم دمج السجلين بأمان ونقل الحجوزات كاملة', 'success');
      if (selectedCustomerId === duplicateId) onSelectCustomer(primaryId);
      await fetchCustomers();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تنفيذ الدمج', 'error');
    } finally {
      setMerging(false);
    }
  };

  const filteredBookings = useMemo(() => {
    if (!activeCustomer) return [];
    const q = historySearch.trim().toLowerCase();
    const list = activeCustomer.bookings.filter((b) => {
      const isOver = isPickupOverdue(b, now) || isDropoffOverdue(b, now);
      const isActive =
        !isCreatedBooking(b) &&
        b.bookingStatus !== 'cancelled' &&
        b.bookingStatus !== 'rejected' &&
        b.bookingStatus !== 'completed';
      if (historyStatus === 'overdue' && !isOver) return false;
      if (historyStatus === 'active' && !isActive) return false;
      if (
        (historyStatus === 'completed' ||
          historyStatus === 'cancelled' ||
          historyStatus === 'rejected') &&
        b.bookingStatus !== historyStatus
      ) {
        return false;
      }
      if (!q) return true;
      return (
        b.bookingNumber.toLowerCase().includes(q) ||
        getBookingVehicleLabel(b).toLowerCase().includes(q) ||
        getBookingCompanyLabel(b).toLowerCase().includes(q) ||
        (b.rawStatus ?? '').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (historySort === 'pickup_asc') return a.pickupAt.localeCompare(b.pickupAt);
      if (historySort === 'created_desc') return b.createdAt.localeCompare(a.createdAt);
      if (historySort === 'amount_desc') {
        return (b.payment?.totalAmount ?? -1) - (a.payment?.totalAmount ?? -1);
      }
      return b.pickupAt.localeCompare(a.pickupAt);
    });
  }, [activeCustomer, historySearch, historyStatus, historySort, now]);

  const timelineEvents = useMemo(() => {
    if (!activeCustomer) return [];
    const realEvents = (activeCustomer.events ?? []).map((ev) => ({
      id: ev.id,
      bookingId: ev.bookingId,
      title: ev.summary,
      actor: ev.actor,
      occurredAt: ev.createdAt,
      kind: ev.eventType,
    }));
    if (realEvents.length > 0) return realEvents;

    // Fallback strictly to actual booking creation timestamps when event log is empty
    return [...activeCustomer.bookings]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((b) => ({
        id: `bk_${b.id}`,
        bookingId: b.id,
        title: `تسجيل الحجز #${b.bookingNumber} — ${BOOKING_STATUS_LABELS[b.bookingStatus]}`,
        actor: getBookingCompanyLabel(b),
        occurredAt: b.createdAt,
        kind: 'synced_new',
      }));
  }, [activeCustomer]);

  const handleExport = (format: 'pdf' | 'excel' | 'csv') => {
    if (!activeCustomer) return;
    const payload = {
      customer: activeCustomer,
      stats: activeCustomer.stats,
      bookings: activeCustomer.bookings,
      events: activeCustomer.events ?? [],
      primaryTimezone: tz,
      clockFormat,
      generatedAt: new Date(),
    };
    if (format === 'pdf') {
      const ok = printCustomerPdfReport(payload);
      onToast(
        ok ? 'تم تجهيز تقرير PDF للطباعة أو الحفظ' : 'تعذّر تجهيز تقرير PDF حالياً',
        ok ? 'success' : 'error',
      );
    } else if (format === 'excel') {
      downloadCustomerExcel(payload);
      onToast('تم تصدير سجل حجوزات العميل بصيغة Excel', 'success');
    } else {
      downloadCustomerCsv(payload);
      onToast('تم تصدير بيانات العميل وحجوزاته بصيغة CSV', 'success');
    }
  };

  return (
    <div className="space-y-5">
      {/* Safe Duplicate Banner */}
      {duplicates.length > 0 && (
        <section className="glass-panel rounded-2xl border border-amber-500/30 bg-amber-500/[0.04] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-600 dark:text-amber-400">
              <GitMerge className="h-4 w-4" />
              <span>تم رصد سجلات مكررة قابلة للدمج الآمن ({duplicates.length})</span>
            </div>
            <span className="text-xs text-slate-500 dark:text-zinc-400">
              المطابقة تتم برقم الهوية أو رقم الجوال الموحّد فقط
            </span>
          </div>
          <div className="mt-3 space-y-2">
            {duplicates.map((dup, idx) => (
              <div
                key={idx}
                className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {dup.primary.fullName}{' '}
                    <span className="text-slate-400">⇄</span>{' '}
                    {dup.duplicate.fullName}
                  </div>
                  <div className="text-slate-500 dark:text-zinc-400">
                    سبب التطابق:{' '}
                    {dup.matchReason === 'national_id'
                      ? `رقم الهوية (${dup.primary.nationalId})`
                      : `رقم الجوال الموحّد (${dup.primary.phoneNormalized})`}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={merging}
                  onClick={() => handleSafeMerge(dup.primary.id, dup.duplicate.id)}
                  className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  <GitMerge className="h-3.5 w-3.5" />
                  <span>دمج آمن</span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Search Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5">
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="بحث في العملاء"
            placeholder="بحث باسم العميل، رقم الجوال، رقم الهوية أو البريد..."
            className="glass-input w-full rounded-xl py-2.5 pr-10 pl-8 text-sm text-slate-900 placeholder:text-slate-400 dark:text-white"
          />
          {search && (
            <button
              type="button"
              aria-label="مسح البحث"
              onClick={() => setSearch('')}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="text-xs text-slate-500 dark:text-zinc-400">
          إجمالي العملاء:{' '}
          <strong className="font-mono text-slate-950 tabular-nums dark:text-white">
            {customers.length}
          </strong>
        </div>
      </div>

      {/* Main Split View */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Customer Directory */}
        <section className="glass-panel overflow-hidden rounded-3xl lg:col-span-4">
          <div className="border-b border-[var(--border-subtle)] px-4 py-3 text-xs font-bold text-slate-700 dark:text-zinc-300">
            قائمة العملاء ({customers.length})
          </div>
          <div className="max-h-[680px] divide-y divide-[var(--border-subtle)] overflow-y-auto">
            {loading && customers.length === 0 ? (
              <div className="space-y-3 p-4">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="space-y-2 rounded-2xl p-2">
                    <SkeletonBlock className="h-4 w-36" />
                    <SkeletonBlock className="h-3 w-28" />
                  </div>
                ))}
              </div>
            ) : customers.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                لا يوجد عملاء مطابقون للبحث.
              </div>
            ) : (
              customers.map((c) => {
                const isSelected = activeCustomer?.id === c.id;
                const statusMeta = getCustomerStatusMeta(c.stats);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onSelectCustomer(c.id)}
                    className={`flex w-full items-start justify-between gap-3 px-4 py-3.5 text-right transition-colors ${
                      isSelected
                        ? 'bg-[var(--brand-primary)]/[0.09]'
                        : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`truncate text-sm font-bold ${
                            isSelected ? 'text-[var(--brand-primary)]' : 'text-slate-950 dark:text-white'
                          }`}
                        >
                          {c.fullName}
                        </span>
                      </div>
                      <div dir="ltr" className="text-right font-mono text-[11px] tabular-nums text-slate-500 dark:text-zinc-400">
                        {c.phoneRaw || c.phoneNormalized || 'غير متوفر'}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${statusMeta.className}`}>
                          {statusMeta.label}
                        </span>
                        {c.stats.overdue > 0 && (
                          <span className="font-mono text-[10px] font-bold text-[#df2531] tabular-nums">
                            {c.stats.overdue} متأخر
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-left">
                      <div className="font-mono text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                        {c.stats.totalBookings}
                      </div>
                      <div className="text-[10px] text-slate-400">حجز</div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Detailed Customer Intelligence Profile */}
        <section className="space-y-5 lg:col-span-8">
          {loading && !activeCustomer ? (
            <CustomerProfileSkeleton />
          ) : !activeCustomer ? (
            <div className="glass-panel rounded-3xl p-12 text-center text-sm text-slate-500 dark:text-zinc-400">
              اختر عميلاً من القائمة لعرض ملفه التفصيلي وسجل حجوزاته وتصدير التقرير.
            </div>
          ) : (
            <motion.div
              key={activeCustomer.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-5"
            >
              {/* Profile Header Card */}
              <div className="glass-panel rounded-3xl p-5 sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 items-start gap-3.5">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--brand-primary)]/14 text-[var(--brand-primary)]">
                      <User className="h-6 w-6" />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-display text-lg font-extrabold text-slate-950 dark:text-white">
                          {activeCustomer.fullName}
                        </h2>
                        <span
                          className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${
                            getCustomerStatusMeta(activeCustomer.stats).className
                          }`}
                        >
                          {getCustomerStatusMeta(activeCustomer.stats).label}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-zinc-400">
                        <span dir="ltr" className="font-mono text-[11px]">
                          ID: {activeCustomer.id}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span dir="ltr" className="font-mono tabular-nums">
                          {activeCustomer.phoneRaw || activeCustomer.phoneNormalized || 'غير متوفر'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Primary Action Bar: Call + Export Detailed Report */}
                  <div className="flex flex-wrap items-center gap-2">
                    <GlassDropdown<'pdf' | 'excel' | 'csv'>
                      variant="primary"
                      icon={<Download className="h-3.5 w-3.5" />}
                      triggerLabel="تصدير تقرير العميل"
                      ariaLabel="تصدير تقرير العميل التفصيلي"
                      clearSelectedOnClick
                      onChange={handleExport}
                      options={[
                        {
                          value: 'pdf',
                          label: 'تقرير PDF تفصيلي',
                          description: 'ملف جاهز للطباعة أو الحفظ بصيغة PDF',
                          icon: <FileText className="h-4 w-4 text-[#df2531]" />,
                        },
                        {
                          value: 'excel',
                          label: 'سجل الحجوزات Excel (.xls)',
                          description: 'ورقتان: ملخص العميل وسجل الحجوزات',
                          icon: <FileSpreadsheet className="h-4 w-4 text-emerald-500" />,
                        },
                        {
                          value: 'csv',
                          label: 'بيانات العميل CSV',
                          description: 'UTF-8 متوافق مع جميع الجداول',
                          icon: <Table2 className="h-4 w-4 text-[#3cc4b4]" />,
                        },
                      ]}
                    />

                    {formatCallNumber(
                      activeCustomer.phoneRaw || activeCustomer.phoneNormalized,
                      settings.calling,
                    ).telHref && (
                      <a
                        href={
                          formatCallNumber(
                            activeCustomer.phoneRaw || activeCustomer.phoneNormalized,
                            settings.calling,
                          ).telHref!
                        }
                        className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-slate-900 dark:text-white"
                      >
                        <PhoneCall className="h-3.5 w-3.5 text-[var(--brand-primary)]" />
                        <span>اتصال مباشر</span>
                      </a>
                    )}
                  </div>
                </div>

                {/* Actual Database Attributes Grid (No Fabricated Data) */}
                <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                  <div className="glass-card rounded-2xl p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                      <Mail className="h-3.5 w-3.5" />
                      <span>البريد الإلكتروني</span>
                    </div>
                    <div dir="ltr" className="mt-1 truncate text-right font-mono font-semibold text-slate-900 dark:text-zinc-100">
                      {activeCustomer.email ? activeCustomer.email : <span className="font-sans font-normal text-slate-400">غير متوفر</span>}
                    </div>
                  </div>

                  <div className="glass-card rounded-2xl p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>رقم الهوية / التعريف</span>
                    </div>
                    <div dir="ltr" className="mt-1 truncate text-right font-mono font-semibold text-slate-900 dark:text-zinc-100">
                      {activeCustomer.nationalId ? activeCustomer.nationalId : <span className="font-sans font-normal text-slate-400">غير متوفر</span>}
                    </div>
                  </div>

                  <div className="glass-card rounded-2xl p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                      <CalendarDays className="h-3.5 w-3.5" />
                      <span>تاريخ التسجيل / أول حجز</span>
                    </div>
                    <div dir="ltr" className="mt-1 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-zinc-100">
                      {formatZonedDateTime(
                        activeCustomer.stats.firstBookingAt ?? activeCustomer.createdAt,
                        tz,
                        false,
                        clockFormat,
                      )}
                    </div>
                  </div>

                  <div className="glass-card rounded-2xl p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                      <Activity className="h-3.5 w-3.5" />
                      <span>آخر نشاط مسجل</span>
                    </div>
                    <div dir="ltr" className="mt-1 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-zinc-100">
                      {activeCustomer.stats.lastBookingAt
                        ? formatZonedDateTime(activeCustomer.stats.lastBookingAt, tz, false, clockFormat)
                        : formatZonedDateTime(activeCustomer.updatedAt, tz, false, clockFormat)}
                    </div>
                  </div>

                  <div className="glass-card rounded-2xl p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                      <Building2 className="h-3.5 w-3.5" />
                      <span>شركات التأجير المرتبطة</span>
                    </div>
                    <div className="mt-1 truncate font-semibold text-slate-900 dark:text-zinc-100">
                      {activeCustomer.stats.companies.length > 0
                        ? activeCustomer.stats.companies.join('، ')
                        : <span className="font-normal text-slate-400">غير متوفر</span>}
                    </div>
                  </div>

                  <div className="glass-card rounded-2xl p-3 text-xs">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                      <Wallet className="h-3.5 w-3.5" />
                      <span>إجمالي قيمة الحجوزات</span>
                    </div>
                    <div dir="ltr" className="mt-1 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-zinc-100">
                      {activeCustomer.stats.totalAmount != null
                        ? `${activeCustomer.stats.totalAmount.toLocaleString('en-US')} ${activeCustomer.stats.currency ?? ''}`.trim()
                        : <span className="font-sans font-normal text-slate-400">غير متوفر</span>}
                    </div>
                  </div>
                </div>

                {/* Operational KPIs */}
                <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
                  {[
                    { label: 'الإجمالي', value: activeCustomer.stats.totalBookings, cls: 'text-slate-950 dark:text-white' },
                    { label: 'نشطة', value: activeCustomer.stats.active, cls: 'text-[#0d9488] dark:text-[#7ee8d0]' },
                    { label: 'مكتملة', value: activeCustomer.stats.completed, cls: 'text-emerald-600 dark:text-emerald-400' },
                    { label: 'متأخرة', value: activeCustomer.stats.overdue, cls: 'text-[#df2531]' },
                    { label: 'ملغاة', value: activeCustomer.stats.cancelled, cls: 'text-amber-600 dark:text-amber-400' },
                    { label: 'مرفوضة', value: activeCustomer.stats.rejected, cls: 'text-slate-500 dark:text-zinc-400' },
                  ].map((s) => (
                    <div key={s.label} className="glass-card rounded-2xl px-3 py-2.5 text-center">
                      <div className={`font-mono text-lg font-extrabold tabular-nums ${s.cls}`}>
                        {s.value}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-zinc-400">{s.label}</div>
                    </div>
                  ))}
                </div>

                {activeCustomer.notes && (
                  <div className="glass-card mt-4 rounded-2xl p-3.5 text-xs">
                    <span className="font-bold text-slate-800 dark:text-zinc-200">ملاحظات العميل: </span>
                    <span className="text-slate-600 dark:text-zinc-300">{activeCustomer.notes}</span>
                  </div>
                )}
              </div>

              {/* Tab Switch: Booking History vs Activity Timeline */}
              <div className="glass-panel overflow-hidden rounded-3xl">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
                  <div className="glass-segment inline-flex rounded-xl p-0.5">
                    <button
                      type="button"
                      onClick={() => setProfileTab('history')}
                      className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors ${
                        profileTab === 'history'
                          ? 'bg-[var(--brand-primary)] text-white'
                          : 'text-slate-600 hover:text-slate-950 dark:text-zinc-300 dark:hover:text-white'
                      }`}
                    >
                      سجل الحجوزات ({activeCustomer.bookings.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileTab('timeline')}
                      className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors ${
                        profileTab === 'timeline'
                          ? 'bg-[var(--brand-primary)] text-white'
                          : 'text-slate-600 hover:text-slate-950 dark:text-zinc-300 dark:hover:text-white'
                      }`}
                    >
                      الخط الزمني للنشاط ({timelineEvents.length})
                    </button>
                  </div>

                  {profileTab === 'history' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <input
                          type="text"
                          value={historySearch}
                          onChange={(e) => setHistorySearch(e.target.value)}
                          placeholder="بحث برقم الحجز أو السيارة..."
                          className="glass-input w-44 rounded-xl py-1.5 pr-8 pl-2.5 text-xs text-slate-900 dark:text-white"
                        />
                      </div>
                      <GlassDropdown<HistoryStatusFilter>
                        size="sm"
                        ariaLabel="تصفية سجل حجوزات العميل"
                        value={historyStatus}
                        onChange={setHistoryStatus}
                        options={[
                          { value: 'all', label: 'كل الحالات' },
                          { value: 'active', label: 'نشطة' },
                          { value: 'overdue', label: 'متأخرة' },
                          { value: 'completed', label: 'مكتملة' },
                          { value: 'cancelled', label: 'ملغاة' },
                          { value: 'rejected', label: 'مرفوضة' },
                        ]}
                      />
                      <GlassDropdown<HistorySortOrder>
                        size="sm"
                        ariaLabel="ترتيب سجل الحجوزات"
                        value={historySort}
                        onChange={setHistorySort}
                        options={[
                          { value: 'pickup_desc', label: 'الأحدث استلاماً' },
                          { value: 'pickup_asc', label: 'الأقدم استلاماً' },
                          { value: 'created_desc', label: 'الأحدث إنشاءً' },
                          { value: 'amount_desc', label: 'الأعلى قيمة' },
                        ]}
                      />
                    </div>
                  )}
                </div>

                {profileTab === 'history' ? (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {filteredBookings.length === 0 ? (
                      <div className="p-10 text-center text-xs text-slate-500 dark:text-zinc-400">
                        لا توجد حجوزات مطابقة للفلاتر الحالية لهذا العميل.
                      </div>
                    ) : (
                      filteredBookings.map((b) => {
                        const overdue = isPickupOverdue(b, now) || isDropoffOverdue(b, now);
                        const dualTimes = formatDualZonedTimes(b.pickupAt, tzDisplay, clockFormat);
                        return (
                          <div
                            key={b.id}
                            className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                          >
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span dir="ltr" className="font-mono font-extrabold text-slate-950 dark:text-white">
                                  #{b.bookingNumber}
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                    overdue
                                      ? 'bg-[#df2531]/12 text-[#df2531]'
                                      : b.bookingStatus === 'completed'
                                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                                        : 'bg-[#3cc4b4]/12 text-[#0d9488] dark:text-[#7ee8d0]'
                                  }`}
                                >
                                  {overdue ? (
                                    <AlertTriangle className="h-3 w-3" />
                                  ) : b.bookingStatus === 'completed' ? (
                                    <CheckCircle2 className="h-3 w-3" />
                                  ) : null}
                                  {BOOKING_STATUS_LABELS[b.bookingStatus]}
                                </span>
                                <span dir="ltr" className="font-mono text-[10px] text-slate-400">
                                  {b.rawStatus ?? b.bookingStatus}
                                </span>
                                {(b.extensions?.length ?? 0) > 0 && (
                                  <span className="rounded-md bg-amber-500/12 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-600 dark:text-amber-400">
                                    +{b.extensions?.length} ext
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                                <span>{getBookingVehicleLabel(b)}</span>
                                <span aria-hidden="true">·</span>
                                <span>{getBookingCompanyLabel(b)}</span>
                                {b.payment?.paymentStatus && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span dir="ltr" className="font-mono">
                                      Payment: {b.payment.paymentStatus}
                                    </span>
                                  </>
                                )}
                                {dualTimes.map((t) => (
                                  <span key={t.timeZone}>
                                    · {t.label}:{' '}
                                    <span dir="ltr" className="font-mono tabular-nums">
                                      {t.formatted}
                                    </span>
                                  </span>
                                ))}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-3">
                              {typeof b.payment?.totalAmount === 'number' && (
                                <span dir="ltr" className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
                                  {b.payment.totalAmount.toLocaleString('en-US')} {b.payment.currency ?? ''}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => onOpenBooking(b.id)}
                                className="glass-btn inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                              >
                                <ArrowDownLeft className="h-3.5 w-3.5" />
                                <span>فتح</span>
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : (
                  <div className="p-5">
                    {timelineEvents.length === 0 ? (
                      <div className="py-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                        لا توجد أحداث تشغيلية مسجلة لهذا العميل بعد.
                      </div>
                    ) : (
                      <ol className="relative space-y-3 border-r border-[var(--border-glass)] pr-5">
                        {timelineEvents.map((ev) => (
                          <li key={ev.id} className="relative">
                            <span
                              className="absolute -right-[25px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#3cc4b4] dark:border-[#0d1016]"
                              aria-hidden="true"
                            />
                            <div className="glass-card flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs">
                              <div className="space-y-0.5">
                                <div className="font-semibold text-slate-900 dark:text-white">
                                  {ev.title}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                                  {ev.actor}
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                <span dir="ltr" className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-zinc-400">
                                  {formatZonedDateTime(ev.occurredAt, tz, false, clockFormat)}
                                </span>
                                {ev.bookingId && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenBooking(ev.bookingId)}
                                    className="rounded-lg px-2 py-1 text-[11px] font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-primary)]/10"
                                  >
                                    الحجز
                                  </button>
                                )}
                              </div>
                            </div>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                )}
              </div>

              {/* Merge History Audit */}
              {mergeHistory.length > 0 && (
                <div className="glass-panel rounded-3xl p-5">
                  <div className="mb-3 flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-zinc-200">
                    <ShieldCheck className="h-4 w-4 text-emerald-500" />
                    <span>سجل عمليات الدمج الآمن ({mergeHistory.length})</span>
                  </div>
                  <div className="space-y-2 text-xs text-slate-600 dark:text-zinc-400">
                    {mergeHistory.slice(0, 5).map((m) => (
                      <div key={m.id} className="glass-card flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2">
                        <span>
                          نقل <strong className="font-mono text-slate-900 dark:text-white">{m.transferredBookingsCount}</strong> حجز عبر مطابقة{' '}
                          {m.matchReason === 'national_id' ? 'رقم الهوية' : 'الجوال الموحّد'}
                        </span>
                        <span dir="ltr" className="font-mono text-[11px] tabular-nums">
                          {formatZonedDateTime(m.mergedAt, tz, false, clockFormat)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </section>
      </div>
    </div>
  );
}
