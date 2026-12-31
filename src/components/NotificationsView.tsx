import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Bell,
  BellRing,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  Info,
  MailOpen,
  Search,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { SystemNotification, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import { humanizeSystemError } from '../lib/plainArabic';
import { playAlertChime } from '../lib/sound';
import { formatDualZonedTimes } from '../lib/time';
import { GlassConfirmDialog } from './GlassConfirmDialog';
import { NotificationListSkeleton } from './Skeleton';

type AlertFilter = 'all' | 'unread' | 'urgent' | 'schedule' | 'sync';

interface NotificationsViewProps {
  settings: SystemSettings;
  onUpdateSettings: (partial: Partial<SystemSettings>) => void;
  onOpenBooking: (bookingId: string) => void;
  onNotificationsChanged: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

const SCHEDULE_TYPES = new Set([
  'new_booking',
  'pending_booking',
  'pickup_in_5m',
  'pickup_due',
  'dropoff_in_5m',
  'dropoff_due',
  'pickup_overdue',
  'dropoff_overdue',
  'booking_extended',
  'extension_requested',
  'extension_confirmed',
  'extension_rejected',
  'extension_failed',
  'booking_date_changed',
  'overdue_resolved',
  'overdue_remains_active',
]);

const SYNC_TYPES = new Set([
  'sync_failed',
  'sync_stalled',
  'reconciliation_mismatch',
  'integration_error',
]);

function formatRelativeTime(iso: string): string {
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(diffSec)) return '';
  if (diffSec < 60 && diffSec >= -60) return 'just now';
  if (diffSec < 0) {
    const mins = Math.ceil(Math.abs(diffSec) / 60);
    if (mins < 60) return `in ${mins}m`;
    const hrs = Math.ceil(mins / 60);
    return `in ${hrs}h`;
  }
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function NotificationsView({
  settings,
  onUpdateSettings,
  onOpenBooking,
  onNotificationsChanged,
  onToast,
}: NotificationsViewProps) {
  const [notifications, setNotifications] = useState<SystemNotification[]>([]);
  const [filter, setFilter] = useState<AlertFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<{
    mode: 'single' | 'bulk' | 'clear_read';
    id?: string;
    title?: string;
    count?: number;
  } | null>(null);

  const [desktopPermission, setDesktopPermission] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );
  const [swReady, setSwReady] = useState(false);

  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '12h';

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ notifications: SystemNotification[] }>('/api/notifications');
      setNotifications(data.notifications);
      setSelectedIds((prev) => {
        const valid = new Set(data.notifications.map((n) => n.id));
        const next = new Set<string>();
        prev.forEach((id) => {
          if (valid.has(id)) next.add(id);
        });
        return next;
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحميل التنبيهات', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    fetchNotifications();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration('/sw.js').then((reg) => {
        setSwReady(Boolean(reg));
      });
    }
  }, [fetchNotifications]);

  const markRead = async (id: string) => {
    setBusyAction(true);
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
      await fetchNotifications();
      onNotificationsChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحديث التنبيه', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const markUnread = async (id: string) => {
    setBusyAction(true);
    try {
      await apiRequest(`/api/notifications/${id}/unread`, { method: 'POST' });
      await fetchNotifications();
      onNotificationsChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحديد الإشعار كغير مقروء', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const markAllRead = async () => {
    setBusyAction(true);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      onToast('تم تحديد جميع الإشعارات كمقروءة', 'success');
      await fetchNotifications();
      onNotificationsChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر التحديث', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const executeConfirmedDelete = async () => {
    if (!confirmDelete) return;
    setBusyAction(true);
    try {
      if (confirmDelete.mode === 'single' && confirmDelete.id) {
        await apiRequest(`/api/notifications/${confirmDelete.id}`, { method: 'DELETE' });
        onToast('تم حذف الإشعار بشكل دائم', 'success');
      } else if (confirmDelete.mode === 'bulk') {
        const ids = Array.from(selectedIds);
        const res = await apiRequest<{ affected: number }>('/api/notifications/bulk', {
          method: 'POST',
          body: JSON.stringify({ action: 'delete', ids }),
        });
        setSelectedIds(new Set());
        onToast(`تم حذف ${res.affected} إشعار بشكل دائم`, 'success');
      } else if (confirmDelete.mode === 'clear_read') {
        const res = await apiRequest<{ affected: number }>('/api/notifications/bulk', {
          method: 'POST',
          body: JSON.stringify({ action: 'clear_read' }),
        });
        setSelectedIds(new Set());
        onToast(`تم مسح ${res.affected} إشعار مقروء/ملغى`, 'success');
      }
      await fetchNotifications();
      onNotificationsChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر حذف الإشعارات';
      onToast(msg, 'error');
      throw err;
    } finally {
      setBusyAction(false);
    }
  };

  const executeBulkAction = async (action: 'read' | 'unread') => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBusyAction(true);
    try {
      const res = await apiRequest<{ affected: number }>('/api/notifications/bulk', {
        method: 'POST',
        body: JSON.stringify({ action, ids }),
      });
      onToast(
        action === 'read'
          ? `تم تحديد ${res.affected} إشعار كمقروء`
          : `تم تحديد ${res.affected} إشعار كغير مقروء`,
        'success',
      );
      setSelectedIds(new Set());
      await fetchNotifications();
      onNotificationsChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تنفيذ الإجراء الجماعي', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const enableDesktopAndSw = async () => {
    if ('serviceWorker' in navigator) {
      try {
        await navigator.serviceWorker.register('/sw.js');
        setSwReady(true);
      } catch {
        // continue
      }
    }
    if (typeof Notification !== 'undefined') {
      const perm = await Notification.requestPermission();
      setDesktopPermission(perm);
      if (perm === 'granted') {
        onUpdateSettings({
          notifications: { ...settings.notifications, desktopEnabled: true, webPushEnabled: true },
        });
        onToast('تم تفعيل تنبيهات المتصفح بنجاح', 'success');
      } else {
        onToast('لم يتم منح إذن إشعارات المتصفح', 'info');
      }
    } else {
      onToast('المتصفح الحالي لا يدعم تنبيهات سطح المكتب', 'info');
    }
  };

  const visible = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notifications.filter((n) => {
      if (filter === 'unread' && (n.cancelledAt || n.readAt)) return false;
      if (filter === 'urgent' && (n.cancelledAt || n.severity !== 'critical')) return false;
      if (filter === 'schedule' && !SCHEDULE_TYPES.has(n.eventType)) return false;
      if (filter === 'sync' && !SYNC_TYPES.has(n.eventType)) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.message.toLowerCase().includes(q) ||
        (n.bookingNumber ?? '').toLowerCase().includes(q)
      );
    });
  }, [notifications, filter, searchQuery]);

  const readCount = useMemo(
    () => notifications.filter((n) => Boolean(n.readAt || n.cancelledAt)).length,
    [notifications],
  );

  const allVisibleSelected =
    visible.length > 0 && visible.every((n) => selectedIds.has(n.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        visible.forEach((n) => next.delete(n.id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        visible.forEach((n) => next.add(n.id));
        return next;
      });
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filterTabs: Array<{ key: AlertFilter; label: string; count: number }> = [
    { key: 'all', label: 'الكل', count: notifications.length },
    {
      key: 'unread',
      label: 'غير مقروءة',
      count: notifications.filter((n) => !n.cancelledAt && !n.readAt).length,
    },
    {
      key: 'urgent',
      label: 'عاجل',
      count: notifications.filter((n) => !n.cancelledAt && n.severity === 'critical').length,
    },
    {
      key: 'schedule',
      label: 'مواعيد',
      count: notifications.filter((n) => SCHEDULE_TYPES.has(n.eventType)).length,
    },
    {
      key: 'sync',
      label: 'مزامنة',
      count: notifications.filter((n) => SYNC_TYPES.has(n.eventType)).length,
    },
  ];

  return (
    <div className="space-y-5">
      {/* Header & Quick Channels */}
      <section className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-3xl p-5">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            مركز الإشعارات
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
            إدارة كاملة للتنبيهات مع الحذف الآمن والتحديد الجماعي والمسح السريع للمقروءة.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const next = !settings.notifications.soundEnabled;
              onUpdateSettings({ notifications: { ...settings.notifications, soundEnabled: next } });
              if (next) playAlertChime('info');
            }}
            className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-800 dark:text-zinc-200"
          >
            {settings.notifications.soundEnabled ? (
              <Volume2 className="h-3.5 w-3.5 text-[var(--brand-primary)]" />
            ) : (
              <VolumeX className="h-3.5 w-3.5 text-slate-400" />
            )}
            <span>{settings.notifications.soundEnabled ? 'الصوت مفعّل' : 'الصوت صامت'}</span>
          </button>

          <button
            type="button"
            onClick={enableDesktopAndSw}
            className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-800 dark:text-zinc-200"
          >
            <BellRing className="h-3.5 w-3.5 text-[var(--brand-primary)]" />
            <span>
              {desktopPermission === 'granted' && swReady
                ? 'تنبيهات المتصفح نشطة'
                : 'تفعيل تنبيهات المتصفح'}
            </span>
          </button>

          {readCount > 0 && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmDelete({ mode: 'clear_read', count: readCount })}
              className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-700 hover:text-[#df2531] disabled:opacity-50 dark:text-zinc-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>مسح المقروء ({readCount})</span>
            </button>
          )}

          <button
            type="button"
            disabled={busyAction}
            onClick={markAllRead}
            className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <CheckCheck className="h-3.5 w-3.5" />
            <span>تحديد الكل كمقروء</span>
          </button>
        </div>
      </section>

      {/* Search + Type Filter Tabs */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5">
        <nav aria-label="تصفية الإشعارات" className="flex flex-wrap items-center gap-1.5">
          {filterTabs.map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                    : 'text-slate-600 hover:bg-black/[0.04] dark:text-zinc-300 dark:hover:bg-white/[0.06]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    active ? 'text-white/90' : 'text-slate-400'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </nav>

        <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="بحث في الإشعارات"
            placeholder="بحث بالعنوان أو رقم الحجز..."
            className="glass-input w-full rounded-xl py-1.5 pr-9 pl-8 text-xs text-slate-900 dark:text-white"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="مسح البحث"
              onClick={() => setSearchQuery('')}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Multi-Select Bulk Controls Bar */}
      {visible.length > 0 && (
        <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-2.5 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-700 dark:text-zinc-200">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleSelectAllVisible}
              className="h-4 w-4 rounded accent-[var(--brand-primary)]"
            />
            <span>تحديد الكل المعروض ({visible.length})</span>
            {selectedIds.size > 0 && (
              <span className="rounded-md bg-[var(--brand-primary)]/14 px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--brand-primary)] tabular-nums">
                {selectedIds.size} محدد
              </span>
            )}
          </label>

          <AnimatePresence>
            {selectedIds.size > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                className="flex flex-wrap items-center gap-1.5"
              >
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => executeBulkAction('read')}
                  className="glass-btn inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 font-semibold text-slate-800 dark:text-zinc-100"
                >
                  <CheckCheck className="h-3.5 w-3.5 text-[#3cc4b4]" />
                  <span>تحديد كمقروء</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => executeBulkAction('unread')}
                  className="glass-btn inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 font-semibold text-slate-800 dark:text-zinc-100"
                >
                  <MailOpen className="h-3.5 w-3.5 text-amber-500" />
                  <span>تحديد كغير مقروء</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => setConfirmDelete({ mode: 'bulk', count: selectedIds.size })}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#df2531]/35 bg-[#df2531]/12 px-2.5 py-1.5 font-semibold text-[#df2531] transition-colors hover:bg-[#df2531] hover:text-white"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>حذف المحدد</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="px-2 py-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  إلغاء التحديد
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Notifications List */}
      <section className="glass-panel divide-y divide-[var(--border-subtle)] overflow-hidden rounded-3xl">
        {loading && notifications.length === 0 ? (
          <NotificationListSkeleton count={5} />
        ) : visible.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500 dark:text-zinc-400">
            لا توجد إشعارات مطابقة للبحث أو التصنيف حالياً.
          </div>
        ) : (
          visible.map((n, idx) => {
            const isSyncErr = SYNC_TYPES.has(n.eventType);
            const humanized = isSyncErr ? humanizeSystemError(`${n.title} ${n.message}`) : null;
            const displayTitle = humanized ? humanized.title : n.title;
            const displayMessage = humanized ? humanized.description : n.message;
            const dualTimes = formatDualZonedTimes(
              n.scheduledFor ?? n.createdAt,
              tzDisplay,
              clockFormat,
            );
            const isSelected = selectedIds.has(n.id);
            const isUnread = !n.readAt && !n.cancelledAt;

            return (
              <motion.div
                key={n.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16, delay: Math.min(idx * 0.02, 0.14) }}
                className={`flex flex-wrap items-start justify-between gap-4 px-5 py-4 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03] ${
                  isSelected
                    ? 'bg-[#3cc4b4]/[0.08]'
                    : isUnread
                      ? 'bg-[var(--brand-primary)]/[0.045]'
                      : ''
                }`}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelectOne(n.id)}
                    aria-label={`تحديد الإشعار: ${displayTitle}`}
                    className="mt-1 h-4 w-4 shrink-0 rounded accent-[var(--brand-primary)]"
                  />

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {n.severity === 'critical' ? (
                        <AlertTriangle className="h-4 w-4 shrink-0 text-[#df2531]" />
                      ) : n.severity === 'warning' ? (
                        <Bell className="h-4 w-4 shrink-0 text-amber-500" />
                      ) : (
                        <Info className="h-4 w-4 shrink-0 text-[#3cc4b4]" />
                      )}
                      <span className="text-sm font-bold text-slate-950 dark:text-white">
                        {displayTitle}
                      </span>
                      {isUnread && (
                        <span className="text-[11px] font-semibold text-[var(--brand-primary)]">
                          · جديد
                        </span>
                      )}
                      {n.cancelledAt && (
                        <span className="text-[11px] text-slate-400">· ملغى تلقائياً</span>
                      )}
                      {n.readAt && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" /> مقروء
                        </span>
                      )}
                      <span dir="ltr" className="font-mono text-[10px] text-slate-400">
                        {formatRelativeTime(n.createdAt)}
                      </span>
                    </div>

                    <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                      {displayMessage}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-slate-400">
                      {dualTimes.map((t, i) => (
                        <span key={t.timeZone} className="inline-flex items-center gap-1">
                          {i > 0 && <span aria-hidden="true">·</span>}
                          {dualTimes.length > 1 && <span>{t.label}:</span>}
                          <span dir="ltr" className="font-mono tabular-nums">
                            {t.formatted}
                          </span>
                        </span>
                      ))}
                      {n.bookingNumber && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span dir="ltr" className="font-mono text-slate-500 dark:text-zinc-300">
                            #{n.bookingNumber}
                          </span>
                        </>
                      )}
                    </div>

                    {isSyncErr && humanized && (
                      <details className="pt-1.5">
                        <summary className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200">
                          <ChevronDown className="h-3 w-3" />
                          <span>التفاصيل الفنية للمسؤول</span>
                        </summary>
                        <div className="glass-card mt-2 rounded-xl p-2.5 font-mono text-[11px] text-slate-600 dark:text-zinc-400">
                          <div>{humanized.technical}</div>
                          <div className="mt-1">
                            القنوات: {n.deliveries.map((d) => `${d.channel} (${d.status})`).join(' · ')}
                          </div>
                        </div>
                      </details>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {n.bookingId && (
                    <button
                      type="button"
                      onClick={() => onOpenBooking(n.bookingId!)}
                      className="glass-btn rounded-xl px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-zinc-200"
                    >
                      فتح الحجز
                    </button>
                  )}

                  {isUnread ? (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => markRead(n.id)}
                      className="rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-zinc-200"
                    >
                      تم الاطلاع
                    </button>
                  ) : !n.cancelledAt ? (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => markUnread(n.id)}
                      title="تحديد كغير مقروء"
                      aria-label="تحديد كغير مقروء"
                      className="glass-btn flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:text-amber-500 disabled:opacity-50"
                    >
                      <MailOpen className="h-3.5 w-3.5" />
                    </button>
                  ) : null}

                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() =>
                      setConfirmDelete({ mode: 'single', id: n.id, title: displayTitle })
                    }
                    title="حذف الإشعار نهائياً"
                    aria-label={`حذف الإشعار ${displayTitle}`}
                    className="glass-btn flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:border-[#df2531]/40 hover:bg-[#df2531]/10 hover:text-[#df2531] disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </motion.div>
            );
          })
        )}
      </section>

      {/* Unified Liquid Glass Delete Confirmation Dialog */}
      <GlassConfirmDialog
        open={Boolean(confirmDelete)}
        onClose={() => !busyAction && setConfirmDelete(null)}
        onConfirm={executeConfirmedDelete}
        tone="danger"
        title={
          confirmDelete?.mode === 'single'
            ? 'حذف الإشعار؟'
            : confirmDelete?.mode === 'bulk'
              ? 'حذف الإشعارات المحددة؟'
              : 'مسح الإشعارات المقروءة؟'
        }
        description={
          confirmDelete?.mode === 'single'
            ? 'سيتم حذف هذا الإشعار نهائياً من النظام ولا يمكن التراجع عن هذا الإجراء.'
            : confirmDelete?.mode === 'bulk'
              ? 'سيتم حذف جميع الإشعارات المحددة نهائياً من النظام ولا يمكن التراجع عن هذا الإجراء.'
              : 'سيتم مسح جميع الإشعارات المقروءة والملغاة نهائياً من النظام.'
        }
        itemLabel={
          confirmDelete?.mode === 'single'
            ? confirmDelete.title
            : confirmDelete?.count !== undefined
              ? `${confirmDelete.count} إشعار`
              : undefined
        }
        confirmLabel={confirmDelete?.mode === 'single' ? 'حذف الإشعار' : 'تأكيد الحذف النهائي'}
        cancelLabel="إلغاء"
        loadingLabel="جاري الحذف..."
        successLabel="تم الحذف"
      />
    </div>
  );
}
