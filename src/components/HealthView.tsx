import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type { AuditLogEntry, HealthCheckItem, IncidentRecord, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import { formatZonedDateTime } from '../lib/time';
import { GlassDropdown } from './GlassDropdown';

interface HealthViewProps {
  settings: SystemSettings;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  onDataRestored: () => void;
}

export function HealthView({ settings, onToast, onDataRestored }: HealthViewProps) {
  const [checks, setChecks] = useState<HealthCheckItem[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [running, setRunning] = useState(false);

  const tz = settings.schedule.primaryTimezone;

  const fetchHealth = useCallback(async () => {
    try {
      const data = await apiRequest<{
        checks: HealthCheckItem[];
        incidents: IncidentRecord[];
        auditLogs: AuditLogEntry[];
      }>('/api/health');
      setChecks(data.checks);
      setIncidents(data.incidents);
      setAuditLogs(data.auditLogs);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر تحميل حالة صحة النظام', 'error');
    }
  }, [onToast]);

  useEffect(() => {
    fetchHealth();
  }, [fetchHealth]);

  const runFullHealthCheck = async () => {
    setRunning(true);
    try {
      const res = await apiRequest<{ checks: HealthCheckItem[] }>('/api/health/run', {
        method: 'POST',
      });
      setChecks(res.checks);
      onToast('اكتمل الفحص الشامل لمكونات TOP GUN الثمانية', 'success');
      fetchHealth();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل الفحص الشامل', 'error');
    } finally {
      setRunning(false);
    }
  };

  const updateIncidentStatus = async (id: string, status: IncidentRecord['status']) => {
    try {
      await apiRequest(`/api/incidents/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      onToast(`تم تحديث حالة الحادثة ${id}`, 'success');
      fetchHealth();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل تحديث الحادثة', 'error');
    }
  };

  const exportBackup = async () => {
    try {
      const snapshot = await apiRequest<Record<string, unknown>>('/api/system/backup');
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `topgun-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('تم تصدير النسخة الاحتياطية بنجاح (بدون أسرار التشفير)', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل التصدير', 'error');
    }
  };

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await apiRequest<{ bookingsCount: number; customersCount: number }>(
        '/api/system/restore',
        {
          method: 'POST',
          body: JSON.stringify(parsed),
        },
      );
      onToast(
        `تمت استعادة النسخة الاحتياطية (${res.bookingsCount} حجز · ${res.customersCount} عميل)`,
        'success',
      );
      onDataRestored();
      fetchHealth();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'ملف النسخة الاحتياطية غير صالح', 'error');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-3xl p-5">
        <div>
          <h2 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
            مركز مراقبة صحة النظام (System Health)
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            فحص حي لـ Rental Gate API، قاعدة البيانات، المصادقة، محرك المزامنة، Cron، Web Push، Service Worker، والتخزين.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={exportBackup}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200"
          >
            <Download className="h-3.5 w-3.5" />
            <span>نسخ احتياطي JSON</span>
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200">
            <Upload className="h-3.5 w-3.5" />
            <span>استعادة نسخة</span>
            <input type="file" accept="application/json" onChange={handleRestoreFile} className="hidden" />
          </label>
          <button
            type="button"
            disabled={running}
            onClick={runFullHealthCheck}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#df2531] px-4 py-2 text-xs font-semibold text-white hover:bg-[#c51d28] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
            <span>{running ? 'جاري الفحص...' : 'تشغيل فحص شامل'}</span>
          </button>
        </div>
      </div>

      {/* 8 Subsystems Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {checks.map((item) => (
          <div
            key={item.id}
            className={`flex flex-col justify-between rounded-2xl p-4 transition-all hover:-translate-y-0.5 ${
              item.status === 'down'
                ? 'glass-panel-urgent'
                : 'glass-panel'
            }`}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-zinc-950 dark:text-zinc-50">{item.label}</span>
                {item.status === 'healthy' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : item.status === 'degraded' ? (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                ) : (
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[#df2531]" />
                )}
              </div>
              <div className="mt-1.5 flex items-center gap-2 text-xs">
                <span
                  className={`font-semibold ${
                    item.status === 'healthy'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : item.status === 'degraded'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-[#df2531]'
                  }`}
                >
                  {item.status === 'healthy' ? 'سليم' : item.status === 'degraded' ? 'تنبيه جزئي' : 'متعطل'}
                </span>
                <span className="text-zinc-400">·</span>
                <span className="font-mono text-zinc-500 tabular-nums">{item.latencyMs} ms</span>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                {item.technicalDetails}
              </p>
              {item.failureReason && (
                <p className="mt-2 text-[11px] font-medium text-[#df2531]">{item.failureReason}</p>
              )}
              {item.suggestedResolution && (
                <p className="mt-1 text-[11px] text-zinc-500">
                  <strong>الحل المقترح:</strong> {item.suggestedResolution}
                </p>
              )}
            </div>
            <div className="mt-3 border-t border-zinc-100 pt-2 font-mono text-[10px] text-zinc-500 tabular-nums dark:border-zinc-800/70">
              آخر فحص: {formatZonedDateTime(item.checkedAt, tz, true)}
            </div>
          </div>
        ))}
      </div>

      {/* Incident Management & Audit Log */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="glass-panel rounded-3xl p-5 lg:col-span-7">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[#df2531]" />
            <h3 className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50">
              إدارة الحوادث (Incident Management)
            </h3>
          </div>
          <div className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {incidents.map((inc) => (
              <div key={inc.id} className="py-3.5 first:pt-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-bold text-[#df2531]">{inc.id}</span>
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">{inc.title}</span>
                  </div>
                  <GlassDropdown<IncidentRecord['status']>
                    size="sm"
                    ariaLabel={`حالة الحادثة ${inc.id}`}
                    value={inc.status}
                    onChange={(val) => updateIncidentStatus(inc.id, val)}
                    options={[
                      { value: 'open', label: 'مفتوحة' },
                      { value: 'investigating', label: 'قيد المتابعة' },
                      { value: 'resolved', label: 'تم الحل' },
                    ]}
                  />
                </div>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{inc.summary}</p>
                <div className="mt-1.5 font-mono text-[11px] text-zinc-500 tabular-nums">
                  فُتحت: {formatZonedDateTime(inc.openedAt, tz)}
                  {inc.resolvedAt && ` · أُغلقت: ${formatZonedDateTime(inc.resolvedAt, tz)}`}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="glass-panel rounded-3xl p-5 lg:col-span-5">
          <h3 className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50">
            سجل التدقيق الأمني والتشغيلي (Audit Logs)
          </h3>
          <div className="mt-4 max-h-[340px] divide-y divide-zinc-100 overflow-y-auto text-xs dark:divide-zinc-800/70">
            {auditLogs.map((log) => (
              <div key={log.id} className="py-2.5 first:pt-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">
                    {log.action}
                  </span>
                  <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
                    {formatZonedDateTime(log.createdAt, tz)}
                  </span>
                </div>
                <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">{log.summary}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
