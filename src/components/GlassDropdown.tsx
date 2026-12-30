import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';

export interface GlassDropdownOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  badge?: string;
  disabled?: boolean;
  tone?: 'default' | 'danger' | 'success';
}

interface GlassDropdownProps<T extends string = string> {
  value?: T;
  onChange: (value: T) => void;
  options: Array<GlassDropdownOption<T>>;
  placeholder?: string;
  ariaLabel?: string;
  prefix?: string;
  icon?: React.ReactNode;
  searchable?: boolean;
  searchPlaceholder?: string;
  disabled?: boolean;
  loading?: boolean;
  size?: 'sm' | 'md';
  align?: 'start' | 'end';
  triggerClassName?: string;
  menuClassName?: string;
  triggerLabel?: string;
  variant?: 'default' | 'primary' | 'ghost';
  showChevron?: boolean;
  clearSelectedOnClick?: boolean;
}

export function GlassDropdown<T extends string = string>({
  value,
  onChange,
  options,
  placeholder = 'اختر...',
  ariaLabel,
  prefix,
  icon,
  searchable = false,
  searchPlaceholder = 'ابحث...',
  disabled = false,
  loading = false,
  size = 'md',
  align = 'end',
  triggerClassName = '',
  menuClassName = '',
  triggerLabel,
  variant = 'default',
  showChevron = true,
  clearSelectedOnClick = false,
}: GlassDropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    minWidth: number;
    openUpward: boolean;
  }>({ top: 0, left: 0, minWidth: 180, openUpward: false });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.description ?? '').toLowerCase().includes(q) ||
        (opt.badge ?? '').toLowerCase().includes(q),
    );
  }, [options, search]);

  const computePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, 200);
    const estimatedHeight = Math.min(340, filteredOptions.length * 42 + (searchable ? 54 : 18));
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

    let left = align === 'end' ? rect.left : rect.right - menuWidth;
    if (left + menuWidth > window.innerWidth - 10) {
      left = Math.max(10, window.innerWidth - menuWidth - 10);
    }
    if (left < 10) left = 10;

    setCoords({
      top: openUpward ? Math.max(10, rect.top - 6) : Math.min(window.innerHeight - 10, rect.bottom + 6),
      left,
      minWidth: Math.max(rect.width, 196),
      openUpward,
    });
  }, [align, filteredOptions.length, searchable]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    const onResizeOrScroll = () => computePosition();
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) {
      setSearch('');
      setActiveIndex(-1);
      return;
    }
    if (searchable) {
      setTimeout(() => searchInputRef.current?.focus(), 20);
    } else {
      const idx = filteredOptions.findIndex((o) => o.value === value && !o.disabled);
      setActiveIndex(idx);
    }
  }, [open, searchable, value, filteredOptions]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => {
          const nextIdx = filteredOptions.findIndex((o, i) => i > prev && !o.disabled);
          if (nextIdx !== -1) return nextIdx;
          return filteredOptions.findIndex((o) => !o.disabled);
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => {
          for (let i = (prev <= 0 ? filteredOptions.length : prev) - 1; i >= 0; i--) {
            if (!filteredOptions[i].disabled) return i;
          }
          return prev;
        });
      } else if (e.key === 'Enter' && activeIndex >= 0 && activeIndex < filteredOptions.length) {
        const opt = filteredOptions[activeIndex];
        if (!opt.disabled) {
          e.preventDefault();
          onChange(opt.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, filteredOptions, activeIndex, onChange]);

  const variantClasses =
    variant === 'primary'
      ? 'glass-btn-primary text-white'
      : variant === 'ghost'
        ? 'border border-transparent bg-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-slate-700 dark:text-zinc-200'
        : 'glass-input text-slate-900 dark:text-zinc-100';

  const sizeClasses = size === 'sm' ? 'px-2.5 py-1.5 text-xs rounded-xl' : 'px-3 py-2 text-xs rounded-xl';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || loading}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel ?? triggerLabel ?? placeholder}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center justify-between gap-2 font-semibold whitespace-nowrap transition-all disabled:opacity-55 ${variantClasses} ${sizeClasses} ${triggerClassName}`}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          ) : (
            icon && <span className="shrink-0">{icon}</span>
          )}
          <span className="truncate">
            {triggerLabel
              ? triggerLabel
              : selectedOption
                ? `${prefix ? `${prefix}: ` : ''}${selectedOption.label}`
                : placeholder}
          </span>
        </span>
        {showChevron && (
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
              variant === 'primary' ? 'text-white/80' : 'text-slate-400 dark:text-zinc-400'
            } ${open ? 'rotate-180' : ''}`}
          />
        )}
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={menuRef}
                role="listbox"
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
                  minWidth: coords.minWidth,
                  maxWidth: 'min(340px, calc(100vw - 20px))',
                  zIndex: 90,
                }}
                className={`glass-popover overflow-hidden rounded-2xl p-1.5 ${menuClassName}`}
              >
                {searchable && (
                  <div className="relative mb-1.5 px-1 pt-0.5">
                    <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setActiveIndex(0);
                      }}
                      placeholder={searchPlaceholder}
                      className="glass-input w-full rounded-xl py-1.5 pr-8 pl-7 text-xs text-slate-900 placeholder:text-slate-400 dark:text-white"
                    />
                    {search && (
                      <button
                        type="button"
                        aria-label="مسح البحث"
                        onClick={() => setSearch('')}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                )}

                <div className="max-h-72 space-y-0.5 overflow-y-auto px-0.5 py-0.5">
                  {filteredOptions.length === 0 ? (
                    <div className="px-3 py-4 text-center text-xs text-slate-500 dark:text-zinc-400">
                      لا توجد خيارات مطابقة.
                    </div>
                  ) : (
                    filteredOptions.map((opt, idx) => {
                      const isSelected = !clearSelectedOnClick && opt.value === value;
                      const isActive = idx === activeIndex;
                      return (
                        <motion.button
                          key={opt.value}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          disabled={opt.disabled}
                          initial={{ opacity: 0, y: 3 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{
                            duration: 0.14,
                            delay: Math.min(idx * 0.018, 0.12),
                            ease: [0.16, 1, 0.3, 1],
                          }}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => {
                            if (opt.disabled) return;
                            onChange(opt.value);
                            setOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-right text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                            isSelected
                              ? 'bg-[var(--brand-primary)]/14 text-[var(--brand-primary)] font-bold'
                              : opt.tone === 'danger'
                                ? `${isActive ? 'bg-[#df2531]/14' : ''} text-[#df2531] font-semibold`
                                : isActive
                                  ? 'bg-black/[0.05] text-slate-950 dark:bg-white/[0.08] dark:text-white'
                                  : 'text-slate-700 hover:bg-black/[0.04] dark:text-zinc-200 dark:hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            {opt.icon && <span className="shrink-0 opacity-85">{opt.icon}</span>}
                            <span className="min-w-0">
                              <span className="block truncate">{opt.label}</span>
                              {opt.description && (
                                <span className="block truncate text-[10px] font-normal text-slate-500 dark:text-zinc-400">
                                  {opt.description}
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {opt.badge && (
                              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                                {opt.badge}
                              </span>
                            )}
                            {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </span>
                        </motion.button>
                      );
                    })
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}
