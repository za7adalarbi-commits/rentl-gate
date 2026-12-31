import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Building2,
  Car,
  Clock,
  Command,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import type { Booking } from '../types';
import { apiRequest } from '../lib/api';
import { formatZonedDateTimeWithCity } from '../lib/time';

interface GlobalSearchBarProps {
  onOpenBooking: (bookingId: string) => void;
  onOpenPalette: () => void;
  primaryTimezone?: string;
  clockFormat?: '12h' | '24h';
}

const RECENT_KEY = 'topgun.cmd.recent.v1';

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
    // ignore storage quota
  }
}

export function GlobalSearchBar({
  onOpenBooking,
  onOpenPalette,
  primaryTimezone = 'Asia/Riyadh',
  clockFormat = '12h',
}: GlobalSearchBarProps) {
  const [focused, setFocused] = useState(false);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const normalizedQuery = useMemo(() => normalizeDigits(query.trim()), [query]);

  useEffect(() => {
    if (focused) {
      setRecent(loadRecent());
    }
  }, [focused]);

  // Outside click closes dropdown
  useEffect(() => {
    if (!focused) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setFocused(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [focused]);

  // Debounced live search against actual bookings API
  useEffect(() => {
    if (!focused) return;
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      const qs = normalizedQuery
        ? `?search=${encodeURIComponent(normalizedQuery)}&pageSize=7`
        : '?pageSize=5';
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
  }, [focused, normalizedQuery]);

  const handleSelectBooking = (b: Booking) => {
    if (query.trim()) saveRecent(query.trim());
    setFocused(false);
    inputRef.current?.blur();
    onOpenBooking(b.id);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (query) {
        setQuery('');
      } else {
        setFocused(false);
        inputRef.current?.blur();
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (matches.length ? (prev + 1) % matches.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (matches.length ? (prev - 1 + matches.length) % matches.length : 0));
    } else if (e.key === 'Enter' && matches[activeIndex]) {
      e.preventDefault();
      handleSelectBooking(matches[activeIndex]);
    }
  };

  return (
    <div ref={containerRef} className="relative flex min-w-0 flex-1 items-center justify-end sm:block sm:max-w-[440px]">
      {/* Mobile Circular Search Orb (prevents crushed input on 390px) */}
      <button
        type="button"
        onClick={onOpenPalette}
        aria-label="بحث شامل في الحجوزات"
        className="glass-icon-orb flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-700 sm:hidden dark:text-white/85"
      >
        <Search className="h-4 w-4" />
      </button>

      {/* Integrated Header Liquid Glass Search Bar (Tablet & Desktop) */}
      <div
        className={`glass-search-bar hidden h-10 w-full items-center gap-2.5 rounded-full px-3.5 sm:flex ${
          focused
            ? 'glass-search-bar-focused max-w-[440px]'
            : 'max-w-[360px]'
        }`}
      >
        {loading && focused ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#df2531]" aria-hidden="true" />
        ) : (
          <Search
            className={`h-4 w-4 shrink-0 transition-colors ${
              focused ? 'text-[#df2531]' : 'text-slate-500 dark:text-white/65'
            }`}
            aria-hidden="true"
          />
        )}

        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={focused}
          aria-autocomplete="list"
          aria-label="بحث شامل في الحجوزات والعملاء والسيارات"
          value={query}
          onFocus={() => setFocused(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!focused) setFocused(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder="ابحث برقم الحجز، العميل، الجوال أو السيارة..."
          className="min-w-0 flex-1 bg-transparent text-[13px] font-medium text-slate-950 placeholder:text-slate-500 focus:outline-none dark:text-white dark:placeholder:text-white/55"
        />

        {query ? (
          <button
            type="button"
            aria-label="مسح البحث"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-slate-600 transition-colors hover:bg-[#df2531]/20 hover:text-[#df2531] dark:bg-white/[0.12] dark:text-white/80"
          >
            <X className="h-3 w-3" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setFocused(false);
              onOpenPalette();
            }}
            title="فتح لوحة الأوامر السريعة (Ctrl+K)"
            className="hidden shrink-0 rounded-full border border-black/10 bg-black/[0.04] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600 transition-colors hover:border-[#df2531]/45 hover:text-[#df2531] sm:inline-flex dark:border-white/14 dark:bg-white/[0.07] dark:text-white/75 dark:hover:text-white"
            dir="ltr"
          >
            Ctrl K
          </button>
        )}
      </div>

      {/* Live Liquid Glass Suggestions Panel */}
      <AnimatePresence>
        {focused && (
          <motion.div
            role="listbox"
            aria-label="نتائج البحث المباشر"
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="glass-popover fixed left-3 right-3 top-[66px] z-50 overflow-hidden rounded-3xl p-2 sm:absolute sm:left-auto sm:right-0 sm:top-[48px] sm:w-[440px]"
          >
            {/* Recent Queries */}
            {!query && recent.length > 0 && (
              <div className="mb-2 border-b border-[var(--border-subtle)] px-2 pb-2">
                <div className="flex items-center gap-1.5 py-1 text-[10px] font-semibold text-slate-500 dark:text-white/50">
                  <Clock className="h-3 w-3" />
                  <span>عمليات بحث سابقة</span>
                </div>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {recent.map((term) => (
                    <button
                      key={term}
                      type="button"
                      onClick={() => setQuery(term)}
                      className="glass-btn rounded-full px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-white/80"
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between px-2.5 py-1 text-[10px] font-semibold text-slate-500 dark:text-white/50">
              <span>{normalizedQuery ? `النتائج المطابقة (${matches.length})` : 'أحدث الحجوزات'}</span>
              {normalizedQuery && normalizedQuery !== query.trim() && (
                <span dir="ltr" className="font-mono text-[#7ee8d0]">
                  {normalizedQuery}
                </span>
              )}
            </div>

            <div className="mt-1 max-h-[340px] space-y-1 overflow-y-auto px-0.5">
              {loading && matches.length === 0 ? (
                <div className="space-y-1.5 p-2">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="skeleton-shimmer h-14 rounded-2xl" />
                  ))}
                </div>
              ) : matches.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-white/55">
                  لا توجد حجوزات مطابقة لعبارة «{query}».
                </div>
              ) : (
                matches.map((b, idx) => {
                  const isActive = idx === activeIndex;
                  const vehicle = [b.vehicle?.make, b.vehicle?.model, b.vehicle?.year]
                    .filter(Boolean)
                    .join(' ');
                  const company = b.vehicle?.companyName || b.vehicle?.branch;
                  return (
                    <motion.button
                      key={b.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.13, delay: Math.min(idx * 0.02, 0.1) }}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelectBooking(b)}
                      className={`flex w-full flex-col gap-1 rounded-2xl border px-3 py-2.5 text-right transition-colors ${
                        isActive
                          ? 'border-[#df2531]/45 bg-[#df2531]/14'
                          : 'border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-xs">
                          <span dir="ltr" className="shrink-0 font-mono font-extrabold text-[#df2531] tabular-nums">
                            #{b.bookingNumber}
                          </span>
                          <span
                            dir="ltr"
                            title="الحالة الأصلية من Rental Gate"
                            className="shrink-0 rounded-md border border-[#0d9488]/25 bg-[#0d9488]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#0d9488] dark:text-[#7ee8d0]"
                          >
                            {b.officialStatus ?? b.rawStatus ?? 'غير متوفر'}
                          </span>
                          <span className="truncate font-bold text-slate-950 dark:text-white">
                            {b.customerName}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-slate-500 dark:text-white/55">
                        {vehicle && (
                          <span className="inline-flex items-center gap-1">
                            <Car className="h-3 w-3 opacity-70" />
                            <span>{vehicle}</span>
                          </span>
                        )}
                        {company && (
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="h-3 w-3 opacity-70" />
                            <span>{company}</span>
                          </span>
                        )}
                        <span dir="ltr" className="font-mono tabular-nums">
                          {b.customerPhone}
                        </span>
                      </div>

                      <div dir="ltr" className="text-right font-mono text-[10px] tabular-nums text-slate-400 dark:text-white/45">
                        {formatZonedDateTimeWithCity(b.pickupAt, primaryTimezone, clockFormat)}
                      </div>
                    </motion.button>
                  );
                })
              )}
            </div>

            <div className="mt-1.5 flex items-center justify-between border-t border-[var(--border-subtle)] px-2.5 pt-2 text-[10px] text-slate-500 dark:text-white/50">
              <button
                type="button"
                onClick={() => {
                  setFocused(false);
                  onOpenPalette();
                }}
                className="inline-flex items-center gap-1 font-semibold hover:text-[#df2531]"
              >
                <Command className="h-3 w-3 text-[#df2531]" />
                <span>لوحة الأوامر الكاملة</span>
              </button>
              <span className="font-mono">↑ ↓ · Enter · Esc</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
