import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Globe,
  Search,
} from 'lucide-react';
import type { Booking, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import {
  BOOKING_STATUS_LABELS,
  getEffectiveReturnDateIso,
  isCancelledOrRejectedBooking,
} from '../lib/bookingRules';
import {
  buildCalendarMonthDays,
  buildCalendarWeekDays,
  toZonedDateKey,
} from '../lib/plainArabic';
import { formatDualZonedTimes, formatZonedDateTime } from '../lib/time';
import { GlassDateTimePicker } from './GlassDateTimePicker';
import { GlassDropdown } from './GlassDropdown';

type CalendarMode = 'month' | 'week' | 'day' | 'agenda';

interface CalendarEvent {
  id: string;
  bookingId: string;
  bookingNumber: string;
  customerName: string;
  branch?: string;
  type: 'pickup' | 'dropoff';
  atIso: string;
  dateKey: string;
  timeLabel: string;
  status: Booking['bookingStatus'];
  isExtended?: boolean;
}

interface CalendarViewProps {
  settings: SystemSettings;
  onOpenBooking: (bookingId: string) => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  refreshTick: number;
}

const WEEKDAY_NAMES_AR: Record<number, string> = {
  0: 'Sun',
  1: 'Mon',
  2: 'Tue',
  3: 'Wed',
  4: 'Thu',
  5: 'Fri',
  6: 'Sat',
};

export function CalendarView({
  settings,
  onOpenBooking,
  onToast,
  refreshTick,
}: CalendarViewProps) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<CalendarMode>('month');
  const [tz, setTz] = useState<string>(settings.schedule.primaryTimezone);
  const [statusFilter, setStatusFilter] = useState<'all' | Booking['bookingStatus']>('all');
  const [eventTypeFilter, setEventTypeFilter] = useState<'all' | 'pickup' | 'dropoff'>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState<string>('');
  const [anchorKey, setAnchorKey] = useState<string>(() =>
    toZonedDateKey(new Date(), settings.schedule.primaryTimezone),
  );

  const clockFormat = settings.schedule.clockFormat ?? '24h';
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';

  useEffect(() => {
    setTz(settings.schedule.primaryTimezone);
  }, [settings.schedule.primaryTimezone]);

  const loadBookings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ items: Booking[] }>('/api/bookings?section=all&page=1&pageSize=all');
      setBookings(data.items);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تحميل مواعيد التقويم', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    loadBookings();
  }, [loadBookings, refreshTick]);

  const todayKey = useMemo(() => toZonedDateKey(new Date(), tz), [tz]);

  const availableBranches = useMemo(() => {
    const set = new Set<string>();
    for (const b of bookings) {
      if (b.vehicle?.branch) set.add(b.vehicle.branch);
    }
    return Array.from(set).sort();
  }, [bookings]);

  const events = useMemo<CalendarEvent[]>(() => {
    const timeFmt = new Intl.DateTimeFormat(clockFormat === '12h' ? 'en-US' : 'en-GB', {
      timeZone: tz,
      numberingSystem: 'latn',
      hour: '2-digit',
      minute: '2-digit',
      hour12: clockFormat === '12h',
    });
    const q = searchText.trim().toLowerCase();
    const list: CalendarEvent[] = [];
    for (const b of bookings) {
      if (statusFilter === 'all') {
        if (isCancelledOrRejectedBooking(b)) continue;
      } else if (b.bookingStatus !== statusFilter) {
        continue;
      }
      if (branchFilter !== 'all' && b.vehicle?.branch !== branchFilter) continue;
      if (
        q &&
        !`${b.bookingNumber} ${b.customerName} ${b.customerPhone}`.toLowerCase().includes(q)
      ) {
        continue;
      }

      const isExtended = b.extensionStatus !== 'none' || (b.extensions?.length ?? 0) > 0;
      if (eventTypeFilter === 'all' || eventTypeFilter === 'pickup') {
        const pDate = new Date(b.pickupAt);
        list.push({
          id: `${b.id}-pickup`,
          bookingId: b.id,
          bookingNumber: b.bookingNumber,
          customerName: b.customerName,
          branch: b.vehicle?.branch,
          type: 'pickup',
          atIso: b.pickupAt,
          dateKey: toZonedDateKey(pDate, tz),
          timeLabel: timeFmt.format(pDate),
          status: b.bookingStatus,
          isExtended,
        });
      }
      if (eventTypeFilter === 'all' || eventTypeFilter === 'dropoff') {
        const effectiveDropoffIso = getEffectiveReturnDateIso(b);
        const dDate = new Date(effectiveDropoffIso);
        list.push({
          id: `${b.id}-dropoff`,
          bookingId: b.id,
          bookingNumber: b.bookingNumber,
          customerName: b.customerName,
          branch: b.vehicle?.branch,
          type: 'dropoff',
          atIso: effectiveDropoffIso,
          dateKey: toZonedDateKey(dDate, tz),
          timeLabel: timeFmt.format(dDate),
          status: b.bookingStatus,
          isExtended,
        });
      }
    }
    return list.sort((a, b) => new Date(a.atIso).getTime() - new Date(b.atIso).getTime());
  }, [bookings, tz, clockFormat, statusFilter, eventTypeFilter, branchFilter, searchText]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const arr = map.get(ev.dateKey) ?? [];
      arr.push(ev);
      map.set(ev.dateKey, arr);
    }
    return map;
  }, [events]);

  const [anchorYear, anchorMonth, anchorDay] = useMemo(() => {
    const parts = anchorKey.split('-').map(Number);
    return [parts[0] || 2026, (parts[1] || 1) - 1, parts[2] || 1];
  }, [anchorKey]);

  const weekStartDay = settings.schedule.weekStartDay;

  const weekdayHeaders = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => WEEKDAY_NAMES_AR[(weekStartDay + i) % 7]);
  }, [weekStartDay]);

  const monthDays = useMemo(
    () => buildCalendarMonthDays(anchorYear, anchorMonth, weekStartDay),
    [anchorYear, anchorMonth, weekStartDay],
  );

  const weekDays = useMemo(
    () => buildCalendarWeekDays(anchorKey, weekStartDay),
    [anchorKey, weekStartDay],
  );

  const monthTitle = useMemo(() => {
    const dt = new Date(Date.UTC(anchorYear, anchorMonth, 15, 12, 0, 0));
    return new Intl.DateTimeFormat('en-US', {
      calendar: 'gregory',
      numberingSystem: 'latn',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(dt);
  }, [anchorYear, anchorMonth]);

  const shiftDate = (dir: -1 | 1) => {
    const dt = new Date(Date.UTC(anchorYear, anchorMonth, anchorDay, 12, 0, 0));
    if (mode === 'month') {
      dt.setUTCMonth(dt.getUTCMonth() + dir);
    } else if (mode === 'week') {
      dt.setUTCDate(dt.getUTCDate() + dir * 7);
    } else {
      dt.setUTCDate(dt.getUTCDate() + dir);
    }
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    setAnchorKey(`${y}-${m}-${d}`);
  };

  const dayEvents = eventsByDate.get(anchorKey) ?? [];
  const dayOverlapCount = useMemo(() => {
    let overlaps = 0;
    for (let i = 1; i < dayEvents.length; i++) {
      const diffMs = Math.abs(
        new Date(dayEvents[i].atIso).getTime() - new Date(dayEvents[i - 1].atIso).getTime(),
      );
      if (diffMs <= 30 * 60_000) overlaps++;
    }
    return overlaps;
  }, [dayEvents]);

  const agendaGroups = useMemo(() => {
    const groups = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const arr = groups.get(ev.dateKey) ?? [];
      arr.push(ev);
      groups.set(ev.dateKey, arr);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [events]);

  return (
    <div className="space-y-5">
      {/* Glass Toolbar + Filters */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => shiftDate(-1)}
            aria-label="الفترة السابقة"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setAnchorKey(todayKey)}
            className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200"
          >
            اليوم
          </button>
          <button
            type="button"
            onClick={() => shiftDate(1)}
            aria-label="الفترة التالية"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <h2 className="mr-2 font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
            {mode === 'day' ? anchorKey : monthTitle}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Quick Date Jump (Custom Liquid Glass Calendar Picker) */}
          <GlassDateTimePicker
            mode="date"
            compact
            clearable={false}
            ariaLabel="الانتقال إلى تاريخ"
            value={anchorKey}
            onChange={(val) => val && setAnchorKey(val)}
            clockFormat={settings.schedule.clockFormat ?? '12h'}
            weekStartDay={settings.schedule.weekStartDay}
          />

          {/* Timezone Toggle (Riyadh / Cairo) */}
          <button
            type="button"
            onClick={() =>
              setTz((prev) =>
                prev === settings.schedule.primaryTimezone
                  ? settings.schedule.secondaryTimezone
                  : settings.schedule.primaryTimezone,
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 whitespace-nowrap"
          >
            <Globe className="h-3.5 w-3.5 text-[var(--brand-primary)]" />
            <span>{tz === 'Africa/Cairo' ? 'توقيت القاهرة' : 'توقيت الرياض'}</span>
          </button>

          {/* View Mode Segmented Control */}
          <div className="glass-segment inline-flex rounded-xl p-0.5">
            {(
              [
                { key: 'day', label: 'اليوم' },
                { key: 'week', label: 'الأسبوع' },
                { key: 'month', label: 'الشهر' },
                { key: 'agenda', label: 'الأجندة' },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setMode(item.key)}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  mode === item.key
                    ? 'bg-[var(--brand-primary)] text-white'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        </div>

        {/* Search + Status / Event Type / Branch Filters */}
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-200/70 pt-3 dark:border-white/10">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              aria-label="بحث داخل التقويم"
              placeholder="بحث برقم الحجز أو العميل..."
              className="w-full rounded-xl border border-zinc-200 bg-zinc-50/80 py-1.5 pr-9 pl-3 text-xs text-zinc-900 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-100"
            />
          </div>

          <GlassDropdown<'all' | 'pickup' | 'dropoff'>
            size="sm"
            ariaLabel="فلترة نوع الموعد"
            value={eventTypeFilter}
            onChange={(val) => setEventTypeFilter(val)}
            options={[
              { value: 'all', label: 'الكل (استلام + تسليم)' },
              { value: 'pickup', label: 'الاستلام فقط' },
              { value: 'dropoff', label: 'التسليم فقط' },
            ]}
          />

          <GlassDropdown<'all' | Booking['bookingStatus']>
            size="sm"
            ariaLabel="فلترة حالة الحجز"
            value={statusFilter}
            onChange={(val) => setStatusFilter(val)}
            options={[
              { value: 'all', label: 'الحالات النشطة' },
              ...(Object.keys(BOOKING_STATUS_LABELS) as Array<Booking['bookingStatus']>).map((s) => ({
                value: s,
                label: BOOKING_STATUS_LABELS[s],
              })),
            ]}
          />

          {availableBranches.length > 0 && (
            <GlassDropdown<string>
              size="sm"
              searchable={availableBranches.length > 6}
              ariaLabel="فلترة الفرع"
              value={branchFilter}
              onChange={(val) => setBranchFilter(val)}
              options={[
                { value: 'all', label: 'جميع الفروع' },
                ...availableBranches.map((br) => ({
                  value: br,
                  label: br,
                })),
              ]}
            />
          )}
        </div>
      </div>

      {/* Color & Icon Legend */}
      <div className="flex flex-wrap items-center gap-5 px-1 text-xs text-zinc-500">
        <span className="inline-flex items-center gap-1.5 font-medium text-[#df2531]">
          <ArrowDownLeft className="h-3.5 w-3.5" />
          <span>موعد استلام</span>
        </span>
        <span className="inline-flex items-center gap-1.5 font-medium text-sky-600 dark:text-sky-400">
          <ArrowUpRight className="h-3.5 w-3.5" />
          <span>موعد تسليم</span>
        </span>
        <span aria-hidden="true">·</span>
        <span>إجمالي المواعيد المعروضة: {events.length}</span>
      </div>

      {loading ? (
        <div className="h-96 animate-pulse rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111114]" />
      ) : (
        <>
          {/* MONTH VIEW */}
          {mode === 'month' && (
            <div className="glass-panel overflow-hidden rounded-2xl">
              <div className="grid grid-cols-7 border-b border-[var(--border-subtle)] bg-black/[0.025] text-center text-xs font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-[#9298A5]">
                {weekdayHeaders.map((w) => (
                  <div key={w} className="py-2.5">
                    {w}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 divide-x divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {monthDays.map((cell) => {
                  const list = eventsByDate.get(cell.dateKey) ?? [];
                  const isToday = cell.dateKey === todayKey;
                  return (
                    <div
                      key={cell.dateKey}
                      className={`min-h-[104px] p-2 ${
                        cell.inMonth
                          ? 'bg-white/45 dark:bg-white/[0.025]'
                          : 'bg-black/[0.02] text-slate-400 dark:bg-black/25 dark:text-zinc-600'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setAnchorKey(cell.dateKey);
                          setMode('day');
                        }}
                        className={`mb-1.5 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 font-mono text-xs font-bold tabular-nums ${
                          isToday
                            ? 'bg-[var(--brand-primary)] text-white'
                            : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {cell.day}
                      </button>
                      {list.length >= 2 && (
                        <span
                          title={`إجمالي أحداث اليوم: ${list.length}`}
                          className={`float-left mt-0.5 rounded px-1 font-mono text-[10px] font-bold tabular-nums ${
                            list.length >= 4
                              ? 'bg-[#df2531]/15 text-[#df2531]'
                              : 'bg-zinc-200/70 text-zinc-700 dark:bg-white/10 dark:text-zinc-200'
                          }`}
                        >
                          {list.length}
                        </span>
                      )}

                      <div className="clear-both space-y-1">
                        {list.slice(0, 3).map((ev) => (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={() => onOpenBooking(ev.bookingId)}
                            className={`flex w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-right text-[11px] font-medium transition-colors ${
                              ev.isExtended && ev.type === 'dropoff'
                                ? 'bg-violet-500/15 text-violet-700 hover:bg-violet-500/25 dark:text-violet-300'
                                : ev.type === 'pickup'
                                  ? 'bg-[#df2531]/10 text-[#df2531] hover:bg-[#df2531]/20'
                                  : 'bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:text-sky-400'
                            }`}
                          >
                            {ev.type === 'pickup' ? (
                              <ArrowDownLeft className="h-3 w-3 shrink-0" />
                            ) : (
                              <ArrowUpRight className="h-3 w-3 shrink-0" />
                            )}
                            <span className="font-mono text-[10px] tabular-nums">{ev.timeLabel}</span>
                            <span className="truncate">{ev.customerName}</span>
                          </button>
                        ))}
                        {list.length > 3 && (
                          <button
                            type="button"
                            onClick={() => {
                              setAnchorKey(cell.dateKey);
                              setMode('day');
                            }}
                            className="w-full text-right text-[10px] font-semibold text-zinc-500 hover:text-[var(--brand-primary)]"
                          >
                            <span dir="ltr">+{list.length - 3}</span> أخرى
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* WEEK VIEW */}
          {mode === 'week' && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-7">
              {weekDays.map((wd) => {
                const list = eventsByDate.get(wd.dateKey) ?? [];
                const isToday = wd.dateKey === todayKey;
                return (
                  <div
                    key={wd.dateKey}
                    className={`rounded-xl border bg-white p-3 dark:bg-[#111114] ${
                      isToday ? 'border-[var(--brand-primary)]' : 'border-zinc-200 dark:border-zinc-800'
                    }`}
                  >
                    <div className="mb-3 flex items-center justify-between border-b border-zinc-100 pb-2 dark:border-zinc-800">
                      <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">
                        {wd.weekdayLabel}
                      </span>
                      <span
                        className={`font-mono text-xs font-bold tabular-nums ${
                          isToday ? 'text-[var(--brand-primary)]' : 'text-zinc-900 dark:text-zinc-100'
                        }`}
                      >
                        {wd.day}
                      </span>
                    </div>
                    {list.length === 0 ? (
                      <p className="py-4 text-center text-[11px] text-zinc-400">لا توجد مواعيد</p>
                    ) : (
                      <div className="space-y-2">
                        {list.map((ev) => (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={() => onOpenBooking(ev.bookingId)}
                            className={`block w-full rounded-lg border p-2 text-right text-xs transition-colors ${
                              ev.type === 'pickup'
                                ? 'border-[#df2531]/25 bg-[#df2531]/[0.05] hover:bg-[#df2531]/10'
                                : 'border-sky-500/25 bg-sky-500/[0.05] hover:bg-sky-500/10'
                            }`}
                          >
                            <div
                              className={`flex items-center gap-1 font-semibold ${
                                ev.type === 'pickup' ? 'text-[#df2531]' : 'text-sky-600 dark:text-sky-400'
                              }`}
                            >
                              {ev.type === 'pickup' ? (
                                <ArrowDownLeft className="h-3 w-3" />
                              ) : (
                                <ArrowUpRight className="h-3 w-3" />
                              )}
                              <span>{ev.type === 'pickup' ? 'استلام' : 'تسليم'}</span>
                              <span className="mr-auto font-mono text-[11px] tabular-nums">{ev.timeLabel}</span>
                            </div>
                            <div className="mt-1 truncate font-medium text-zinc-900 dark:text-zinc-100">
                              {ev.customerName}
                            </div>
                            <div className="font-mono text-[10px] text-zinc-500">#{ev.bookingNumber}</div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* DAY VIEW */}
          {mode === 'day' && (
            <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50">
                  مواعيد يوم <span className="font-mono">{anchorKey}</span> ({dayEvents.length})
                </h3>
                {dayOverlapCount > 0 && (
                  <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                    تنبيه تداخل: {dayOverlapCount} موعد ضمن نافذة 30 دقيقة
                  </span>
                )}
              </div>
              {dayEvents.length === 0 ? (
                <p className="py-12 text-center text-sm text-zinc-500">لا توجد مواعيد استلام أو تسليم في هذا اليوم.</p>
              ) : (
                <div className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800">
                  {dayEvents.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => onOpenBooking(ev.bookingId)}
                      className="flex w-full flex-wrap items-center justify-between gap-4 py-3.5 text-right transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/40"
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className={`inline-flex h-9 w-9 items-center justify-center rounded-lg ${
                            ev.type === 'pickup'
                              ? 'bg-[#df2531]/10 text-[#df2531]'
                              : 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
                          }`}
                        >
                          {ev.type === 'pickup' ? (
                            <ArrowDownLeft className="h-4 w-4" />
                          ) : (
                            <ArrowUpRight className="h-4 w-4" />
                          )}
                        </span>
                        <div>
                          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            {ev.type === 'pickup' ? 'استلام' : 'تسليم'} · {ev.customerName}
                          </div>
                          <div className="font-mono text-xs text-zinc-500">#{ev.bookingNumber}</div>
                        </div>
                      </div>
                      <div className="space-y-0.5 text-left">
                        <div className="font-mono text-xs font-bold text-zinc-900 tabular-nums dark:text-white" dir="ltr">
                          {formatZonedDateTime(ev.atIso, tz, false, clockFormat)}
                        </div>
                        {tzDisplay === 'both' && (
                          <div className="font-mono text-[10px] text-zinc-500 tabular-nums" dir="ltr">
                            {formatDualZonedTimes(ev.atIso, 'both', clockFormat)
                              .filter((t) => t.timeZone !== tz)
                              .map((t) => `${t.label}: ${t.formatted}`)
                              .join(' · ')}
                          </div>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* AGENDA VIEW */}
          {mode === 'agenda' && (
            <div className="space-y-4">
              {agendaGroups.length === 0 ? (
                <div className="rounded-xl border border-zinc-200 bg-white p-12 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#111114]">
                  لا توجد مواعيد نشطة للعرض.
                </div>
              ) : (
                agendaGroups.map(([dateKey, list]) => (
                  <section
                    key={dateKey}
                    className="glass-panel overflow-hidden rounded-2xl"
                  >
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-black/[0.025] px-4 py-2.5 text-xs font-bold text-slate-700 dark:bg-white/[0.03] dark:text-[#F5F5F5]">
                      <span className="font-mono">{dateKey}</span>
                      <span>{dateKey === todayKey ? 'اليوم' : `${list.length} موعد`}</span>
                    </div>
                    <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                      {list.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => onOpenBooking(ev.bookingId)}
                          className="flex w-full items-center justify-between gap-4 px-4 py-3 text-right text-xs transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/40"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
                                ev.type === 'pickup' ? 'text-[#df2531]' : 'text-sky-600 dark:text-sky-400'
                              }`}
                            >
                              {ev.type === 'pickup' ? (
                                <ArrowDownLeft className="h-3.5 w-3.5" />
                              ) : (
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              )}
                              <span>{ev.type === 'pickup' ? 'استلام' : 'تسليم'}</span>
                            </span>
                            <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                              {ev.customerName}
                            </span>
                            <span className="font-mono text-zinc-400">#{ev.bookingNumber}</span>
                          </div>
                          <span className="font-mono font-bold text-zinc-900 tabular-nums shrink-0 dark:text-zinc-100">
                            {ev.timeLabel}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                ))
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
