import { Suspense, memo, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import {
  Activity,
  Ban,
  Bell,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  HeartPulse,
  History,
  Home,
  Keyboard,
  Lock,
  Menu,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Radar,
  RefreshCw,
  Settings,
  Sun,
  Users,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import type { Booking, BookingSectionKey, SystemSettings } from './types';
import { ApiError, apiRequest, apiRequestWithEtag, getSessionEpoch, setSessionToken } from './lib/api';
import { DEFAULT_SYSTEM_SETTINGS } from './lib/defaultSettings';
import { lazyWithRetry } from './lib/lazyWithRetry';
import { formatZonedClock } from './lib/time';
import { CommandCenterView, type OverviewPayload } from './components/CommandCenterView';
import { CommandPalette } from './components/CommandPalette';
import { GlobalSearchBar } from './components/GlobalSearchBar';
import { NotificationPopover } from './components/NotificationPopover';
import { SpatialAmbientLayer } from './components/SpatialAmbientLayer';

// Lazy-load secondary views & heavy overlays with automatic retry on transient chunk errors
const BookingDetailDrawer = lazyWithRetry(() =>
  import('./components/BookingDetailDrawer').then((m) => ({ default: m.BookingDetailDrawer })),
);
const BookingsView = lazyWithRetry(() =>
  import('./components/BookingsView').then((m) => ({ default: m.BookingsView })),
);
const CalendarView = lazyWithRetry(() =>
  import('./components/CalendarView').then((m) => ({ default: m.CalendarView })),
);
const CustomersView = lazyWithRetry(() =>
  import('./components/CustomersView').then((m) => ({ default: m.CustomersView })),
);
const HealthView = lazyWithRetry(() =>
  import('./components/HealthView').then((m) => ({ default: m.HealthView })),
);
const HistoricalOverdueView = lazyWithRetry(() =>
  import('./components/HistoricalOverdueView').then((m) => ({ default: m.HistoricalOverdueView })),
);
const LiveMonitorModal = lazyWithRetry(() =>
  import('./components/LiveMonitorModal').then((m) => ({ default: m.LiveMonitorModal })),
);
const NotificationsView = lazyWithRetry(() =>
  import('./components/NotificationsView').then((m) => ({ default: m.NotificationsView })),
);
const RadarView = lazyWithRetry(() =>
  import('./components/RadarView').then((m) => ({ default: m.RadarView })),
);
const SettingsView = lazyWithRetry(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const SyncView = lazyWithRetry(() =>
  import('./components/SyncView').then((m) => ({ default: m.SyncView })),
);

const OVERVIEW_CACHE_KEY = 'topgun_overview_cache_v1';

function readCachedOverview(): OverviewPayload | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(OVERVIEW_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OverviewPayload;
    if (!parsed || typeof parsed !== 'object' || !parsed.metrics) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedOverview(payload: OverviewPayload): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(OVERVIEW_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors safely
  }
}

function RouteFallback() {
  return (
    <div className="space-y-4">
      <div className="glass-panel h-24 animate-pulse rounded-2xl" />
      <div className="glass-panel h-64 animate-pulse rounded-2xl" />
    </div>
  );
}

type PageKey =
  | 'home'
  | 'bookings'
  | 'historical_overdue'
  | 'calendar'
  | 'radar'
  | 'customers'
  | 'sync'
  | 'health'
  | 'notifications'
  | 'settings';

type SidebarItemKey = PageKey | 'live_monitor' | 'bookings_cancelled' | 'bookings_rejected';

const HeaderClocks = memo(function HeaderClocks({
  tzDisplay,
  clockFormat,
  variant = 'desktop',
}: {
  tzDisplay: 'both' | 'riyadh' | 'cairo';
  clockFormat: '12h' | '24h';
  variant?: 'desktop' | 'mobile';
}) {
  const [tickNow, setTickNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setTickNow(new Date());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const riyadhClock = formatZonedClock(tickNow, 'Asia/Riyadh', 'en-GB', clockFormat);
  const cairoClock = formatZonedClock(tickNow, 'Africa/Cairo', 'en-GB', clockFormat);

  if (variant === 'mobile') {
    return (
      <div className="flex items-center gap-3">
        {(tzDisplay === 'both' || tzDisplay === 'riyadh') && (
          <span>
            <span className="text-slate-500 dark:text-zinc-400">Riyadh:</span>{' '}
            <strong className="font-mono tabular-nums text-slate-900 dark:text-white" dir="ltr">
              {riyadhClock.time}
            </strong>
          </span>
        )}
        {tzDisplay === 'both' && <span className="text-slate-300 dark:text-white/20">·</span>}
        {(tzDisplay === 'both' || tzDisplay === 'cairo') && (
          <span>
            <span className="text-slate-500 dark:text-zinc-400">Cairo:</span>{' '}
            <strong className="font-mono tabular-nums text-slate-900 dark:text-white" dir="ltr">
              {cairoClock.time}
            </strong>
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      aria-label="ساعة السعودية وساعة مصر"
      className="hidden items-center gap-3 rounded-full bg-black/[0.035] px-3.5 py-1.5 text-xs xl:flex dark:bg-white/[0.045]"
    >
      {(tzDisplay === 'both' || tzDisplay === 'riyadh') && (
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#3CC4B4]" aria-hidden="true" />
          <span className="text-[10.5px] font-semibold text-slate-500 dark:text-white/60">Riyadh</span>
          <span className="font-mono text-xs font-bold text-slate-950 tabular-nums dark:text-white" dir="ltr">
            {riyadhClock.time}
          </span>
        </span>
      )}
      {tzDisplay === 'both' && <span className="h-3 w-px bg-black/10 dark:bg-white/14" aria-hidden="true" />}
      {(tzDisplay === 'both' || tzDisplay === 'cairo') && (
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#E3FBB0]" aria-hidden="true" />
          <span className="text-[10.5px] font-semibold text-slate-500 dark:text-white/60">Cairo</span>
          <span className="font-mono text-xs font-bold text-slate-950 tabular-nums dark:text-white" dir="ltr">
            {cairoClock.time}
          </span>
        </span>
      )}
    </div>
  );
});

const SIDEBAR_GROUPS: Array<{
  id: string;
  label: string;
  items: Array<{ key: SidebarItemKey; label: string; icon: typeof Home }>;
}> = [
  {
    id: 'ops',
    label: 'العمليات',
    items: [
      { key: 'home', label: 'مركز القيادة', icon: Home },
      { key: 'bookings', label: 'الحجوزات', icon: CalendarRange },
      { key: 'historical_overdue', label: 'حجوزات متأخرة من الأشهر الماضية', icon: History },
    ],
  },
  {
    id: 'intel',
    label: 'المتابعة والرادار',
    items: [
      { key: 'calendar', label: 'تقويم الحجوزات', icon: CalendarDays },
      { key: 'radar', label: 'رادار الحجوزات', icon: Radar },
      { key: 'customers', label: 'العملاء', icon: Users },
      { key: 'live_monitor', label: 'شاشة المراقبة', icon: Activity },
    ],
  },
  {
    id: 'sys',
    label: 'النظام',
    items: [
      { key: 'sync', label: 'سجل المزامنة', icon: RefreshCw },
      { key: 'health', label: 'صحة النظام', icon: HeartPulse },
      { key: 'notifications', label: 'الإشعارات', icon: Bell },
      { key: 'settings', label: 'الإعدادات', icon: Settings },
    ],
  },
];

const SIDEBAR_ITEMS = SIDEBAR_GROUPS.flatMap((g) => g.items);

interface ToastItem {
  id: string;
  message: string;
  tone: 'success' | 'error' | 'info';
}

const PAGE_PATHS: Record<PageKey, string> = {
  home: '/',
  bookings: '/bookings',
  historical_overdue: '/historical-overdue',
  calendar: '/calendar',
  radar: '/radar',
  customers: '/customers',
  sync: '/sync',
  health: '/health',
  notifications: '/notifications',
  settings: '/settings',
};

function resolvePageFromPathname(pathname: string): PageKey {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return 'home';
  if (clean === '/created-reservations') return 'bookings';
  const entry = (Object.entries(PAGE_PATHS) as Array<[PageKey, string]>).find(
    ([, path]) => path === clean,
  );
  return entry ? entry[0] : 'home';
}

export default function App() {
  const [page, setPage] = useState<PageKey>(() =>
    typeof window !== 'undefined' ? resolvePageFromPathname(window.location.pathname) : 'home',
  );
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    'appearance' | 'integration' | 'notifications' | 'security'
  >('appearance');
  const [bookingSection, setBookingSection] = useState<BookingSectionKey>(() =>
    typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/created-reservations'
      ? 'created'
      : 'all',
  );
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [selectedBookingPreview, setSelectedBookingPreview] = useState<Booking | null>(null);
  const handleOpenBooking = useCallback((id: string, preview?: Booking) => {
    setSelectedBookingId(id);
    setSelectedBookingPreview(preview ?? null);
  }, []);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  const [settings, setSettings] = useState<SystemSettings>(DEFAULT_SYSTEM_SETTINGS);
  const [overview, setOverview] = useState<OverviewPayload | null>(() => readCachedOverview());
  const overviewEtagRef = useRef<string | null>(null);
  const [now, setNow] = useState<Date>(() => new Date());
  const [refreshTick, setRefreshTick] = useState(0);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [liveMonitorOpen, setLiveMonitorOpen] = useState(false);
  const [paletteState, setPaletteState] = useState<{ open: boolean; mode: 'palette' | 'shortcuts' }>({
    open: false,
    mode: 'palette',
  });
  const [syncingNow, setSyncingNow] = useState(false);
  const [connectionOnline, setConnectionOnline] = useState(true);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Auth / Operator Session Lock state
  const [authChecked, setAuthChecked] = useState(false);
  const [authStatus, setAuthStatus] = useState<{
    authenticated: boolean;
    lockEnforced: boolean;
    hasAdminPassword: boolean;
  }>({ authenticated: false, lockEnforced: false, hasAdminPassword: false });
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const gPrefixRef = useRef(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const pushToast = useCallback((message: string, tone: 'success' | 'error' | 'info' = 'info') => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [{ id, message, tone }, ...prev].slice(0, 4));
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  // Close account dropdown on outside click
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // Apply Dark/Light theme, Reduce Motion, Primary Accent CSS var, and Font Size immediately on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.general.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    if (settings.general.reduceMotion) {
      root.classList.add('reduce-motion');
    } else {
      root.classList.remove('reduce-motion');
    }
    root.style.setProperty('--brand-primary', settings.general.primaryColor || '#df2531');
    const blurMap = { subtle: '8px', medium: '16px', high: '26px' };
    root.style.setProperty('--glass-blur', blurMap[settings.general.glassIntensity ?? 'medium']);
    root.style.fontSize =
      settings.general.fontSize === 'sm'
        ? '14px'
        : settings.general.fontSize === 'lg'
          ? '17px'
          : '16px';
  }, [
    settings.general.theme,
    settings.general.reduceMotion,
    settings.general.fontSize,
    settings.general.primaryColor,
    settings.general.glassIntensity,
  ]);

  // Keep URL pathname synced with active SPA page for direct links and refreshes on Vercel
  useEffect(() => {
    if (!authChecked || (!authStatus.authenticated && authStatus.lockEnforced)) return;
    const targetPath = PAGE_PATHS[page];
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ page }, '', targetPath);
    }
  }, [page, authChecked, authStatus.authenticated, authStatus.lockEnforced]);

  useEffect(() => {
    const onPopState = () => {
      const clean = window.location.pathname.replace(/\/+$/, '');
      if (clean === '/created-reservations') {
        setBookingSection('created');
      }
      setPage(resolvePageFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Preserve scroll position smoothly across section switches
  const pageScrollRef = useRef<Partial<Record<PageKey, number>>>({});
  const navigateToPage = useCallback(
    (nextPage: PageKey) => {
      pageScrollRef.current[page] = window.scrollY;
      setPage(nextPage);
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: pageScrollRef.current[nextPage] ?? 0, behavior: 'instant' as ScrollBehavior });
      });
    },
    [page],
  );

  // Relaxed 30s tick for page-level overdue/status metrics (live 1s clocks are isolated inside <HeaderClocks />)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(new Date());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Register Service Worker quietly on boot when supported
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  const checkAuth = useCallback(async () => {
    const requestEpoch = getSessionEpoch();
    try {
      const status = await apiRequest<{
        authenticated: boolean;
        lockEnforced: boolean;
        hasAdminPassword: boolean;
      }>('/api/auth/status', { dedupe: false, cache: 'no-store' });
      if (getSessionEpoch() !== requestEpoch) return false;
      setAuthStatus(status);
      setAuthChecked(true);
      return status.authenticated;
    } catch {
      if (getSessionEpoch() === requestEpoch) {
        setConnectionOnline(false);
        setAuthChecked(true);
      }
      return false;
    }
  }, []);

  const loadOverviewAndSettings = useCallback(async (): Promise<{
    ok: boolean;
    unauthorized?: boolean;
    errorCode?: string;
    errorMessage?: string;
  }> => {
    const requestEpoch = getSessionEpoch();
    try {
      const [ov, st] = await Promise.all([
        apiRequest<OverviewPayload>('/api/overview', { dedupe: false }),
        apiRequest<{ settings: SystemSettings }>('/api/settings', { dedupe: false }),
      ]);
      if (getSessionEpoch() !== requestEpoch) {
        return { ok: false };
      }
      setOverview(ov);
      writeCachedOverview(ov);
      setSettings(st.settings);
      setConnectionOnline(true);
      return { ok: true };
    } catch (err) {
      if (getSessionEpoch() !== requestEpoch) {
        return { ok: false };
      }
      if (err instanceof ApiError && err.status === 401) {
        const data = err.data as { errorCode?: string; error?: string } | undefined;
        setSessionToken(null);
        overviewEtagRef.current = null;
        setAuthStatus((prev) => ({ ...prev, authenticated: false, lockEnforced: true }));
        return {
          ok: false,
          unauthorized: true,
          errorCode: data?.errorCode,
          errorMessage: data?.error,
        };
      }
      setConnectionOnline(false);
      return {
        ok: false,
        errorMessage: err instanceof Error ? err.message : undefined,
      };
    }
  }, []);

  useEffect(() => {
    checkAuth().then((ok) => {
      if (ok) void loadOverviewAndSettings();
    });
  }, [checkAuth, loadOverviewAndSettings]);

  // Smart visibility-aware ETag polling (pauses when tab hidden, returns 304 when unchanged, recovers on focus/online)
  useEffect(() => {
    if (!authStatus.authenticated) return;
    let activeController: AbortController | null = null;
    const ms = Math.max(10_000, settings.notifications.refreshIntervalSeconds * 1000);

    const pollOverview = () => {
      if (document.hidden) return;
      if (activeController) activeController.abort();
      const ctrl = new AbortController();
      const requestEpoch = getSessionEpoch();
      activeController = ctrl;

      apiRequestWithEtag<OverviewPayload>('/api/overview', overviewEtagRef.current, {
        signal: ctrl.signal,
      })
        .then((res) => {
          if (ctrl.signal.aborted || getSessionEpoch() !== requestEpoch) return;
          overviewEtagRef.current = res.etag;
          if (!res.notModified) {
            setOverview(res.data);
            writeCachedOverview(res.data);
          }
          setConnectionOnline(true);
        })
        .catch((err) => {
          if (ctrl.signal.aborted || getSessionEpoch() !== requestEpoch) return;
          if (err instanceof ApiError && err.status === 401) {
            setSessionToken(null);
            overviewEtagRef.current = null;
            setAuthStatus((prev) => ({ ...prev, authenticated: false, lockEnforced: true }));
          } else {
            setConnectionOnline(false);
          }
        })
        .finally(() => {
          if (activeController === ctrl) activeController = null;
        });
    };

    const id = window.setInterval(pollOverview, ms);
    const onVisibility = () => {
      if (!document.hidden) pollOverview();
    };
    const onOnline = () => {
      pollOverview();
    };
    const onOffline = () => {
      setConnectionOnline(false);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.clearInterval(id);
      if (activeController) activeController.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [authStatus.authenticated, settings.notifications.refreshIntervalSeconds]);

  // Keyboard shortcuts (Ctrl+K, G+H/B/C/S/K, L, ?, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteState((prev) => ({ open: !prev.open, mode: 'palette' }));
        return;
      }

      if (e.key === 'Escape') {
        setPaletteState((prev) => ({ ...prev, open: false }));
        setSelectedBookingId(null);
        setLiveMonitorOpen(false);
        setMobileMenuOpen(false);
        setAccountMenuOpen(false);
        return;
      }

      if (inInput) return;

      if (e.key === '?') {
        e.preventDefault();
        setPaletteState({ open: true, mode: 'shortcuts' });
        return;
      }

      if (e.key.toLowerCase() === 'l' && !gPrefixRef.current) {
        e.preventDefault();
        setLiveMonitorOpen(true);
        return;
      }

      if (e.key.toLowerCase() === 'g') {
        gPrefixRef.current = true;
        setTimeout(() => {
          gPrefixRef.current = false;
        }, 900);
        return;
      }

      if (gPrefixRef.current) {
        gPrefixRef.current = false;
        const k = e.key.toLowerCase();
        if (k === 'h') setPage('home');
        if (k === 'b') setPage('bookings');
        if (k === 'c') setPage('customers');
        if (k === 's') setPage('sync');
        if (k === 'k') setPage('calendar');
        if (k === 'r') setPage('radar');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const updateSettings = useCallback(
    async (partial: Partial<SystemSettings>) => {
      const merged: SystemSettings = {
        general: { ...settings.general, ...(partial.general ?? {}) },
        schedule: { ...settings.schedule, ...(partial.schedule ?? {}) },
        calling: { ...settings.calling, ...(partial.calling ?? {}) },
        sync: { ...settings.sync, ...(partial.sync ?? {}) },
        notifications: { ...settings.notifications, ...(partial.notifications ?? {}) },
        monitor: partial.monitor
          ? { ...(settings.monitor ?? DEFAULT_SYSTEM_SETTINGS.monitor!), ...partial.monitor }
          : settings.monitor,
      };
      setSettings(merged);
      try {
        const res = await apiRequest<{ settings: SystemSettings }>('/api/settings', {
          method: 'PUT',
          body: JSON.stringify(partial),
        });
        setSettings(res.settings);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'تعذّر حفظ الإعدادات', 'error');
      }
    },
    [settings, pushToast],
  );

  const handleSyncNow = useCallback(async () => {
    setSyncingNow(true);
    try {
      const res = await apiRequest<{
        discovered?: number;
        added?: number;
        updated?: number;
        unchanged?: number;
      }>('/api/bookings/sync', {
        method: 'POST',
      });
      pushToast(
        `تم سحب وتحديث الحجوزات: ${res.added ?? 0} جديد، ${res.updated ?? 0} محدث، ${res.unchanged ?? 0} دون تغيير`,
        'success',
      );
      await loadOverviewAndSettings();
      setRefreshTick((t) => t + 1);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'تعذّر سحب الحجوزات من المصدر حالياً', 'error');
    } finally {
      setSyncingNow(false);
    }
  }, [loadOverviewAndSettings, pushToast]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginPassword.trim()) {
      setLoginError('يرجى إدخال كلمة المرور.');
      return;
    }
    setLoggingIn(true);
    setLoginError(null);
    try {
      const res = await apiRequest<{ ok?: boolean; token?: string; user?: string; role?: string }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ password: loginPassword }),
          cache: 'no-store',
        },
      );
      if (!res || typeof res.token !== 'string' || res.token.trim().length < 16) {
        setSessionToken(null);
        setLoginError('تعذّر التحقق من الجلسة الصادرة من الخادم. يرجى المحاولة مرة أخرى.');
        return;
      }
      overviewEtagRef.current = null;
      setSessionToken(res.token.trim());
      const loaded = await loadOverviewAndSettings();
      if (loaded.unauthorized) {
        setSessionToken(null);
        overviewEtagRef.current = null;
        setAuthStatus((prev) => ({ ...prev, authenticated: false, lockEnforced: true }));
        setLoginError(
          loaded.errorCode === 'AUTH_SESSION_INVALID'
            ? 'تم التحقق من كلمة المرور لكن الخادم لم يجد الجلسة النشطة. تأكد من إعداد DATABASE_URL ثم حاول مرة أخرى.'
            : 'تم قبول كلمة المرور لكن المتصفح لم يحتفظ بالجلسة. يرجى المحاولة مرة أخرى.',
        );
        return;
      }
      setLoginPassword('');
      setAuthStatus((prev) => ({ ...prev, authenticated: true }));
      pushToast('تم فتح الجلسة بنجاح', 'success');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'كلمة المرور غير صحيحة');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLockSession = async () => {
    setAccountMenuOpen(false);
    try {
      await apiRequest('/api/auth/logout', { method: 'POST', cache: 'no-store' });
    } catch {
      // ignore
    }
    overviewEtagRef.current = null;
    setSessionToken(null);
    if (authStatus.hasAdminPassword) {
      setAuthStatus((prev) => ({ ...prev, authenticated: false, lockEnforced: true }));
      pushToast('تم قفل الجلسة بنجاح', 'info');
    } else {
      setSettingsInitialTab('security');
      setPage('settings');
      pushToast('قم بتعيين كلمة مرور من تبويب الحساب والأمان لتفعيل القفل', 'info');
    }
  };

  const openIntegrationSettings = () => {
    setSettingsInitialTab('integration');
    setPage('settings');
  };

  const handleSidebarClick = (key: SidebarItemKey) => {
    if (key === 'live_monitor') {
      setLiveMonitorOpen(true);
    } else if (key === 'bookings_cancelled') {
      setBookingSection('cancelled');
      navigateToPage('bookings');
    } else if (key === 'bookings_rejected') {
      setBookingSection('rejected');
      navigateToPage('bookings');
    } else {
      if (key === 'settings') setSettingsInitialTab('appearance');
      navigateToPage(key);
    }
    setMobileMenuOpen(false);
  };

  const handlePaletteNavigate = (target: string) => {
    if (target === 'integration') {
      openIntegrationSettings();
      return;
    }
    if (target === 'overview') {
      setPage('home');
      return;
    }
    if (target === 'created_reservations') {
      setBookingSection('created');
      setPage('bookings');
      return;
    }
    if (target === 'cancelled_reservations') {
      setBookingSection('cancelled');
      setPage('bookings');
      return;
    }
    if (target === 'rejected_reservations') {
      setBookingSection('rejected');
      setPage('bookings');
      return;
    }
    const valid: PageKey[] = [
      'home',
      'bookings',
      'historical_overdue',
      'calendar',
      'radar',
      'customers',
      'sync',
      'health',
      'notifications',
      'settings',
    ];
    if (valid.includes(target as PageKey)) {
      setPage(target as PageKey);
    }
  };

  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '12h';
  const unreadCount = overview?.metrics.unreadNotifications ?? 0;
  const apiHealthy = overview?.systemStatus.api === 'healthy' && connectionOnline;
  const syncStateLabel = syncingNow || overview?.systemStatus.sync === 'syncing'
    ? 'جارٍ التحديث'
    : overview?.systemStatus.sync === 'degraded'
      ? 'فشل / متأخرة'
      : 'محدثة';

  // Wait for initial session check before flashing dashboard or lock screen
  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="glass-panel-strong flex items-center gap-3 rounded-2xl px-6 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--brand-primary)] font-display text-sm font-extrabold text-white">
            TG
          </div>
          <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
            جارٍ التحقق من الجلسة...
          </div>
        </div>
      </div>
    );
  }

  // Render Operator Lock Screen when session lock is enforced
  if (!authStatus.authenticated && authStatus.lockEnforced) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="glass-panel-strong w-full max-w-md rounded-3xl p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand-primary)] font-display text-lg font-extrabold text-white">
              TG
            </div>
            <div>
              <h1 className="font-display text-xl font-extrabold tracking-wide text-zinc-950 dark:text-white">
                {settings.general.systemName}
              </h1>
              <p className="text-xs text-zinc-500">الجلسة مقفلة لحماية بيانات الحجوزات</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="mt-6 space-y-4">
            <div>
              <label htmlFor="operator-pass" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                كلمة مرور المشغل
              </label>
              <input
                id="operator-pass"
                type="password"
                autoFocus
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="أدخل كلمة المرور للمتابعة..."
                className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 focus:border-[var(--brand-primary)] focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
            {loginError && (
              <div role="alert" className="text-xs font-medium text-[#df2531]">
                {loginError}
              </div>
            )}
            <button
              type="submit"
              disabled={loggingIn}
              className="w-full rounded-lg bg-[var(--brand-primary)] py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {loggingIn ? 'جاري التحقق...' : 'فتح المنصة'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion={settings.general.reduceMotion ? 'always' : 'user'}>
      <div className="spatial-stage relative flex min-h-screen text-slate-900 dark:text-white">
        <SpatialAmbientLayer enabled={!settings.general.reduceMotion} />

        {/* Desktop Floating Cinematic Liquid Glass Sidebar */}
        <aside
          className={`glass-sidebar-cinematic spatial-layer-rail sticky top-3 my-3 mr-3 hidden h-[calc(100vh-24px)] shrink-0 flex-col rounded-[28px] transition-[width] duration-250 lg:flex ${
            sidebarCollapsed ? 'w-[78px]' : 'w-[264px]'
          }`}
        >
          {/* Identity Header + Collapse Toggle */}
          <div className="flex h-[74px] items-center justify-between gap-2 border-b border-black/[0.07] px-3.5 dark:border-white/[0.09]">
            <button
              type="button"
              onClick={() => setPage('home')}
              className={`group flex min-w-0 items-center gap-2.5 text-right ${sidebarCollapsed ? 'mx-auto' : ''}`}
              title={settings.general.systemName}
            >
              <div className="sidebar-active-cinematic flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl font-display text-sm font-extrabold tracking-tight text-white transition-transform duration-200 group-hover:scale-105">
                TG
              </div>
              {!sidebarCollapsed && (
                <div className="min-w-0">
                  <div className="truncate font-display text-base font-extrabold leading-none tracking-wide text-slate-950 dark:text-white">
                    {settings.general.systemName}
                  </div>
                  <div className="mt-1 truncate text-[10px] font-semibold text-rose-600 dark:text-[#fda4af]">
                    قيادة العمليات الجوية
                  </div>
                </div>
              )}
            </button>

            {!sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(true)}
                aria-label="طي الشريط الجانبي"
                title="طي الشريط الجانبي"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-black/[0.08] bg-black/[0.03] text-slate-600 transition-all hover:bg-black/[0.07] hover:text-slate-950 dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-white/75 dark:hover:bg-white/[0.14] dark:hover:text-white"
              >
                <PanelRightClose className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Grouped Navigation */}
          <nav aria-label="التنقل الرئيسي" className="flex-1 space-y-4 overflow-y-auto px-3 py-3.5">
            {SIDEBAR_GROUPS.map((group, gIdx) => (
              <div key={group.id} className="space-y-1">
                {!sidebarCollapsed ? (
                  <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-slate-500 dark:text-zinc-300/80">
                    {group.label}
                  </div>
                ) : (
                  gIdx > 0 && <div className="mx-3 my-2 h-px bg-black/[0.08] dark:bg-white/[0.1]" />
                )}

                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active =
                    item.key === 'bookings_cancelled'
                      ? page === 'bookings' && bookingSection === 'cancelled'
                      : item.key === 'bookings_rejected'
                        ? page === 'bookings' && bookingSection === 'rejected'
                        : item.key === 'bookings'
                          ? page === 'bookings' && bookingSection !== 'cancelled' && bookingSection !== 'rejected'
                          : item.key !== 'live_monitor' && page === item.key;
                  const historicalOverdueCount = overview?.metrics.overdueHistorical ?? 0;
                  const cancelledCount = overview?.metrics.cancelled ?? 0;
                  const rejectedCount = overview?.metrics.rejected ?? 0;
                  const badgeVal =
                    item.key === 'notifications' && unreadCount > 0
                      ? unreadCount
                      : item.key === 'historical_overdue' && historicalOverdueCount > 0
                        ? historicalOverdueCount
                        : item.key === 'bookings_cancelled' && cancelledCount > 0
                          ? cancelledCount
                          : item.key === 'bookings_rejected' && rejectedCount > 0
                            ? rejectedCount
                            : null;

                  return (
                    <button
                      key={item.key}
                      type="button"
                      title={sidebarCollapsed ? item.label : undefined}
                      aria-label={item.label}
                      onClick={() => handleSidebarClick(item.key)}
                      className={`group relative flex w-full items-center rounded-2xl transition-all duration-150 whitespace-nowrap ${
                        sidebarCollapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-3 py-2.5'
                      } ${
                        active
                          ? 'text-white'
                          : 'text-slate-800 hover:-translate-y-px hover:bg-black/[0.045] hover:text-slate-950 dark:text-white/82 dark:hover:bg-white/[0.08] dark:hover:text-white'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="spatial-rail-active"
                          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                          className="sidebar-active-cinematic absolute inset-0 -z-10 rounded-2xl"
                          aria-hidden="true"
                        />
                      )}
                      <span className="relative z-10 flex items-center gap-2.5">
                        <span
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover:scale-105 ${
                            active
                              ? 'bg-white/20 text-white'
                              : 'bg-black/[0.045] text-slate-700 group-hover:bg-[#df2531]/12 group-hover:text-[#df2531] dark:bg-white/[0.07] dark:text-white/80 dark:group-hover:bg-[#df2531]/22 dark:group-hover:text-[#fda4af]'
                          }`}
                        >
                          <Icon className="h-[15px] w-[15px]" />
                        </span>
                        {!sidebarCollapsed && (
                          <span className="text-[13px] font-semibold leading-none">{item.label}</span>
                        )}
                      </span>

                      {!sidebarCollapsed && badgeVal !== null && (
                        <span
                          className={`rounded-lg px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                            active
                              ? 'bg-white/22 text-white'
                              : 'bg-[#df2531]/16 text-[#df2531] dark:text-[#fda4af]'
                          }`}
                        >
                          {badgeVal}
                        </span>
                      )}

                      {sidebarCollapsed && badgeVal !== null && (
                        <span className="absolute top-1.5 left-1.5 h-2 w-2 rounded-full bg-[#df2531] shadow-[0_0_8px_rgba(223,37,49,0.8)]" />
                      )}

                      {/* Collapsed Tooltip */}
                      {sidebarCollapsed && (
                        <span className="glass-popover pointer-events-none invisible absolute right-full z-40 mr-3 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-950 opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 dark:text-white">
                          {item.label}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Operator Profile & Expand Footer */}
          <div className="border-t border-black/[0.07] p-3 dark:border-white/[0.09]">
            {sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="توسيع الشريط الجانبي"
                title="توسيع الشريط الجانبي"
                className="flex w-full items-center justify-center rounded-2xl border border-black/[0.08] bg-black/[0.03] py-2.5 text-slate-700 transition-colors hover:bg-black/[0.07] dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-white/80 dark:hover:bg-white/[0.14]"
              >
                <PanelRightOpen className="h-4 w-4" />
              </button>
            ) : (
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-black/[0.08] bg-black/[0.03] p-2.5 dark:border-white/[0.12] dark:bg-white/[0.05]">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="sidebar-active-cinematic flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold text-white">
                    OP
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-bold text-slate-950 dark:text-white">
                      المشغل المناوب
                    </div>
                    <div
                      className={`truncate text-[10px] font-semibold ${
                        apiHealthy
                          ? 'text-teal-700 dark:text-[#7ee8d0]'
                          : 'text-[#df2531] dark:text-[#fda4af]'
                      }`}
                    >
                      {apiHealthy ? 'Rental Gate متصل' : 'يحتاج مراجعة'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsInitialTab('appearance');
                    setPage('settings');
                  }}
                  aria-label="إعدادات المظهر"
                  title="إعدادات المظهر"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-black/[0.07] hover:text-slate-950 dark:text-white/70 dark:hover:bg-white/[0.12] dark:hover:text-white"
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        </aside>

        {/* Mobile Slide-Over Cinematic Glass Drawer */}
        <AnimatePresence>
          {mobileMenuOpen && (
            <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="قائمة التنقل">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 bg-black/65 backdrop-blur-sm"
                onClick={() => setMobileMenuOpen(false)}
              />
              <motion.div
                initial={{ x: '100%' }}
                animate={{ x: 0 }}
                exit={{ x: '100%' }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="glass-sidebar-cinematic relative z-10 flex w-72 flex-col shadow-2xl"
              >
                <div className="flex h-16 items-center justify-between border-b border-black/[0.07] px-5 dark:border-white/[0.09]">
                  <span className="font-display text-lg font-extrabold text-[var(--brand-primary)]">
                    {settings.general.systemName}
                  </span>
                  <button
                    type="button"
                    aria-label="إغلاق القائمة"
                    onClick={() => setMobileMenuOpen(false)}
                    className="rounded-xl p-1.5 text-slate-600 dark:text-white/75"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
                <nav className="flex-1 space-y-4 overflow-y-auto p-3">
                  {SIDEBAR_GROUPS.map((group) => (
                    <div key={group.id} className="space-y-1">
                      <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-slate-500 dark:text-zinc-300/80">
                        {group.label}
                      </div>
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const active =
                          item.key === 'bookings_cancelled'
                            ? page === 'bookings' && bookingSection === 'cancelled'
                            : item.key === 'bookings_rejected'
                              ? page === 'bookings' && bookingSection === 'rejected'
                              : item.key === 'bookings'
                                ? page === 'bookings' && bookingSection !== 'cancelled' && bookingSection !== 'rejected'
                                : item.key !== 'live_monitor' && page === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => handleSidebarClick(item.key)}
                            className={`flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-sm font-semibold ${
                              active
                                ? 'sidebar-active-cinematic text-white'
                                : 'text-slate-800 hover:bg-black/[0.04] dark:text-white/85 dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            <Icon className="h-4 w-4" />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </nav>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Main Workspace */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Floating Slim Liquid Glass Control Bar */}
          <div className="sticky top-0 z-30 px-3 pt-3 sm:px-5">
            <header className="glass-topbar-floating mx-auto flex h-[58px] max-w-[1440px] items-center justify-between gap-3 rounded-[24px] px-3 sm:rounded-full sm:px-4">
              {/* Right: Mobile Menu + Brand Wordmark + Integrated Glass Search */}
              <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
                <button
                  type="button"
                  aria-label="فتح القائمة"
                  onClick={() => setMobileMenuOpen(true)}
                  className="glass-icon-orb flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-700 lg:hidden dark:text-white/85"
                >
                  <Menu className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateToPage('home')}
                  className="font-display text-sm font-extrabold tracking-wide text-slate-950 sm:text-base lg:hidden dark:text-white whitespace-nowrap"
                >
                  {settings.general.systemName}
                </button>

                <GlobalSearchBar
                  onOpenBooking={(id) => setSelectedBookingId(id)}
                  onOpenPalette={() => setPaletteState({ open: true, mode: 'palette' })}
                  primaryTimezone={settings.schedule.primaryTimezone}
                  clockFormat={settings.schedule.clockFormat ?? '12h'}
                />
              </div>

              {/* Center: Isolated Dual Live Clocks */}
              <HeaderClocks tzDisplay={tzDisplay} clockFormat={clockFormat} variant="desktop" />

              {/* Left: Connection Status, Refresh, Notifications, Account */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={openIntegrationSettings}
                  title="حالة اتصال Rental Gate API"
                  className={`hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors md:inline-flex whitespace-nowrap ${
                    apiHealthy
                      ? 'text-teal-700 hover:bg-[#7EE8D0]/14 dark:text-[#7EE8D0]'
                      : 'text-[#DF2531] hover:bg-[#DF2531]/14'
                  }`}
                >
                  {apiHealthy ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
                  <span>{apiHealthy ? 'متصل' : 'غير متصل'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPage('sync')}
                  title="حالة المزامنة"
                  className="hidden items-center gap-1 rounded-full bg-black/[0.04] px-3 py-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-black/[0.08] 2xl:inline-flex dark:bg-white/[0.05] dark:text-white/75 dark:hover:bg-white/[0.1] whitespace-nowrap"
                >
                  <span>{syncStateLabel}</span>
                </button>

                <button
                  type="button"
                  onClick={handleSyncNow}
                  disabled={syncingNow}
                  aria-label="تحديث الحجوزات الآن"
                  title="تحديث الحجوزات"
                  className="glass-icon-orb flex h-9 w-9 items-center justify-center rounded-full text-slate-600 hover:text-slate-950 disabled:opacity-60 dark:text-white/78 dark:hover:text-white"
                >
                  <RefreshCw className={`h-4 w-4 ${syncingNow ? 'animate-spin text-[var(--brand-primary)]' : ''}`} />
                </button>

                <NotificationPopover
                  unreadCount={unreadCount}
                  settings={settings}
                  onOpenBooking={(id) => setSelectedBookingId(id)}
                  onOpenAllNotifications={() => setPage('notifications')}
                  onOpenNotificationSettings={() => {
                    setSettingsInitialTab('notifications');
                    setPage('settings');
                  }}
                  onNotificationsChanged={loadOverviewAndSettings}
                  onToast={pushToast}
                />

                {/* Account Menu Dropdown */}
                <div ref={accountMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setAccountMenuOpen((v) => !v)}
                    aria-label="قائمة الحساب"
                    className="glass-icon-orb inline-flex h-9 items-center gap-1.5 rounded-full px-2 text-xs font-semibold text-slate-800 dark:text-white"
                  >
                    <span className="sidebar-active-cinematic flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-white">
                      TG
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400 dark:text-white/60" />
                  </button>

                  <AnimatePresence>
                    {accountMenuOpen && (
                      <motion.div
                        initial={{ opacity: 0, y: -6, scale: 0.97 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -4, scale: 0.97 }}
                        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                        className="glass-popover absolute left-0 z-40 mt-2 w-60 overflow-hidden rounded-[26px] p-1.5"
                      >
                        <div className="border-b border-[var(--border-subtle)] px-3 py-2 text-xs">
                          <div className="font-bold text-slate-950 dark:text-white">حساب المشغل</div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-white/58">
                            Rental Gate: {apiHealthy ? 'متصل' : 'يحتاج مراجعة'}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setAccountMenuOpen(false);
                            updateSettings({
                              general: {
                                ...settings.general,
                                theme: settings.general.theme === 'dark' ? 'light' : 'dark',
                              },
                            });
                          }}
                          className="mt-1 flex w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-right text-xs font-medium text-slate-700 transition-colors hover:bg-black/[0.05] dark:text-white/85 dark:hover:bg-white/[0.08]"
                        >
                          {settings.general.theme === 'dark' ? (
                            <Sun className="h-3.5 w-3.5 text-amber-400" />
                          ) : (
                            <Moon className="h-3.5 w-3.5" />
                          )}
                          <span>{settings.general.theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setAccountMenuOpen(false);
                            setPaletteState({ open: true, mode: 'shortcuts' });
                          }}
                          className="flex w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-right text-xs font-medium text-slate-700 transition-colors hover:bg-black/[0.05] dark:text-white/85 dark:hover:bg-white/[0.08]"
                        >
                          <Keyboard className="h-3.5 w-3.5" />
                          <span>اختصارات لوحة المفاتيح</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setAccountMenuOpen(false);
                            setSettingsInitialTab('appearance');
                            navigateToPage('settings');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-right text-xs font-medium text-slate-700 transition-colors hover:bg-black/[0.05] dark:text-white/85 dark:hover:bg-white/[0.08]"
                        >
                          <Settings className="h-3.5 w-3.5" />
                          <span>إعدادات النظام</span>
                        </button>

                        <div className="my-1 border-t border-[var(--border-subtle)]" />

                        <button
                          type="button"
                          onClick={handleLockSession}
                          className="flex w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-right text-xs font-semibold text-[#df2531] transition-colors hover:bg-[#df2531]/12"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>{authStatus.hasAdminPassword ? 'قفل الجلسة' : 'تعيين كلمة مرور'}</span>
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </header>
          </div>

          {/* Compact Mobile Clocks & Status Sub-bar */}
          <div className="mx-3 mt-2 flex items-center justify-between rounded-full bg-black/[0.04] px-4 py-1.5 text-[11px] xl:hidden dark:bg-white/[0.05]">
            <HeaderClocks tzDisplay={tzDisplay} clockFormat={clockFormat} variant="mobile" />
            <button
              type="button"
              onClick={openIntegrationSettings}
              className={`inline-flex items-center gap-1 font-semibold md:hidden ${
                apiHealthy ? 'text-teal-700 dark:text-[#7EE8D0]' : 'text-[#DF2531]'
              }`}
            >
              <span>{apiHealthy ? 'متصل' : 'غير متصل'}</span>
            </button>
          </div>

          {/* Offline Notice */}
          {!connectionOnline && (
            <div className="mx-5 mt-2 rounded-full bg-[#DF2531]/14 px-5 py-2 text-xs font-medium text-[#DF2531]">
              تعذّر الوصول المؤقت للخادم — تبقى البيانات المعروضة متاحة وجاري إعادة الاتصال تلقائياً.
            </div>
          )}

          {/* Floating Contextual Glass Pill Bar */}
          <div className="spatial-layer-tabs mx-auto w-full max-w-[1440px] px-4 pt-3 sm:px-6">
            <nav
              aria-label="الأقسام التشغيلية السريعة"
              className="glass-pill-dock inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full p-1"
            >
              {(
                [
                  { key: 'home', label: 'نظرة عامة', icon: Home },
                  { key: 'bookings', label: 'الحجوزات', icon: CalendarDays },
                  { key: 'radar', label: 'رادار الحجوزات', icon: Radar },
                  { key: 'live_monitor', label: 'المراقبة الحية', icon: Activity },
                  { key: 'sync', label: 'المزامنة', icon: RefreshCw },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = tab.key !== 'live_monitor' && page === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => handleSidebarClick(tab.key)}
                    className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? 'text-white'
                        : 'text-slate-600 hover:text-slate-950 dark:text-white/65 dark:hover:text-white'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="contextual-tab-pill"
                        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                        className="glass-btn-primary absolute inset-0 -z-10 rounded-full"
                        aria-hidden="true"
                      />
                    )}
                    <Icon className="relative z-10 h-3.5 w-3.5" />
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Active Page Viewport with Fluid Spatial Depth Transitions */}
          <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 pb-24 sm:p-6 lg:pb-8">
            <AnimatePresence mode="wait">
              <motion.div
                key={page}
                initial={{ opacity: 0, y: 12, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.992 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              >
                {page === 'home' && (
                  <CommandCenterView
                    overview={overview}
                    now={now}
                    settings={settings}
                    onNavigateSection={(sec) => {
                      setBookingSection(sec);
                      setPage('bookings');
                    }}
                    onOpenBooking={handleOpenBooking}
                    onOpenIntegration={openIntegrationSettings}
                    onOpenHealth={() => setPage('health')}
                    onOpenSync={() => setPage('sync')}
                    onOpenNotifications={() => setPage('notifications')}
                    onTriggerSyncNow={handleSyncNow}
                    onToast={pushToast}
                    syncingNow={syncingNow}
                  />
                )}

                <Suspense fallback={<RouteFallback />}>
                {page === 'bookings' && (
                  <BookingsView
                    activeSection={bookingSection}
                    onChangeSection={setBookingSection}
                    settings={settings}
                    onOpenBooking={handleOpenBooking}
                    onOpenCustomer={(custId) => {
                      setSelectedCustomerId(custId);
                      setPage('customers');
                    }}
                    onOpenIntegration={openIntegrationSettings}
                    onSyncCompleted={() => {
                      loadOverviewAndSettings();
                      setRefreshTick((t) => t + 1);
                    }}
                    onToast={pushToast}
                    refreshTick={refreshTick}
                  />
                )}

                {page === 'customers' && (
                  <CustomersView
                    selectedCustomerId={selectedCustomerId}
                    onSelectCustomer={setSelectedCustomerId}
                    onOpenBooking={(id) => setSelectedBookingId(id)}
                    settings={settings}
                    onToast={pushToast}
                  />
                )}

                {page === 'calendar' && (
                  <CalendarView
                    settings={settings}
                    onOpenBooking={(id) => setSelectedBookingId(id)}
                    onToast={pushToast}
                    refreshTick={refreshTick}
                  />
                )}

                {page === 'historical_overdue' && (
                  <HistoricalOverdueView
                    settings={settings}
                    now={now}
                    onOpenBooking={handleOpenBooking}
                    onBookingUpdated={() => {
                      loadOverviewAndSettings();
                      setRefreshTick((t) => t + 1);
                    }}
                    onToast={pushToast}
                    refreshTick={refreshTick}
                  />
                )}

                {page === 'radar' && (
                  <RadarView
                    settings={settings}
                    now={now}
                    onOpenBooking={handleOpenBooking}
                    onOpenHistoricalOverdue={() => navigateToPage('historical_overdue')}
                    onToast={pushToast}
                    refreshTick={refreshTick}
                  />
                )}

                {page === 'notifications' && (
                  <NotificationsView
                    settings={settings}
                    onUpdateSettings={updateSettings}
                    onOpenBooking={(id) => setSelectedBookingId(id)}
                    onNotificationsChanged={loadOverviewAndSettings}
                    onToast={pushToast}
                  />
                )}

                {page === 'sync' && (
                  <SyncView
                    settings={settings}
                    onOpenBooking={(id) => setSelectedBookingId(id)}
                    onSyncChanged={() => {
                      loadOverviewAndSettings();
                      setRefreshTick((t) => t + 1);
                    }}
                    onToast={pushToast}
                  />
                )}

                {page === 'health' && (
                  <HealthView
                    settings={settings}
                    onToast={pushToast}
                    onDataRestored={() => {
                      loadOverviewAndSettings();
                      setRefreshTick((t) => t + 1);
                    }}
                  />
                )}

                {page === 'settings' && (
                  <SettingsView
                    key={settingsInitialTab}
                    settings={settings}
                    onUpdateSettings={updateSettings}
                    hasAdminPassword={authStatus.hasAdminPassword}
                    onAuthChanged={() => {
                      checkAuth();
                    }}
                    onIntegrationUpdated={loadOverviewAndSettings}
                    onOpenSyncLogs={() => setPage('sync')}
                    onOpenHealth={() => setPage('health')}
                    onToast={pushToast}
                    initialTab={settingsInitialTab}
                  />
                )}
                </Suspense>
              </motion.div>
            </AnimatePresence>
          </main>
        </div>

      </div>

        {/* Mobile Floating Bottom Glass Navigation Dock */}
        <nav
          aria-label="شريط التنقل السريع للجوال"
          className="glass-popover fixed inset-x-3 bottom-3 z-30 flex items-center justify-around rounded-2xl px-2 py-1.5 lg:hidden"
        >
          {(
            [
              { key: 'home', label: 'القيادة', icon: Home },
              { key: 'bookings', label: 'الحجوزات', icon: CalendarDays },
              { key: 'radar', label: 'الرادار', icon: Radar },
              { key: 'notifications', label: 'التنبيهات', icon: Bell },
              { key: 'live_monitor', label: 'مباشر', icon: Activity },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = item.key !== 'live_monitor' && page === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleSidebarClick(item.key)}
                className={`relative flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 text-[10px] font-semibold transition-colors ${
                  active ? 'text-[#df2531]' : 'text-slate-600 dark:text-white/60'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Global Booking Detail Drawer (lazy-loaded on demand) */}
        {selectedBookingId && (
          <Suspense fallback={null}>
            <BookingDetailDrawer
              bookingId={selectedBookingId}
              initialBooking={selectedBookingPreview}
              onClose={() => {
                setSelectedBookingId(null);
                setSelectedBookingPreview(null);
              }}
              settings={settings}
              onToast={pushToast}
              onOpenCustomer={(custId) => {
                setSelectedCustomerId(custId);
                setPage('customers');
              }}
              onOpenSyncLogs={() => setPage('sync')}
              onBookingUpdated={(updated) => {
                if (updated && updated.id === selectedBookingId) {
                  setSelectedBookingPreview(updated);
                }
                loadOverviewAndSettings();
                setRefreshTick((t) => t + 1);
              }}
            />
          </Suspense>
        )}

        {/* Standalone Live Monitor (lazy-loaded on demand) */}
        {liveMonitorOpen && (
          <Suspense fallback={null}>
            <LiveMonitorModal
              open={liveMonitorOpen}
              onClose={() => setLiveMonitorOpen(false)}
              overview={overview}
              now={now}
              settings={settings}
              connectionOnline={connectionOnline}
              onOpenBooking={(id) => setSelectedBookingId(id)}
              onNavigateSection={(section) => {
                setBookingSection(section);
                setPage('bookings');
              }}
              onRefreshNow={loadOverviewAndSettings}
              onUpdateSettings={updateSettings}
              onToast={pushToast}
            />
          </Suspense>
        )}

        {/* Command Palette & Keyboard Shortcuts */}
        <CommandPalette
          open={paletteState.open}
          mode={paletteState.mode}
          onClose={() => setPaletteState((prev) => ({ ...prev, open: false }))}
          onNavigate={handlePaletteNavigate}
          onOpenBooking={(id) => setSelectedBookingId(id)}
          onOpenLiveMonitor={() => setLiveMonitorOpen(true)}
          onTriggerSync={handleSyncNow}
          onToggleTheme={() =>
            updateSettings({
              general: {
                ...settings.general,
                theme: settings.general.theme === 'dark' ? 'light' : 'dark',
              },
            })
          }
          isDark={settings.general.theme === 'dark'}
        />

        {/* Toast Notifications Stack */}
        {toasts.length > 0 && (
          <div aria-live="polite" className="fixed bottom-5 left-5 z-50 flex max-w-sm flex-col gap-2">
            {toasts.map((t) => (
              <div
                key={t.id}
                className={`rounded-xl border px-4 py-3 text-xs font-medium shadow-xl ${
                  t.tone === 'error'
                    ? 'border-[#df2531]/40 bg-white text-[#df2531] dark:bg-[#141418]'
                    : t.tone === 'success'
                      ? 'border-emerald-500/40 bg-white text-emerald-700 dark:bg-[#141418] dark:text-emerald-400'
                      : 'border-zinc-200 bg-white text-zinc-900 dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-100'
                }`}
              >
                {t.message}
              </div>
            ))}
          </div>
        )}
    </MotionConfig>
  );
}
