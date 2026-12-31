import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';

export type ConfirmDialogTone = 'danger' | 'warning' | 'info' | 'success';

export interface GlassConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
  title: string;
  description: string;
  itemLabel?: string;
  itemDetail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  loadingLabel?: string;
  successLabel?: string;
  tone?: ConfirmDialogTone;
  icon?: React.ReactNode;
  allowOutsideClick?: boolean;
  allowEscape?: boolean;
}

const TONE_STYLES: Record<
  ConfirmDialogTone,
  {
    iconWrap: string;
    confirmBtn: string;
    modalSurface: string;
  }
> = {
  danger: {
    iconWrap:
      'border-[#df2531]/35 bg-[#df2531]/14 text-[#df2531] shadow-[0_0_24px_-8px_rgba(223,37,49,0.55)]',
    confirmBtn:
      'bg-[#df2531] text-white border border-[#ff7a82]/40 hover:bg-[#c51d28] shadow-[0_10px_24px_-10px_rgba(223,37,49,0.65)]',
    modalSurface: 'glass-modal-surface',
  },
  warning: {
    iconWrap:
      'border-amber-500/35 bg-amber-500/14 text-amber-600 dark:text-amber-300',
    confirmBtn:
      'bg-amber-600 text-white border border-amber-400/40 hover:bg-amber-700',
    modalSurface: 'glass-modal-surface glass-modal-surface-neutral',
  },
  info: {
    iconWrap:
      'border-sky-500/35 bg-sky-500/14 text-sky-600 dark:text-sky-300',
    confirmBtn:
      'bg-sky-600 text-white border border-sky-400/40 hover:bg-sky-700',
    modalSurface: 'glass-modal-surface glass-modal-surface-neutral',
  },
  success: {
    iconWrap:
      'border-[#3cc4b4]/40 bg-[#3cc4b4]/16 text-teal-700 dark:text-[#7ee8d0]',
    confirmBtn:
      'bg-teal-600 text-white border border-[#7ee8d0]/40 hover:bg-teal-700',
    modalSurface: 'glass-modal-surface glass-modal-surface-neutral',
  },
};

export function GlassConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  itemLabel,
  itemDetail,
  confirmLabel = 'تأكيد',
  cancelLabel = 'إلغاء',
  loadingLabel = 'جاري التنفيذ...',
  successLabel = 'تم بنجاح',
  tone = 'danger',
  icon,
  allowOutsideClick = true,
  allowEscape = true,
}: GlassConfirmDialogProps) {
  const [phase, setPhase] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setPhase('idle');
      setErrorMessage(null);
      const focusTimer = window.setTimeout(() => cancelBtnRef.current?.focus(), 40);
      return () => window.clearTimeout(focusTimer);
    }
    if (previousFocusRef.current) {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open || !allowEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && phase !== 'loading') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, allowEscape, phase, onClose]);

  const handleConfirm = async () => {
    if (phase === 'loading' || phase === 'success') return;
    setPhase('loading');
    setErrorMessage(null);
    try {
      await onConfirm();
      setPhase('success');
      window.setTimeout(() => {
        onClose();
      }, 280);
    } catch (err) {
      setPhase('error');
      setErrorMessage(
        err instanceof Error && err.message.trim()
          ? err.message
          : 'تعذّر إتمام العملية حالياً. يرجى المحاولة مرة أخرى.',
      );
    }
  };

  const styles = TONE_STYLES[tone];
  const defaultIcon =
    tone === 'danger' ? (
      <Trash2 className="h-5 w-5" />
    ) : tone === 'warning' ? (
      <AlertTriangle className="h-5 w-5" />
    ) : tone === 'success' ? (
      <CheckCircle2 className="h-5 w-5" />
    ) : (
      <Info className="h-5 w-5" />
    );

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="tg-confirm-title"
          aria-describedby="tg-confirm-desc"
          className="fixed inset-0 z-[120] flex items-center justify-center p-4"
        >
          {/* Backdrop Overlay */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => {
              if (allowOutsideClick && phase !== 'loading') onClose();
            }}
            className="fixed inset-0 bg-black/62 backdrop-blur-[5px]"
          />

          {/* Liquid Glass Modal Surface */}
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className={`${styles.modalSurface} relative z-10 w-full max-w-md overflow-hidden rounded-3xl p-6 text-right`}
          >
            <button
              type="button"
              disabled={phase === 'loading'}
              onClick={onClose}
              aria-label="إغلاق نافذة التأكيد"
              className="glass-btn absolute left-4 top-4 flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="flex items-start gap-3.5 pl-8">
              <div
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border ${styles.iconWrap}`}
              >
                {phase === 'success' ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-500 dark:text-[#7ee8d0]" />
                ) : (
                  icon ?? defaultIcon
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                <h3
                  id="tg-confirm-title"
                  className="tg-card-title text-slate-950 dark:text-white"
                >
                  {title}
                </h3>
                <p
                  id="tg-confirm-desc"
                  className="text-[13.5px] leading-relaxed text-slate-600 dark:text-zinc-300"
                >
                  {description}
                </p>
              </div>
            </div>

            {/* Optional target item summary card */}
            {(itemLabel || itemDetail) && (
              <div className="mt-4 rounded-2xl border border-[var(--border-glass)] bg-black/[0.03] px-3.5 py-2.5 dark:bg-white/[0.045]">
                {itemLabel && (
                  <div className="truncate text-[13px] font-bold text-slate-900 dark:text-white">
                    {itemLabel}
                  </div>
                )}
                {itemDetail && (
                  <div className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                    {itemDetail}
                  </div>
                )}
              </div>
            )}

            {/* Inline error feedback on backend failure */}
            {errorMessage && (
              <div
                role="alert"
                className="mt-3.5 flex items-start gap-2 rounded-2xl border border-[#df2531]/35 bg-[#df2531]/12 px-3.5 py-2.5 text-xs font-medium text-[#b91c26] dark:text-[#ff98a0]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Actions */}
            <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5">
              <button
                ref={cancelBtnRef}
                type="button"
                disabled={phase === 'loading'}
                onClick={onClose}
                className="glass-btn rounded-xl px-4 py-2.5 text-[13px] font-semibold text-slate-700 disabled:opacity-45 dark:text-zinc-200"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                disabled={phase === 'loading' || phase === 'success'}
                onClick={() => void handleConfirm()}
                className={`inline-flex min-w-[120px] items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-bold transition-all disabled:opacity-70 ${
                  phase === 'success'
                    ? 'border border-[#7ee8d0]/40 bg-emerald-600 text-white'
                    : styles.confirmBtn
                }`}
              >
                {phase === 'loading' ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{loadingLabel}</span>
                  </>
                ) : phase === 'success' ? (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    <span>{successLabel}</span>
                  </>
                ) : (
                  <span>{phase === 'error' ? 'إعادة المحاولة' : confirmLabel}</span>
                )}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
