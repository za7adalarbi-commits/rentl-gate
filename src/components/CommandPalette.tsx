import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  Clock,
  Command,
  Keyboard,
  Loader2,
  Moon,
  PlugZap,
  RefreshCw,
  Search,
  Sun,
  X,
} from 'lucide-react';
import type { Booking } from '../types';
import { apiRequest } from '../lib/api';
import { formatZonedDateTimeWithCity } from '../lib/time';

interface CommandPaletteProps {
  open: boolean;
  mode: 'palette' | 'shortcuts';
  onClose: () => void;
  onNavigate: (page: string) => void;
  onOpenBooking: (bookingId: string) => void;
  onOpenLiveMonitor: () => void;
  onTriggerSync: () => void;
  onToggleTheme: () => void;
  isDark: boolean;
}

const RECENT_KEY = 'topgun.cmd.recent.v1';

const SHORTCUTS = [
  { keys: 'Ctrl + K / ⌘ + K', desc: 'فتح لوحة البحث والأوامر السريعة' },
  { keys: '↑ / ↓ ثم Enter', desc: 'التنقل داخل نتائج البحث وفتح الحجز' },
  { keys: 'G ثم H', desc: 'الانتقال إلى مركز القيادة' },
  { keys: 'G ثم B', desc: 'الانتقال إلى الحجوزات' },
  { keys: 'G ثم C', desc: 'الانتقال إلى العملاء' },
  { keys: 'G ثم K', desc: 'الانتقال إلى تقويم الحجوزات' },
  { keys: 'G ثم R', desc: 'الانتقال إلى رادار الحجوزات' },
  { keys: 'G ثم S', desc: 'الانتقال إلى سجل المزامنة' },
  { keys: 'L', desc: 'فتح شاشة المراقبة المباشرة' },
  { keys: '?', desc: 'عرض اختصارات لوحة المفاتيح' },
  { keys: 'Esc', desc: 'إغلاق النوافذ واللوحات الجانبية' },
];

/** Normalizes Eastern Arabic digits (٠-٩) and Persian digits (۰-۹) into Western 0-9. */
function normalizeDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

function saveRecent(term: string) {
  const clean = term.trim();
  if (!clean) return;
  try {
    const next = [clean, ...loadRecent().filter((x) => x !== clean)].slice(0, 5);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function CommandPalette({
  open,
  mode,
  onClose,
  onNavigate,
  onOpenBooking,
  onOpenLiveMonitor,
  onTriggerSync,
  onToggleTheme,
  isDark,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);

  useEffect(() => {
    if (open && mode === 'palette') {
      setRecent(loadRecent());
      setActiveIndex(0);
    }
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== 'palette') return;
    const normalized = normalizeDigits(query.trim());
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      const qs = normalized ? `?search=${encodeURIComponent(normalized)}&pageSize=8` : '?pageSize=6';
      apiRequest<{ items: Booking[] }>(`/api/bookings${qs}`)
        .then((res) => {
          if (cancelled) return;
          setMatches(res.items);
          setActiveIndex(0);
        })
        .catch(() => {
          if (!cancelled) setMatches([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, mode, query]);

  const handleOpenBooking = (b: Booking) => {
    if (query.trim()) saveRecent(query.trim());
    onClose();
    onOpenBooking(b.id);
  };

  useEffect(() => {
    if (!open || mode !== 'palette') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (matches.length ? (prev + 1) % matches.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (matches.length ? (prev - 1 + matches.length) % matches.length : 0));
      } else if (e.key === 'Enter' && matches[activeIndex]) {
        e.preventDefault();
        handleOpenBooking(matches[activeIndex]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, mode, matches, activeIndex]);

  const normalizedQuery = useMemo(() => normalizeDigits(query.trim()), [query]);

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-16 sm:pt-20"
          role="dialog"
          aria-modal="true"
          aria-label={mode === 'palette' ? 'لوحة البحث والأوامر السريعة' : 'اختصارات لوحة المفاتيح'}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-[5px]"
            onClick={onClose}
            aria-hidden="true"
          />

          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.97 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="glass-popover relative z-10 w-full max-w-2xl overflow-hidden rounded-3xl"
          >
            {mode === 'shortcuts' ? (
              <div className="p-6">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                  <div className="flex items-center gap-2 font-display text-base font-bold text-slate-950 dark:text-white">
                    <Keyboard className="h-4 w-4 text-[#df2531]" />
                    <span>اختصارات لوحة المفاتيح — TOP GUN</span>
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="إغلاق"
                    className="glass-btn flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 dark:text-white/70"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-4 divide-y divide-[var(--border-subtle)]">
                  {SHORTCUTS.map((s) => (
                    <div key={s.keys} className="flex items-center justify-between py-2.5 text-xs">
                      <span className="text-slate-700 dark:text-white/80">{s.desc}</span>
                      <kbd
                        dir="ltr"
                        className="glass-card rounded-lg px-2 py-1 font-mono text-[11px] font-semibold text-slate-900 dark:text-[#7ee8d0]"
                      >
                        {s.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {/* Search Field */}
                <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3.5">
                  {loading ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#7ee8d0]" />
                  ) : (
                    <Search className="h-4 w-4 shrink-0 text-[#df2531]" />
                  )}
                  <input
                    type="text"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="ابحث برقم الحجز، اسم العميل، الجوال، السيارة، أو شركة التأجير..."
                    className="flex-1 bg-transparent text-sm text-slate-950 placeholder:text-slate-400 focus:outline-none dark:text-white dark:placeholder:text-white/40"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="مسح البحث"
                      className="rounded-lg p-1 text-slate-400 hover:text-slate-800 dark:text-white/50 dark:hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="إغلاق لوحة الأوامر"
                    className="glass-btn rounded-lg px-2 py-1 font-mono text-[10px] text-slate-500 dark:text-white/60"
                  >
                    Esc
                  </button>
                </div>

                <div className="max-h-[440px] overflow-y-auto p-3">
                  {/* Recent Searches */}
                  {!query && recent.length > 0 && (
                    <div className="mb-3">
                      <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-white/50">
                        <Clock className="h-3 w-3" />
                        <span>عمليات بحث أخيرة</span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1.5 px-1">
                        {recent.map((term) => (
                          <button
                            key={term}
                            type="button"
                            onClick={() => setQuery(term)}
                            className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-white/75"
                          >
                            {term}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Quick Actions */}
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-white/50">
                    إجراءات فورية
                  </div>
                  <div className="mt-1 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onTriggerSync();
                      }}
                      className="glass-card flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-semibold text-slate-800 transition-colors hover:border-[#7ee8d0]/40 dark:text-white"
                    >
                      <RefreshCw className="h-3.5 w-3.5 text-[#3cc4b4]" />
                      <span>مزامنة</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenLiveMonitor();
                      }}
                      className="glass-card flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-semibold text-slate-800 transition-colors hover:border-[#df2531]/40 dark:text-white"
                    >
                      <Activity className="h-3.5 w-3.5 text-[#df2531]" />
                      <span>المراقبة</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigate('integration');
                      }}
                      className="glass-card flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-semibold text-slate-800 transition-colors hover:border-[#7ee8d0]/40 dark:text-white"
                    >
                      <PlugZap className="h-3.5 w-3.5 text-[#7ee8d0]" />
                      <span>Rental Gate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onToggleTheme();
                      }}
                      className="glass-card flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-semibold text-slate-800 transition-colors dark:text-white"
                    >
                      {isDark ? <Sun className="h-3.5 w-3.5 text-amber-400" /> : <Moon className="h-3.5 w-3.5" />}
                      <span>{isDark ? 'نهاري' : 'ليلي'}</span>
                    </button>
                  </div>

                  {/* Matching Bookings */}
                  <div className="mt-4 flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-white/50">
                    <span>الحجوزات الفعلية ({matches.length})</span>
                    {normalizedQuery && normalizedQuery !== query.trim() && (
                      <span dir="ltr" className="font-mono text-[10px] text-[#7ee8d0]">
                        Normalized: {normalizedQuery}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 space-y-1.5">
                    {matches.length === 0 && !loading ? (
                      <div className="rounded-xl py-8 text-center text-xs text-slate-500 dark:text-white/50">
                        لا توجد حجوزات مطابقة لعبارة البحث.
                      </div>
                    ) : (
                      matches.map((b, idx) => {
                        const isActive = idx === activeIndex;
                        const vehicle = [b.vehicle?.make, b.vehicle?.model, b.vehicle?.year]
                          .filter(Boolean)
                          .join(' ');
                        return (
                          <button
                            key={b.id}
                            type="button"
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => handleOpenBooking(b)}
                            className={`flex w-full flex-col gap-1 rounded-2xl border px-3.5 py-2.5 text-right transition-colors ${
                              isActive
                                ? 'border-[#df2531]/45 bg-[#df2531]/12'
                                : 'border-transparent bg-black/[0.02] hover:bg-black/[0.04] dark:bg-white/[0.03] dark:hover:bg-white/[0.06]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2 text-xs">
                                <span dir="ltr" className="font-mono font-bold text-[#df2531] tabular-nums">
                                  #{b.bookingNumber}
                                </span>
                                <span className="truncate font-semibold text-slate-950 dark:text-white">
                                  {b.customerName}
                                </span>
                                {vehicle && (
                                  <span className="hidden truncate text-[11px] text-slate-500 sm:inline dark:text-white/55">
                                    · {vehicle}
                                  </span>
                                )}
                              </div>
                              <span dir="ltr" className="shrink-0 font-mono text-[10px] font-semibold text-[#0d9488] dark:text-[#7ee8d0]">
                                {b.rawStatus ?? b.bookingStatus}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-white/50">
                              <span dir="ltr" className="font-mono tabular-nums">
                                {formatZonedDateTimeWithCity(b.pickupAt, 'Asia/Riyadh', '12h')} →{' '}
                                {formatZonedDateTimeWithCity(b.dropoffAt, 'Asia/Riyadh', '12h')}
                              </span>
                              <span dir="ltr" className="font-mono tabular-nums">
                                {b.customerPhone}
                              </span>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-2.5 text-[11px] text-slate-500 dark:text-white/50">
                  <span className="inline-flex items-center gap-1.5">
                    <Command className="h-3 w-3 text-[#df2531]" />
                    <span>TOP GUN Spatial Command Search</span>
                  </span>
                  <span className="font-mono text-[10px]">↑ ↓ · Enter · Esc</span>
                </div>
              </>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
