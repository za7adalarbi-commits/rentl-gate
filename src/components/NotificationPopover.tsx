import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  Info,
  RefreshCw,
  Settings,
  Trash2,
} from 'lucide-react';
import type { SystemNotification, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import { formatZonedDateTimeWithCity } from '../lib/time';
import { GlassConfirmDialog } from './GlassConfirmDialog';

type PopoverCategory = 'all' | 'unread' | 'critical' | 'bookings' | 'pickups' | 'returns' | 'sync';

interface NotificationPopoverProps {
  unreadCount: number;
  settings: SystemSettings;
  onOpenBooking: (bookingId: string) => void;
  onOpenAllNotifications: () => void;
  onOpenNotificationSettings: () => void;
  onNotificationsChanged: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

const BOOKING_TYPES = new Set(['new_booking', 'pending_booking', 'booking_extended']);
const PICKUP_TYPES = new Set(['pickup_in_5m', 'pickup_due', 'pickup_overdue']);
const RETURN_TYPES = new Set(['dropoff_in_5m', 'dropoff_due', 'dropoff_overdue']);
const SYNC_TYPES = new Set(['sync_failed', 'sync_stalled', 'reconciliation_mismatch', 'integration_error']);

const CATEGORIES: Array<{ key: PopoverCategory; label: string }> = [
  { key: 'all', label: 'الكل' },
  { key: 'unread', label: 'غير مقروءة' },
  { key: 'critical', label: 'حرجة' },
  { key: 'bookings', label: 'حجوزات' },
  { key: 'pickups', label: 'استلام' },
  { key: 'returns', label: 'تسليم' },
  { key: 'sync', label: 'مزامنة' },
];

export function NotificationPopover({
  unreadCount,
  settings,
  onOpenBooking,
  onOpenAllNotifications,
  onOpenNotificationSettings,
  onNotificationsChanged,
  onToast,
}: NotificationPopoverProps) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<PopoverCategory>('all');
  const [items, setItems] = useState<SystemNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  const tz = settings.schedule.primaryTimezone;
  const clockFormat = settings.schedule.clockFormat ?? '12h';

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ notifications: SystemNotification[] }>('/api/notifications');
      setItems(res.notifications);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحميل الإشعارات', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (!open) return;
    loadNotifications();
  }, [open, loadNotifications]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const markRead = async (id: string) => {
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
      setItems((prev) =>
        prev.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)),
      );
      onNotificationsChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحديث الإشعار', 'error');
    }
  };

  const markAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      const nowIso = new Date().toISOString();
      setItems((prev) => prev.map((n) => (n.readAt ? n : { ...n, readAt: nowIso })));
      onNotificationsChanged();
      onToast('تم تحديد جميع الإشعارات كمقروءة', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر التحديث', 'error');
    }
  };

  const [pendingDelete, setPendingDelete] = useState<SystemNotification | null>(null);

  const confirmDeleteNotification = async () => {
    if (!pendingDelete) return;
    try {
      await apiRequest(`/api/notifications/${pendingDelete.id}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((n) => n.id !== pendingDelete.id));
      onNotificationsChanged();
      onToast('تم حذف الإشعار نهائياً', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر حذف الإشعار';
      onToast(msg, 'error');
      throw err;
    }
  };

  const filtered = useMemo(() => {
    return items.filter((n) => {
      if (category === 'unread') return !n.cancelledAt && !n.readAt;
      if (category === 'critical') return !n.cancelledAt && n.severity === 'critical';
      if (category === 'bookings') return BOOKING_TYPES.has(n.eventType);
      if (category === 'pickups') return PICKUP_TYPES.has(n.eventType);
      if (category === 'returns') return RETURN_TYPES.has(n.eventType);
      if (category === 'sync') return SYNC_TYPES.has(n.eventType);
      return true;
    }).slice(0, 12);
  }, [items, category]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`الإشعارات (${unreadCount} غير مقروءة)`}
        onClick={() => setOpen((v) => !v)}
        className={`glass-btn relative flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
          open
            ? 'border-[#df2531]/50 text-[#df2531]'
            : 'text-slate-600 hover:text-slate-950 dark:text-white/70 dark:hover:text-white'
        }`}
      >
        <Bell className="h-4 w-4" />
        <AnimatePresence>
          {unreadCount > 0 && (
            <motion.span
              key={unreadCount}
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.6, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 450, damping: 24 }}
              dir="ltr"
              className="absolute -left-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#df2531] px-1 font-mono text-[10px] font-bold text-white tabular-nums shadow-[0_0_12px_rgba(223,37,49,0.65)]"
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </motion.span>
          )}
        </AnimatePresence>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.97 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            role="dialog"
            aria-label="مركز الإشعارات السريع"
            className="glass-popover fixed left-3 right-3 top-[68px] z-50 overflow-hidden rounded-3xl sm:absolute sm:left-0 sm:right-auto sm:top-11 sm:w-[390px]"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-950 dark:text-white">
                  الإشعارات المباشرة
                </h3>
                <p className="text-[11px] tabular-nums text-slate-500 dark:text-white/55">
                  {unreadCount > 0 ? `${unreadCount} غير مقروءة` : 'لا توجد إشعارات جديدة'}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={loadNotifications}
                  aria-label="تحديث الإشعارات"
                  className="glass-btn flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 dark:text-white/70"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={markAllRead}
                  title="تحديد الكل كمقروء"
                  aria-label="تحديد الكل كمقروء"
                  className="glass-btn flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 dark:text-[#7ee8d0]"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenNotificationSettings();
                  }}
                  title="تفضيلات التنبيهات"
                  aria-label="تفضيلات التنبيهات"
                  className="glass-btn flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 dark:text-white/70"
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Horizontal scrollable category tabs */}
            <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border-subtle)] px-3 py-2">
              {CATEGORIES.map((c) => {
                const active = category === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setCategory(c.key)}
                    className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#df2531] text-white'
                        : 'text-slate-600 hover:bg-black/[0.04] dark:text-white/65 dark:hover:bg-white/[0.07]'
                    }`}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>

            {/* Notifications List */}
            <div className="max-h-[360px] divide-y divide-[var(--border-subtle)] overflow-y-auto">
              {loading && items.length === 0 ? (
                <div className="space-y-2 p-4">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="glass-card h-14 animate-pulse rounded-xl" />
                  ))}
                </div>
              ) : filtered.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs text-slate-500 dark:text-white/55">
                  لا توجد إشعارات ضمن هذا التصنيف حالياً.
                </div>
              ) : (
                filtered.map((n) => {
                  const isCritical = n.severity === 'critical';
                  const isUnread = !n.readAt && !n.cancelledAt;
                  return (
                    <div
                      key={n.id}
                      className={`px-4 py-3 text-right transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.04] ${
                        isCritical && isUnread
                          ? 'bg-[#df2531]/[0.08]'
                          : isUnread
                            ? 'bg-black/[0.02] dark:bg-white/[0.03]'
                            : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          {isCritical ? (
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#df2531]" />
                          ) : n.severity === 'warning' ? (
                            <Bell className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                          ) : (
                            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#3cc4b4]" />
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-xs font-bold text-slate-900 dark:text-white">
                              {n.title}
                            </p>
                            <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-600 dark:text-white/62">
                              {n.message}
                            </p>
                            <p dir="ltr" className="mt-1 text-right font-mono text-[10px] tabular-nums text-slate-500 dark:text-white/45">
                              {formatZonedDateTimeWithCity(n.scheduledFor ?? n.createdAt, tz, clockFormat)}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {isUnread && (
                            <button
                              type="button"
                              onClick={() => markRead(n.id)}
                              title="تحديد كمقروء"
                              className="rounded-md px-2 py-0.5 text-[10px] font-semibold text-[#0d9488] hover:bg-[#3cc4b4]/15 dark:text-[#7ee8d0]"
                            >
                              تم
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPendingDelete(n)}
                            title="حذف الإشعار"
                            aria-label="حذف الإشعار"
                            className="rounded-md p-1 text-slate-400 hover:bg-[#df2531]/12 hover:text-[#df2531]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      {n.bookingId && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            onOpenBooking(n.bookingId!);
                          }}
                          className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-[#df2531] hover:underline"
                        >
                          <span>فتح الحجز</span>
                          {n.bookingNumber && <span dir="ltr" className="font-mono">#{n.bookingNumber}</span>}
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="border-t border-[var(--border-subtle)] px-4 py-2.5">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenAllNotifications();
                }}
                className="glass-btn w-full rounded-xl py-2 text-xs font-semibold text-slate-900 dark:text-white"
              >
                فتح مركز الإشعارات الكامل
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <GlassConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDeleteNotification}
        tone="danger"
        title="حذف الإشعار؟"
        description="سيتم حذف هذا الإشعار نهائياً من النظام ولا يمكن التراجع عن هذا الإجراء."
        itemLabel={pendingDelete?.title}
        itemDetail={
          pendingDelete?.bookingNumber ? `الحجز #${pendingDelete.bookingNumber}` : undefined
        }
        confirmLabel="حذف الإشعار"
        cancelLabel="إلغاء"
        loadingLabel="جاري الحذف..."
        successLabel="تم الحذف"
      />
    </div>
  );
}
