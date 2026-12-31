import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitCompare,
  Pause,
  Play,
  RefreshCw,
} from 'lucide-react';
import type { Booking, ReconciliationRecord, SyncJob, SyncJobType, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import { formatZonedDateTime } from '../lib/time';
import { GlassConfirmDialog } from './GlassConfirmDialog';
import { GlassDropdown } from './GlassDropdown';

interface SyncViewProps {
  settings: SystemSettings;
  onOpenBooking: (bookingId: string) => void;
  onSyncChanged: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

const SYNC_TYPE_LABELS: Record<SyncJobType, string> = {
  latest: 'الأحدث (منذ آخر Checkpoint)',
  month: 'شهر محدد',
  year: 'سنة محددة (دفعات)',
  single: 'حجز واحد برقم الحجز',
  manual_now: 'تحديث الآن',
};

export function SyncView({ settings, onOpenBooking, onSyncChanged, onToast }: SyncViewProps) {
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [reconciliations, setReconciliations] = useState<ReconciliationRecord[]>([]);
  const [missingBookings, setMissingBookings] = useState<Booking[]>([]);
  const [checkpoints, setCheckpoints] = useState<
    Record<string, { cursor: string; updatedAt: string; recordsCount: number }>
  >({});
  const [busy, setBusy] = useState(false);

  const [monthParam, setMonthParam] = useState(new Date().toISOString().slice(0, 7));
  const [yearParam, setYearParam] = useState(String(new Date().getFullYear()));
  const [singleNumber, setSingleNumber] = useState('');
  const [confirmYearSyncOpen, setConfirmYearSyncOpen] = useState(false);

  const monthOptions = Array.from({ length: 18 }, (_, i) => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - i);
    const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    return { value: val, label };
  });

  const tz = settings.schedule.primaryTimezone;

  const fetchSyncState = useCallback(async () => {
    try {
      const data = await apiRequest<{
        jobs: SyncJob[];
        checkpoints: Record<string, { cursor: string; updatedAt: string; recordsCount: number }>;
        reconciliations: ReconciliationRecord[];
        missingBookings: Booking[];
      }>('/api/sync');
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      setCheckpoints(data.checkpoints ?? {});
      setReconciliations(Array.isArray(data.reconciliations) ? data.reconciliations : []);
      setMissingBookings(Array.isArray(data.missingBookings) ? data.missingBookings : []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر تحميل حالة المزامنة', 'error');
    }
  }, [onToast]);

  useEffect(() => {
    fetchSyncState();
  }, [fetchSyncState]);

  // Poll rapidly while a batched yearly sync job is actively running
  const activeYearlyJob = jobs.find((j) => j.type === 'year' && (j.status === 'running' || j.status === 'paused'));
  useEffect(() => {
    if (activeYearlyJob?.status !== 'running') return;
    const id = setInterval(fetchSyncState, 700);
    return () => clearInterval(id);
  }, [activeYearlyJob?.status, fetchSyncState]);

  const runSync = async (type: SyncJobType, targetParam?: string) => {
    if (type === 'single' && !targetParam?.trim()) {
      onToast('أدخل رقم الحجز أولاً', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ job?: SyncJob; error?: string }>('/api/sync/trigger', {
        method: 'POST',
        body: JSON.stringify({ type, targetParam }),
      });
      if (res.error) {
        onToast(res.error, 'error');
      } else {
        onToast(`تم تشغيل مزامنة: ${SYNC_TYPE_LABELS[type]}`, 'success');
      }
      await fetchSyncState();
      onSyncChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل تشغيل المزامنة', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async (jobId: string) => {
    try {
      await apiRequest(`/api/sync/${jobId}/pause`, { method: 'POST' });
      onToast('تم إيقاف السحب السنوي مؤقتاً مع حفظ Checkpoint', 'info');
      fetchSyncState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر الإيقاف المؤقت', 'error');
    }
  };

  const handleResume = async (jobId: string) => {
    try {
      await apiRequest(`/api/sync/${jobId}/resume`, { method: 'POST' });
      onToast('تم استكمال السحب من آخر نقطة توقف', 'success');
      fetchSyncState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر استكمال السحب', 'error');
    }
  };

  const handleReconcile = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ record: ReconciliationRecord }>('/api/reconcile', {
        method: 'POST',
      });
      onToast(
        res.record.status === 'matched'
          ? 'المطابقة متطابقة 100% بين المصدر والقاعدة المحلية'
          : `تم اكتشاف اختلاف مطابقة (${Math.abs(res.record.delta)}) دون حذف أي بيانات`,
        res.record.status === 'matched' ? 'success' : 'info',
      );
      await fetchSyncState();
      onSyncChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل تشغيل محرك المطابقة', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sync Triggers Control Grid */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {/* Latest / Now */}
        <div className="flex flex-col justify-between rounded-2xl glass-panel p-5">
          <div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-zinc-50">مزامنة الأحدث / الآن</h3>
            <p className="mt-1 text-xs text-zinc-500">
              سحب التغييرات منذ آخر Checkpoint تلقائياً دون تكرار.
            </p>
            {checkpoints.latest && (
              <div className="mt-2 font-mono text-[11px] text-zinc-500">
                آخر نقطة: {checkpoints.latest.cursor}
              </div>
            )}
          </div>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => runSync('manual_now')}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#df2531] px-3 py-2 text-xs font-semibold text-white hover:bg-[#c51d28] disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>تحديث الآن</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => runSync('latest')}
              className="rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300"
            >
              الأحدث
            </button>
          </div>
        </div>

        {/* Specific Month */}
        <div className="flex flex-col justify-between rounded-2xl glass-panel p-5">
          <div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-zinc-50">سحب شهر محدد</h3>
            <p className="mt-1 text-xs text-zinc-500">
              سحب كافة حجوزات شهر محدد ومطابقة عددها مع المصدر.
            </p>
          </div>
          <div className="mt-4 flex items-center gap-2">
            <GlassDropdown<string>
              size="sm"
              ariaLabel="اختيار الشهر"
              value={monthParam}
              onChange={(val) => setMonthParam(val)}
              options={monthOptions}
              triggerClassName="flex-1 min-w-0 font-mono"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => runSync('month', monthParam)}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-slate-900 hover:text-[var(--brand-primary)] disabled:opacity-50 dark:text-white whitespace-nowrap shrink-0"
            >
              سحب الشهر
            </button>
          </div>
        </div>

        {/* Specific Year (Batched + Pause/Resume) */}
        <div className="flex flex-col justify-between rounded-2xl glass-panel p-5">
          <div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-zinc-50">السحب السنوي بالدفعات</h3>
            <p className="mt-1 text-xs text-zinc-500">
              تقسيم السنة إلى 12 دفعة مع شريط تقدم وإيقاف واستكمال.
            </p>
          </div>
          <div className="mt-4 flex items-center gap-2">
            <GlassDropdown<string>
              size="sm"
              ariaLabel="اختيار السنة"
              value={yearParam}
              onChange={(val) => setYearParam(val)}
              options={[
                { value: '2026', label: '2026' },
                { value: '2025', label: '2025' },
                { value: '2024', label: '2024' },
              ]}
              triggerClassName="flex-1 min-w-0 font-mono"
            />
            <button
              type="button"
              disabled={busy || Boolean(activeYearlyJob && activeYearlyJob.status === 'running')}
              onClick={() => setConfirmYearSyncOpen(true)}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-slate-900 hover:text-[var(--brand-primary)] disabled:opacity-50 dark:text-white whitespace-nowrap shrink-0"
            >
              بدء السحب
            </button>
          </div>
        </div>

        {/* Single Booking Pull */}
        <div className="flex flex-col justify-between rounded-2xl glass-panel p-5">
          <div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-zinc-50">سحب حجز واحد</h3>
            <p className="mt-1 text-xs text-zinc-500">
              سحب وتحديث حجز بعينه عبر رقمه وحفظه محلياً فوراً.
            </p>
          </div>
          <div className="mt-4 flex gap-2">
            <input
              type="text"
              value={singleNumber}
              onChange={(e) => setSingleNumber(e.target.value)}
              placeholder="مثال: RG-99102"
              className="min-w-0 flex-1 glass-input rounded-xl px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-[#F5F5F5]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => runSync('single', singleNumber)}
              className="rounded-lg bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 whitespace-nowrap shrink-0"
            >
              سحب
            </button>
          </div>
        </div>
      </section>

      {/* Live Batched Yearly Progress Bar with Pause / Resume */}
      {activeYearlyJob && (
        <section className="glass-panel-urgent rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-bold text-zinc-950 dark:text-zinc-50">
                السحب السنوي لعام {activeYearlyJob.targetParam} —{' '}
                {activeYearlyJob.status === 'running' ? 'قيد التنفيذ' : 'متوقف مؤقتاً'}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-xs text-zinc-600 tabular-nums dark:text-zinc-400">
                <span>تمت المعالجة: {activeYearlyJob.processedCount} / {activeYearlyJob.totalDiscovered}</span>
                <span>·</span>
                <span>المتبقي: {activeYearlyJob.remainingCount}</span>
                <span>·</span>
                <span>الدفعة: {activeYearlyJob.currentBatch ?? 0}/{activeYearlyJob.totalBatches ?? 12}</span>
                <span>·</span>
                <span>Checkpoint: {activeYearlyJob.checkpointCursor}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {activeYearlyJob.status === 'running' ? (
                <button
                  type="button"
                  onClick={() => handlePause(activeYearlyJob.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3.5 py-2 text-xs font-semibold text-zinc-900 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>إيقاف مؤقت</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleResume(activeYearlyJob.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#df2531] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#c51d28]"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>استكمال من Checkpoint</span>
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div
              style={{
                width: `${Math.round(
                  (activeYearlyJob.processedCount / Math.max(1, activeYearlyJob.totalDiscovered)) * 100,
                )}%`,
              }}
              className="h-full bg-[#df2531] transition-all duration-300"
            />
          </div>
        </section>
      )}

      {/* Reconciliation Engine Panel */}
      <section className="glass-panel rounded-3xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800">
          <div>
            <h2 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
              محرك مطابقة المصدر (Reconciliation Engine)
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              يقارن أعداد الحجوزات بين المصدر وقاعدة البيانات المحلية دون حذف أي حجز تلقائياً عند وجود اختلاف.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleReconcile}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs font-semibold text-zinc-900 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0"
          >
            <GitCompare className="h-3.5 w-3.5 text-[#df2531]" />
            <span>تشغيل مطابقة الآن</span>
          </button>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                <th className="px-3 py-2.5 font-medium">التاريخ</th>
                <th className="px-3 py-2.5 font-medium">عدد المصدر</th>
                <th className="px-3 py-2.5 font-medium">العدد المحلي</th>
                <th className="px-3 py-2.5 font-medium">الفرق</th>
                <th className="px-3 py-2.5 font-medium">مصدر العدد</th>
                <th className="px-3 py-2.5 font-medium">تفصيل الاختلافات</th>
                <th className="px-3 py-2.5 font-medium">الحالة والسبب</th>
                <th className="px-3 py-2.5 font-medium">آخر تحقق</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
              {reconciliations.map((rec) => {
                const countSourceLabel =
                  rec.countSource === 'api_verified'
                    ? 'مطابق من API'
                    : rec.countSource === 'incomplete'
                      ? 'غير مكتمل'
                      : 'محسوب محلياً';
                const countSourceTone =
                  rec.countSource === 'api_verified'
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                    : rec.countSource === 'incomplete'
                      ? 'bg-[#df2531]/12 text-[#df2531] border-[#df2531]/30'
                      : 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25';
                return (
                  <tr key={rec.id} className="align-top">
                    <td className="px-3 py-3 font-mono font-semibold tabular-nums">{rec.dateKey}</td>
                    <td className="px-3 py-3 font-mono tabular-nums">{rec.sourceCount}</td>
                    <td className="px-3 py-3 font-mono tabular-nums">{rec.localCount}</td>
                    <td
                      className={`px-3 py-3 font-mono font-bold tabular-nums ${
                        rec.delta !== 0 ? 'text-[#df2531]' : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                      dir="ltr"
                    >
                      {rec.delta > 0 ? `+${rec.delta}` : rec.delta}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-bold whitespace-nowrap ${countSourceTone}`}>
                        {countSourceLabel}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1.5 text-[10.5px] font-semibold">
                        {rec.exactMatches !== undefined && (
                          <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300">
                            مطابق: {rec.exactMatches}
                          </span>
                        )}
                        {rec.missingCount !== undefined && rec.missingCount > 0 && (
                          <span className="rounded bg-[#df2531]/10 px-1.5 py-0.5 text-[#df2531]">
                            مفقود: {rec.missingCount}
                          </span>
                        )}
                        {rec.duplicateCount !== undefined && rec.duplicateCount > 0 && (
                          <span className="rounded bg-[#df2531]/10 px-1.5 py-0.5 text-[#df2531]">
                            مكرر: {rec.duplicateCount}
                          </span>
                        )}
                        {rec.statusMismatches !== undefined && rec.statusMismatches > 0 && (
                          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                            حالة: {rec.statusMismatches}
                          </span>
                        )}
                        {rec.dateMismatches !== undefined && rec.dateMismatches > 0 && (
                          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                            تاريخ: {rec.dateMismatches}
                          </span>
                        )}
                        {rec.financialMismatches !== undefined && rec.financialMismatches > 0 && (
                          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                            مالي: {rec.financialMismatches}
                          </span>
                        )}
                        {rec.companyMismatches !== undefined && rec.companyMismatches > 0 && (
                          <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
                            شركة: {rec.companyMismatches}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      {rec.status === 'matched' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" /> متطابق
                        </span>
                      ) : (
                        <div>
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="h-3.5 w-3.5" /> اختلاف مطابقة
                          </span>
                          {rec.probableCause && (
                            <div className="mt-0.5 text-[11px] text-zinc-500">{rec.probableCause}</div>
                          )}
                          {rec.discrepancies && rec.discrepancies.length > 0 && (
                            <details className="mt-1.5 text-[11px]">
                              <summary className="cursor-pointer font-semibold text-[#df2531] hover:underline">
                                عرض تفاصيل الفروقات ({rec.discrepancies.length})
                              </summary>
                              <div className="mt-1 max-h-40 overflow-auto rounded-lg border border-zinc-200 bg-white/70 p-2 dark:border-zinc-800 dark:bg-zinc-950/60">
                                <table className="w-full text-right text-[10.5px]">
                                  <thead>
                                    <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                                      <th className="px-1.5 py-1">رقم الحجز</th>
                                      <th className="px-1.5 py-1">النوع</th>
                                      <th className="px-1.5 py-1">الحقل</th>
                                      <th className="px-1.5 py-1">API</th>
                                      <th className="px-1.5 py-1">المحلي</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                                    {rec.discrepancies.slice(0, 50).map((d, di) => (
                                      <tr key={di}>
                                        <td dir="ltr" className="px-1.5 py-1 font-mono font-semibold">#{d.bookingNumber}</td>
                                        <td className="px-1.5 py-1">{d.type}</td>
                                        <td dir="ltr" className="px-1.5 py-1 font-mono">{d.field ?? '—'}</td>
                                        <td dir="ltr" className="px-1.5 py-1 font-mono text-emerald-700 dark:text-emerald-300">{d.sourceValue || 'غير متوفر'}</td>
                                        <td dir="ltr" className="px-1.5 py-1 font-mono text-[#df2531]">{d.localValue || 'غير متوفر'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </details>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono text-zinc-500 tabular-nums whitespace-nowrap">
                      {formatZonedDateTime(rec.checkedAt, tz)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {missingBookings.length > 0 && (
          <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="font-semibold text-zinc-800 dark:text-zinc-200">
              حجوزات محفوظة محلياً ولم تظهر في آخر سحب (سياسة عدم الحذف التلقائي):
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {missingBookings.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onOpenBooking(b.id)}
                  className="font-semibold text-[#df2531] hover:underline"
                >
                  <span dir="ltr" className="font-mono">#{b.bookingNumber}</span> ({b.customerName})
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Sync Job Logs Table */}
      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <h2 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
            سجل عمليات المزامنة (Sync Logs)
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                <th className="px-4 py-3 font-medium">النوع / النطاق</th>
                <th className="px-4 py-3 font-medium">الحالة</th>
                <th className="px-4 py-3 font-medium">المكتشف</th>
                <th className="px-4 py-3 font-medium">المضاف</th>
                <th className="px-4 py-3 font-medium">المحدث</th>
                <th className="px-4 py-3 font-medium">غير المتغير</th>
                <th className="px-4 py-3 font-medium">الفاشل</th>
                <th className="px-4 py-3 font-medium">المدة</th>
                <th className="px-4 py-3 font-medium">وقت البدء</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
              {jobs.map((job) => (
                <tr key={job.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                      {SYNC_TYPE_LABELS[job.type]}
                    </div>
                    {job.targetParam && (
                      <div className="font-mono text-[11px] text-zinc-500">{job.targetParam}</div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`font-semibold ${
                        job.status === 'completed'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : job.status === 'failed'
                            ? 'text-[#df2531]'
                            : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {job.status === 'completed'
                        ? 'مكتمل'
                        : job.status === 'running'
                          ? 'قيد التشغيل'
                          : job.status === 'paused'
                            ? 'متوقف مؤقتاً'
                            : 'فشل'}
                    </span>
                    {job.failureReasons.length > 0 && (
                      <div className="mt-0.5 text-[11px] text-[#df2531]">{job.failureReasons[0]}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums">{job.totalDiscovered}</td>
                  <td className="px-4 py-3 font-mono text-emerald-600 tabular-nums dark:text-emerald-400">
                    +{job.addedCount}
                  </td>
                  <td className="px-4 py-3 font-mono text-sky-600 tabular-nums dark:text-sky-400">
                    {job.updatedCount}
                  </td>
                  <td className="px-4 py-3 font-mono text-zinc-500 tabular-nums">{job.unchangedCount}</td>
                  <td className="px-4 py-3 font-mono text-[#df2531] tabular-nums">{job.failedCount}</td>
                  <td className="px-4 py-3 font-mono tabular-nums">{job.durationMs}ms</td>
                  <td className="px-4 py-3 font-mono text-zinc-500 tabular-nums">
                    {formatZonedDateTime(job.startedAt, tz)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <GlassConfirmDialog
        open={confirmYearSyncOpen}
        onClose={() => setConfirmYearSyncOpen(false)}
        onConfirm={async () => {
          const res = await apiRequest<{ job?: SyncJob; error?: string }>('/api/sync/trigger', {
            method: 'POST',
            body: JSON.stringify({ type: 'year', targetParam: yearParam }),
          });
          if (res.error) throw new Error(res.error);
          onToast(`تم تشغيل السحب السنوي لسنة ${yearParam}`, 'success');
          await fetchSyncState();
          onSyncChanged();
        }}
        tone="warning"
        title={`بدء السحب السنوي لسنة ${yearParam}؟`}
        description="سيتم سحب كافة حجوزات السنة على 12 دفعة متتابعة مع إمكانية الإيقاف المؤقت والاستكمال. لن تُحذف أي بيانات محلية."
        itemLabel={`السنة المستهدفة: ${yearParam}`}
        itemDetail="12 دفعة شهرية · يحافظ على السجلات الحالية"
        confirmLabel="بدء السحب السنوي"
        cancelLabel="إلغاء"
        loadingLabel="جاري بدء المزامنة..."
        successLabel="تم البدء"
      />
    </div>
  );
}
