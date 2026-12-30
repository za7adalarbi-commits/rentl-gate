import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  X,
} from 'lucide-react';

export interface GlassDateTimePickerProps {
  value: string; // YYYY-MM-DD (mode="date") or YYYY-MM-DDTHH:mm (mode="datetime") or ''
  onChange: (value: string) => void;
  mode?: 'date' | 'datetime';
  placeholder?: string;
  ariaLabel?: string;
  clockFormat?: '12h' | '24h';
  weekStartDay?: 0 | 1 | 6;
  minDate?: string; // YYYY-MM-DD
  maxDate?: string; // YYYY-MM-DD
  clearable?: boolean;
  compact?: boolean;
  triggerClassName?: string;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WEEKDAYS_BY_INDEX = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toDateKey(year: number, month0: number, day: number): string {
  return `${year}-${pad2(month0 + 1)}-${pad2(day)}`;
}

function getTodayDateKey(): string {
  const d = new Date();
  return toDateKey(d.getFullYear(), d.getMonth(), d.getDate());
}

function parseValue(value: string): {
  dateKey: string;
  hour24: number;
  minute: number;
} {
  if (!value) {
    return { dateKey: '', hour24: 9, minute: 0 };
  }
  const [datePart, timePart] = value.split('T');
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(datePart ?? '') ? datePart : '';
  let hour24 = 9;
  let minute = 0;
  if (timePart) {
    const [hStr, mStr] = timePart.split(':');
    const h = Number(hStr);
    const m = Number(mStr);
    if (Number.isFinite(h) && h >= 0 && h <= 23) hour24 = h;
    if (Number.isFinite(m) && m >= 0 && m <= 59) minute = m;
  }
  return { dateKey: validDate, hour24, minute };
}

function formatDisplayLabel(
  value: string,
  mode: 'date' | 'datetime',
  clockFormat: '12h' | '24h',
  placeholder: string,
): string {
  if (!value) return placeholder;
  const { dateKey, hour24, minute } = parseValue(value);
  if (!dateKey) return placeholder;
  const [y, m, d] = dateKey.split('-').map(Number);
  const shortMonth = MONTH_NAMES[(m ?? 1) - 1]?.slice(0, 3) ?? '';
  const dateLabel = `${pad2(d ?? 1)} ${shortMonth} ${y}`;
  if (mode === 'date') return dateLabel;
  if (clockFormat === '12h') {
    const period = hour24 >= 12 ? 'PM' : 'AM';
    const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
    return `${dateLabel} · ${pad2(h12)}:${pad2(minute)} ${period}`;
  }
  return `${dateLabel} · ${pad2(hour24)}:${pad2(minute)}`;
}

function buildMonthGrid(year: number, month0: number, weekStartDay: 0 | 1 | 6) {
  const firstDay = new Date(Date.UTC(year, month0, 1));
  const firstWeekday = firstDay.getUTCDay();
  const diff = (firstWeekday - weekStartDay + 7) % 7;
  const startUtc = Date.UTC(year, month0, 1 - diff);

  const cells: Array<{
    dateKey: string;
    day: number;
    inMonth: boolean;
  }> = [];

  for (let i = 0; i < 42; i++) {
    const d = new Date(startUtc + i * 86400_000);
    cells.push({
      dateKey: toDateKey(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
      day: d.getUTCDate(),
      inMonth: d.getUTCMonth() === month0 && d.getUTCFullYear() === year,
    });
  }
  return cells;
}

export function GlassDateTimePicker({
  value,
  onChange,
  mode = 'date',
  placeholder = mode === 'datetime' ? 'اختر التاريخ والوقت' : 'اختر التاريخ',
  ariaLabel,
  clockFormat = '12h',
  weekStartDay = 0,
  minDate,
  maxDate,
  clearable = true,
  compact = false,
  triggerClassName = '',
}: GlassDateTimePickerProps) {
  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    openUpward: boolean;
  }>({ top: 0, left: 0, openUpward: false });

  const todayKey = useMemo(() => getTodayDateKey(), []);
  const parsed = useMemo(() => parseValue(value), [value]);

  const [draftDate, setDraftDate] = useState(parsed.dateKey);
  const [draftHour, setDraftHour] = useState(parsed.hour24);
  const [draftMinute, setDraftMinute] = useState(parsed.minute);
  const [viewYear, setViewYear] = useState(() => {
    const base = parsed.dateKey || todayKey;
    return Number(base.slice(0, 4)) || new Date().getFullYear();
  });
  const [viewMonth, setViewMonth] = useState(() => {
    const base = parsed.dateKey || todayKey;
    return (Number(base.slice(5, 7)) || new Date().getMonth() + 1) - 1;
  });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!open) return;
    const p = parseValue(value);
    setDraftDate(p.dateKey);
    setDraftHour(p.hour24);
    setDraftMinute(p.minute);
    const base = p.dateKey || todayKey;
    setViewYear(Number(base.slice(0, 4)) || new Date().getFullYear());
    setViewMonth((Number(base.slice(5, 7)) || new Date().getMonth() + 1) - 1);
  }, [open, value, todayKey]);

  const computePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const panelWidth = mode === 'datetime' ? 360 : 308;
    const estimatedHeight = mode === 'datetime' ? 430 : 360;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

    let left = rect.left;
    if (left + panelWidth > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - panelWidth - 12);
    }
    if (left < 12) left = 12;

    setCoords({
      top: openUpward
        ? Math.max(12, rect.top - 8)
        : Math.min(window.innerHeight - 12, rect.bottom + 8),
      left,
      openUpward,
    });
  }, [mode]);

  useLayoutEffect(() => {
    if (!open || isMobile) return;
    computePosition();
  }, [open, isMobile, computePosition]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => {
      if (!isMobile) computePosition();
    };
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, isMobile, computePosition]);

  const weekdays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => WEEKDAYS_BY_INDEX[(weekStartDay + i) % 7]);
  }, [weekStartDay]);

  const cells = useMemo(
    () => buildMonthGrid(viewYear, viewMonth, weekStartDay),
    [viewYear, viewMonth, weekStartDay],
  );

  const shiftMonth = (delta: number) => {
    let m = viewMonth + delta;
    let y = viewYear;
    if (m < 0) {
      m = 11;
      y -= 1;
    } else if (m > 11) {
      m = 0;
      y += 1;
    }
    setViewMonth(m);
    setViewYear(y);
  };

  const commitDateOnly = (dateKey: string) => {
    if (!dateKey) {
      onChange('');
      setOpen(false);
      return;
    }
    onChange(dateKey);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleApply = () => {
    if (!draftDate) {
      onChange('');
      setOpen(false);
      return;
    }
    if (mode === 'date') {
      onChange(draftDate);
    } else {
      onChange(`${draftDate}T${pad2(draftHour)}:${pad2(draftMinute)}`);
    }
    setOpen(false);
    triggerRef.current?.focus();
  };

  const isDisabled = (key: string) => {
    if (minDate && key < minDate) return true;
    if (maxDate && key > maxDate) return true;
    return false;
  };

  const displayPeriod = draftHour >= 12 ? 'PM' : 'AM';
  const displayHour12 = draftHour % 12 === 0 ? 12 : draftHour % 12;

  const setHour12 = (h12: number, period: 'AM' | 'PM') => {
    if (period === 'AM') {
      setDraftHour(h12 === 12 ? 0 : h12);
    } else {
      setDraftHour(h12 === 12 ? 12 : h12 + 12);
    }
  };

  const hoursList =
    clockFormat === '12h'
      ? Array.from({ length: 12 }, (_, i) => i + 1)
      : Array.from({ length: 24 }, (_, i) => i);

  const minutesList = Array.from({ length: 12 }, (_, i) => i * 5);

  const pickerBody = (
    <div className="space-y-3" dir="ltr">
      {/* Header: Month / Year + Navigation */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          aria-label="Previous month"
          className="glass-btn flex h-8 w-8 items-center justify-center rounded-xl text-slate-700 hover:text-slate-950 dark:text-zinc-200 dark:hover:text-white"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <div className="text-center">
          <div className="font-display text-sm font-bold text-slate-950 dark:text-white">
            {MONTH_NAMES[viewMonth]} {viewYear}
          </div>
        </div>

        <button
          type="button"
          onClick={() => shiftMonth(1)}
          aria-label="Next month"
          className="glass-btn flex h-8 w-8 items-center justify-center rounded-xl text-slate-700 hover:text-slate-950 dark:text-zinc-200 dark:hover:text-white"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* Weekday Labels */}
      <div className="grid grid-cols-7 gap-1 text-center">
        {weekdays.map((w) => (
          <div
            key={w}
            className="py-1 text-[11px] font-semibold text-slate-500 dark:text-zinc-400"
          >
            {w}
          </div>
        ))}
      </div>

      {/* Calendar Grid */}
      <motion.div
        key={`${viewYear}-${viewMonth}`}
        initial={{ opacity: 0.4, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.14 }}
        className="grid grid-cols-7 gap-1"
      >
        {cells.map((cell) => {
          const isSelected = cell.dateKey === draftDate;
          const isToday = cell.dateKey === todayKey;
          const disabled = isDisabled(cell.dateKey);
          return (
            <button
              key={cell.dateKey}
              type="button"
              disabled={disabled}
              onClick={() => {
                if (disabled) return;
                setDraftDate(cell.dateKey);
                if (!cell.inMonth) {
                  setViewYear(Number(cell.dateKey.slice(0, 4)));
                  setViewMonth(Number(cell.dateKey.slice(5, 7)) - 1);
                }
                if (mode === 'date') {
                  commitDateOnly(cell.dateKey);
                }
              }}
              className={`relative flex h-9 items-center justify-center rounded-xl font-mono text-xs font-semibold tabular-nums transition-all disabled:cursor-not-allowed disabled:opacity-30 ${
                isSelected
                  ? 'bg-[#df2531] text-white shadow-[0_6px_16px_-6px_rgba(223,37,49,0.75)]'
                  : cell.inMonth
                    ? 'text-slate-800 hover:bg-black/[0.06] dark:text-zinc-100 dark:hover:bg-white/[0.1]'
                    : 'text-slate-400 hover:bg-black/[0.04] dark:text-zinc-600 dark:hover:bg-white/[0.05]'
              }`}
            >
              <span>{cell.day}</span>
              {isToday && !isSelected && (
                <span className="absolute bottom-1 h-1 w-1 rounded-full bg-[#3cc4b4]" />
              )}
            </button>
          );
        })}
      </motion.div>

      {/* Integrated Time Selector for datetime mode */}
      {mode === 'datetime' && (
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200">
              <Clock className="h-3.5 w-3.5 text-[#df2531]" />
              <span>Time</span>
            </span>
            <span className="rounded-lg border border-[#3cc4b4]/30 bg-[#3cc4b4]/12 px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-teal-700 dark:text-[#7ee8d0]">
              {clockFormat === '12h'
                ? `${pad2(displayHour12)}:${pad2(draftMinute)} ${displayPeriod}`
                : `${pad2(draftHour)}:${pad2(draftMinute)}`}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {/* Hour Scroll Row */}
            <div className="flex flex-1 gap-1 overflow-x-auto pb-1">
              {hoursList.map((h) => {
                const selected = clockFormat === '12h' ? displayHour12 === h : draftHour === h;
                return (
                  <button
                    key={h}
                    type="button"
                    onClick={() =>
                      clockFormat === '12h' ? setHour12(h, displayPeriod) : setDraftHour(h)
                    }
                    className={`h-8 min-w-[34px] shrink-0 rounded-lg font-mono text-xs font-semibold tabular-nums transition-colors ${
                      selected
                        ? 'bg-[#df2531] text-white'
                        : 'bg-black/[0.04] text-slate-700 hover:bg-black/[0.08] dark:bg-white/[0.06] dark:text-zinc-200 dark:hover:bg-white/[0.12]'
                    }`}
                  >
                    {pad2(h)}
                  </button>
                );
              })}
            </div>

            {clockFormat === '12h' && (
              <div className="glass-segment flex shrink-0 rounded-xl p-0.5">
                {(['AM', 'PM'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setHour12(displayHour12, p)}
                    className={`rounded-lg px-2 py-1 font-mono text-[11px] font-bold transition-colors ${
                      displayPeriod === p
                        ? 'bg-[#df2531] text-white'
                        : 'text-slate-600 dark:text-zinc-400'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Minute Scroll Row */}
          <div className="flex gap-1 overflow-x-auto pb-1">
            {minutesList.map((m) => {
              const selected = draftMinute === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDraftMinute(m)}
                  className={`h-7 min-w-[34px] shrink-0 rounded-lg font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                    selected
                      ? 'bg-[#3cc4b4]/25 text-teal-800 ring-1 ring-[#3cc4b4]/50 dark:text-[#7ee8d0]'
                      : 'bg-black/[0.04] text-slate-600 hover:bg-black/[0.08] dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:bg-white/[0.12]'
                  }`}
                >
                  :{pad2(m)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setDraftDate(todayKey);
              setViewYear(Number(todayKey.slice(0, 4)));
              setViewMonth(Number(todayKey.slice(5, 7)) - 1);
              if (mode === 'date') commitDateOnly(todayKey);
            }}
            className="glass-btn rounded-xl px-2.5 py-1.5 text-xs font-semibold text-teal-700 dark:text-[#7ee8d0]"
          >
            اليوم
          </button>
          {clearable && (draftDate || value) && (
            <button
              type="button"
              onClick={() => {
                setDraftDate('');
                onChange('');
                setOpen(false);
              }}
              className="rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:bg-[#df2531]/10 hover:text-[#df2531] dark:text-zinc-400"
            >
              مسح
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
          >
            إلغاء
          </button>
          {mode === 'datetime' && (
            <button
              type="button"
              onClick={handleApply}
              className="rounded-xl bg-[#df2531] px-3.5 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-[#c51d28]"
            >
              تطبيق
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const labelText = formatDisplayLabel(value, mode, clockFormat, placeholder);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel ?? placeholder}
        onClick={() => setOpen((v) => !v)}
        className={`glass-input inline-flex min-w-0 items-center justify-between gap-2 rounded-xl text-right font-medium transition-all ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-[13px]'
        } ${open ? 'border-[#df2531]/60 ring-2 ring-[#df2531]/18' : ''} ${
          value ? 'text-slate-900 dark:text-white' : 'text-slate-400 dark:text-zinc-400'
        } ${triggerClassName}`}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <CalendarIcon className="h-3.5 w-3.5 shrink-0 text-[#df2531]" />
          <span
            dir={value ? 'ltr' : 'rtl'}
            className={`truncate ${value ? 'font-mono text-xs tabular-nums' : 'text-xs'}`}
          >
            {labelText}
          </span>
        </span>
        {clearable && value && (
          <span
            role="button"
            tabIndex={0}
            aria-label="مسح التاريخ"
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.stopPropagation();
                e.preventDefault();
                onChange('');
              }
            }}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-slate-500 hover:bg-[#df2531]/20 hover:text-[#df2531] dark:bg-white/[0.1] dark:text-zinc-300"
          >
            <X className="h-2.5 w-2.5" />
          </span>
        )}
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open &&
              (isMobile ? (
                <div className="fixed inset-0 z-[110] flex items-end justify-center">
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={() => setOpen(false)}
                    className="fixed inset-0 bg-black/58 backdrop-blur-[4px]"
                  />
                  <motion.div
                    ref={panelRef}
                    role="dialog"
                    aria-label={ariaLabel ?? placeholder}
                    initial={{ y: '100%', opacity: 0.6 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: '100%', opacity: 0.6 }}
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                    className="glass-modal-surface glass-modal-surface-neutral relative z-10 w-full max-w-md rounded-t-3xl p-4 pb-6"
                  >
                    <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20" />
                    {pickerBody}
                  </motion.div>
                </div>
              ) : (
                <motion.div
                  ref={panelRef}
                  role="dialog"
                  aria-label={ariaLabel ?? placeholder}
                  initial={{ opacity: 0, y: coords.openUpward ? 6 : -6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: coords.openUpward ? 4 : -4, scale: 0.97 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  style={{
                    position: 'fixed',
                    top: coords.openUpward ? undefined : coords.top,
                    bottom: coords.openUpward ? window.innerHeight - coords.top : undefined,
                    left: coords.left,
                    width: mode === 'datetime' ? 360 : 308,
                    zIndex: 110,
                  }}
                  className="glass-popover rounded-3xl p-4"
                >
                  {pickerBody}
                </motion.div>
              ))}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}
