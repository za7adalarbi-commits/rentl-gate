import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  CheckCircle2,
  Clock,
  Database,
  Eye,
  EyeOff,
  GripHorizontal,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  PhoneCall,
  PictureInPicture2,
  Play,
  Radar,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { Booking, BookingSectionKey, DashboardMetrics, SystemSettings } from '../types';
import { apiRequest } from '../lib/api';
import { formatCallNumber } from '../lib/phone';
import {
  buildLiveActivityStream,
  classifyRadarBlips,
  computeChangedMetricKeys,
  getRadarRingLabels,
  spreadRadarBlips,
  type LiveActivityEvent,
} from '../lib/radar';
import {
  formatCountdownClock,
  formatDualZonedTimes,
  formatZonedClock,
  formatZonedDateTime,
} from '../lib/time';
import type { OverviewPayload } from './CommandCenterView';
import { FluidRadarInstrument } from './FluidRadarInstrument';

interface LiveMonitorModalProps {
  open: boolean;
  onClose: () => void;
  overview: OverviewPayload | null;
  now: Date;
  settings: SystemSettings;
  connectionOnline: boolean;
  onOpenBooking: (bookingId: string) => void;
  onNavigateSection?: (section: BookingSectionKey) => void;
  onRefreshNow: () => void;
  onUpdateSettings?: (partial: Partial<SystemSettings>) => Promise<void>;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

interface DocumentPiPWindowLike {
  requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window>;
}

const DEFAULT_MONITOR_CARDS = [
  'overdue',
  'created',
  'todayPickups',
  'todayDropoffs',
  'pending',
  'autoExtended',
  'upcoming',
  'extensions',
  'alerts',
  'systemStatus',
];

const CARD_LABELS: Record<string, string> = {
  overdue: 'المتأخرة',
  created: 'الجديدة',
  todayPickups: 'استلام اليوم',
  todayDropoffs: 'تسليم اليوم',
  pending: 'المعلقة',
  autoExtended: 'الممددة',
  upcoming: 'أقرب المواعيد',
  extensions: 'سجل النشاط',
  alerts: 'التنبيهات',
  systemStatus: 'حالة النظام',
};

const KPI_SECTION_MAP: Record<string, BookingSectionKey> = {
  overdue: 'overdue',
  created: 'created',
  todayPickups: 'awaiting_pickup',
  todayDropoffs: 'overdue_dropoff',
  pending: 'pending',
  autoExtended: 'auto_extended',
};

function getActivityMeta(kind: LiveActivityEvent['kind']) {
  switch (kind) {
    case 'return_overdue':
      return { Icon: AlertTriangle, colorClass: 'text-[#DF2531]', dotClass: 'bg-[#DF2531]' };
    case 'sync_issue':
      return { Icon: WifiOff, colorClass: 'text-[#DF2531]', dotClass: 'bg-[#DF2531]' };
    case 'pickup_approaching':
      return { Icon: ArrowDownLeft, colorClass: 'text-[#E3FBB0]', dotClass: 'bg-[#E3FBB0]' };
    case 'return_approaching':
      return { Icon: ArrowUpRight, colorClass: 'text-[#3CC4B4]', dotClass: 'bg-[#3CC4B4]' };
    case 'extension_confirmed':
      return { Icon: Clock, colorClass: 'text-[#E3FBB0]', dotClass: 'bg-[#E3FBB0]' };
    case 'new_booking':
      return { Icon: Sparkles, colorClass: 'text-[#7EE8D0]', dotClass: 'bg-[#7EE8D0]' };
    case 'sync_recovered':
      return { Icon: CheckCircle2, colorClass: 'text-[#7EE8D0]', dotClass: 'bg-[#7EE8D0]' };
    case 'status_changed':
    default:
      return { Icon: Activity, colorClass: 'text-[#3CC4B4]', dotClass: 'bg-[#3CC4B4]' };
  }
}

export function LiveMonitorModal({
  open,
  onClose,
  overview,
  now,
  settings,
  connectionOnline,
  onOpenBooking,
  onNavigateSection,
  onRefreshNow,
  onUpdateSettings,
  onToast,
}: LiveMonitorModalProps) {
  const [pipActive, setPipActive] = useState(false);
  const [miniPipOpen, setMiniPipOpen] = useState(false);
  const [displayPaused, setDisplayPaused] = useState(false);
  const [frozenNow, setFrozenNow] = useState<Date>(now);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showCustomize, setShowCustomize] = useState(false);
  const [radarBookings, setRadarBookings] = useState<Booking[]>([]);
  const [radarSelectedId, setRadarSelectedId] = useState<string | null>(null);
  const [radarHoveredId, setRadarHoveredId] = useState<string | null>(null);
  const [changedMetrics, setChangedMetrics] = useState<Set<keyof DashboardMetrics>>(new Set());
  const prevMetricsRef = useRef<DashboardMetrics | null>(null);

  const [pipMinimized, setPipMinimized] = useState(false);
  const [pipCompact, setPipCompact] = useState<boolean>(() => {
    try {
      return JSON.parse(localStorage.getItem('topgun.pip.state.v1') ?? '{}').compact === true;
    } catch {
      return false;
    }
  });
  const [pipPos, setPipPos] = useState<{ x: number; y: number } | null>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('topgun.pip.state.v1') ?? '{}');
      if (typeof saved.x === 'number' && typeof saved.y === 'number') {
        return { x: saved.x, y: saved.y };
      }
    } catch {
      // ignore
    }
    return null;
  });
  const pipRef = useRef<HTMLElement | null>(null);
  const latestPipPosRef = useRef<{ x: number; y: number } | null>(pipPos);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const clockFormat = settings.schedule.clockFormat ?? '12h';
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const reduceMotion = settings.general.reduceMotion;
  const monitorCfg = settings.monitor ?? {
    visibleCards: DEFAULT_MONITOR_CARDS,
    cardOrder: DEFAULT_MONITOR_CARDS,
    cardSize: 'normal' as const,
    upcomingCount: 6,
    radarRangeHours: 24,
    radarSpeed: 'normal' as const,
    radarEffectsEnabled: true,
  };

  // Fetch actual bookings for the integrated centerpiece radar
  const loadRadarBookings = useCallback(async () => {
    try {
      const data = await apiRequest<{ items: Booking[] }>(
        '/api/bookings?section=all&page=1&pageSize=200',
      );
      setRadarBookings(data.items);
    } catch {
      // keep last known real bookings without fabricating any
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    loadRadarBookings();
  }, [open, overview?.serverTimeUtc, loadRadarBookings]);

  // Detect real counter changes — only flash changed counters, never unchanged ones
  useEffect(() => {
    const next = overview?.metrics ?? null;
    if (!next) return;
    if (prevMetricsRef.current) {
      const diff = computeChangedMetricKeys(prevMetricsRef.current, next);
      if (diff.size > 0) {
        setChangedMetrics(diff);
        const timer = window.setTimeout(() => setChangedMetrics(new Set()), 1100);
        prevMetricsRef.current = next;
        return () => window.clearTimeout(timer);
      }
    }
    prevMetricsRef.current = next;
  }, [overview?.metrics]);

  useEffect(() => {
    if (!displayPaused) {
      setFrozenNow(now);
    }
  }, [now, displayPaused]);

  useEffect(() => {
    if (!open) {
      setPipActive(false);
      setShowCustomize(false);
      setRadarSelectedId(null);
      setRadarHoveredId(null);
    }
  }, [open]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const persistPip = (pos: { x: number; y: number } | null, compact: boolean) => {
    try {
      localStorage.setItem('topgun.pip.state.v1', JSON.stringify({ x: pos?.x, y: pos?.y, compact }));
    } catch {
      // ignore storage failure
    }
  };

  const clampPipPos = (x: number, y: number) => {
    const el = pipRef.current;
    const width = el?.offsetWidth ?? (pipCompact ? 270 : 348);
    const height = el?.offsetHeight ?? (pipMinimized ? 48 : 340);
    const maxX = Math.max(8, window.innerWidth - width - 8);
    const maxY = Math.max(8, window.innerHeight - height - 8);
    return {
      x: Math.min(Math.max(8, x), maxX),
      y: Math.min(Math.max(8, y), maxY),
    };
  };

  const handlePipPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    const el = pipRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePipPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const next = clampPipPos(
      dragRef.current.origX + (e.clientX - dragRef.current.startX),
      dragRef.current.origY + (e.clientY - dragRef.current.startY),
    );
    latestPipPosRef.current = next;
    setPipPos(next);
  };

  const handlePipPointerUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (latestPipPosRef.current) persistPip(latestPipPosRef.current, pipCompact);
  };

  const resetPipPosition = () => {
    latestPipPosRef.current = null;
    setPipPos(null);
    persistPip(null, pipCompact);
  };

  const effectiveNow = displayPaused ? frozenNow : now;
  const riyadh = formatZonedClock(effectiveNow, 'Asia/Riyadh', 'en-GB', clockFormat);
  const cairo = formatZonedClock(effectiveNow, 'Africa/Cairo', 'en-GB', clockFormat);

  const [radarItemsVisible, setRadarItemsVisible] = useState<boolean>(() => {
    try {
      if (typeof window === 'undefined') return true;
      return window.localStorage.getItem('topgun.radar.itemsVisible.v1') !== 'false';
    } catch {
      return true;
    }
  });

  const toggleRadarItemsVisible = useCallback(() => {
    setRadarItemsVisible((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('topgun.radar.itemsVisible.v1', String(next));
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  }, []);

  const primaryTz = settings.schedule.primaryTimezone || 'Asia/Riyadh';
  const radarBlips = useMemo(
    () =>
      spreadRadarBlips(
        classifyRadarBlips(radarBookings, effectiveNow, {
          rangeHours: monitorCfg.radarRangeHours || 24,
          timeZone: primaryTz,
          excludeHistoricalOverdue: true,
        }),
      ),
    [radarBookings, effectiveNow, monitorCfg.radarRangeHours, primaryTz],
  );

  const activityStream = useMemo(
    () => buildLiveActivityStream(overview, 10),
    [overview],
  );

  const selectedRadarBlip = useMemo(
    () => radarBlips.find((b) => b.id === (radarHoveredId ?? radarSelectedId)) ?? null,
    [radarBlips, radarHoveredId, radarSelectedId],
  );

  const nearestPickup = (overview?.upcomingSchedules ?? []).find((s) => s.type === 'pickup') ?? null;
  const nearestDropoff = (overview?.upcomingSchedules ?? []).find((s) => s.type === 'dropoff') ?? null;
  const criticalCount = (overview?.priorityQueue ?? []).filter((q) => q.tier <= 2).length;

  const getPiP = (): DocumentPiPWindowLike | undefined =>
    typeof window !== 'undefined'
      ? (window as unknown as { documentPictureInPicture?: DocumentPiPWindowLike })
          .documentPictureInPicture
      : undefined;
  const pipSupported = Boolean(getPiP());

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      onToast('المتصفح قيّد وضع ملء الشاشة التلقائي.', 'info');
    }
  };

  const launchDocumentPiP = async () => {
    const pipApi = getPiP();
    if (!pipApi) {
      setMiniPipOpen(true);
      onClose();
      onToast('تم فتح نافذة المراقبة المصغرة (بديل PiP داخل التطبيق).', 'info');
      return;
    }
    try {
      const pipWin = await pipApi.requestWindow({ width: 460, height: 620 });
      setPipActive(true);
      pipWin.document.documentElement.dir = 'rtl';
      pipWin.document.documentElement.lang = 'ar';
      pipWin.document.title = 'TOP GUN — شاشة المراقبة المصغرة';

      const style = pipWin.document.createElement('style');
      style.textContent = `
        body { margin: 0; font-family: system-ui, sans-serif; background: radial-gradient(ellipse at 90% -10%, rgba(223,37,49,0.22), transparent 55%), #08090d; color: #f5f5f5; padding: 16px; }
        .hdr { display: flex; justify-content: space-between; align-items: center; gap: 8px; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 10px; margin-bottom: 12px; }
        .brand { font-weight: 800; color: #df2531; letter-spacing: 0.06em; font-size: 13px; }
        .actions { display: flex; gap: 6px; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 10px; }
        .box { background: rgba(255,255,255,0.055); border: 1px solid rgba(255,255,255,0.12); border-radius: 18px; padding: 10px 12px; margin-bottom: 10px; }
        .urgent { border-color: rgba(223,37,49,0.45); background: linear-gradient(135deg, rgba(223,37,49,0.16), rgba(223,37,49,0.05)); }
        .mono { font-family: ui-monospace, monospace; font-variant-numeric: tabular-nums; font-weight: 700; font-size: 16px; direction: ltr; display: inline-block; }
        .lbl { font-size: 10px; color: rgba(255,255,255,0.62); margin-bottom: 3px; }
        .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid rgba(255,255,255,0.07); font-size: 12px; cursor: pointer; }
        .row:last-child { border-bottom: none; }
        .btn { background: rgba(255,255,255,0.07); color: #f5f5f5; border: 1px solid rgba(255,255,255,0.12); border-radius: 999px; padding: 5px 10px; font-size: 10px; cursor: pointer; }
      `;
      pipWin.document.head.appendChild(style);

      const container = pipWin.document.createElement('div');
      pipWin.document.body.appendChild(container);
      let pipPaused = false;

      const renderPiP = () => {
        const current = new Date();
        const r = formatZonedClock(current, 'Asia/Riyadh', 'en-GB', clockFormat);
        const c = formatZonedClock(current, 'Africa/Cairo', 'en-GB', clockFormat);
        container.textContent = '';

        const hdr = pipWin.document.createElement('div');
        hdr.className = 'hdr';
        const br = pipWin.document.createElement('span');
        br.className = 'brand';
        br.textContent = 'TOP GUN';
        const acts = pipWin.document.createElement('div');
        acts.className = 'actions';
        const refreshBtn = pipWin.document.createElement('button');
        refreshBtn.className = 'btn';
        refreshBtn.textContent = 'تحديث';
        refreshBtn.onclick = () => {
          onRefreshNow();
          renderPiP();
        };
        const pauseBtn = pipWin.document.createElement('button');
        pauseBtn.className = 'btn';
        pauseBtn.textContent = pipPaused ? 'استئناف' : 'إيقاف';
        pauseBtn.onclick = () => {
          pipPaused = !pipPaused;
          renderPiP();
        };
        const closeBtn = pipWin.document.createElement('button');
        closeBtn.className = 'btn';
        closeBtn.textContent = 'إغلاق';
        closeBtn.onclick = () => pipWin.close();
        acts.append(refreshBtn, pauseBtn, closeBtn);
        hdr.append(br, acts);
        container.appendChild(hdr);

        const clocks = pipWin.document.createElement('div');
        clocks.className = 'grid';
        [
          { name: 'Riyadh', val: r.time },
          { name: 'Cairo', val: c.time },
        ].forEach((cl) => {
          const b = pipWin.document.createElement('div');
          b.className = 'box';
          b.style.marginBottom = '0';
          const l = pipWin.document.createElement('div');
          l.className = 'lbl';
          l.textContent = cl.name;
          const v = pipWin.document.createElement('div');
          v.className = 'mono';
          v.textContent = cl.val;
          b.append(l, v);
          clocks.appendChild(b);
        });
        container.appendChild(clocks);

        const stats = pipWin.document.createElement('div');
        stats.className = 'grid';
        [
          { label: 'متأخرة', value: overview?.metrics.overdue ?? 0, urgent: (overview?.metrics.overdue ?? 0) > 0 },
          { label: 'نشطة', value: overview?.metrics.active ?? 0, urgent: false },
        ].forEach((st) => {
          const b = pipWin.document.createElement('div');
          b.className = st.urgent ? 'box urgent' : 'box';
          b.style.marginBottom = '0';
          const l = pipWin.document.createElement('div');
          l.className = 'lbl';
          l.textContent = st.label;
          const v = pipWin.document.createElement('div');
          v.className = 'mono';
          v.style.color = st.urgent ? '#df2531' : '#7ee8d0';
          v.textContent = String(st.value);
          b.append(l, v);
          stats.appendChild(b);
        });
        container.appendChild(stats);

        const nextBox = pipWin.document.createElement('div');
        nextBox.className = 'box';
        const nextLbl = pipWin.document.createElement('div');
        nextLbl.className = 'lbl';
        nextLbl.textContent = 'أقرب استلام / تسليم';
        nextBox.appendChild(nextLbl);
        [
          { tag: 'استلام', item: nearestPickup },
          { tag: 'تسليم', item: nearestDropoff },
        ].forEach(({ tag, item }) => {
          const row = pipWin.document.createElement('div');
          row.className = 'row';
          if (item) {
            row.onclick = () => {
              onOpenBooking(item.bookingId);
              window.focus();
            };
          }
          const left = pipWin.document.createElement('span');
          left.textContent = item ? `${tag}: #${item.bookingNumber} · ${item.customerName}` : `${tag}: لا يوجد`;
          const right = pipWin.document.createElement('span');
          right.className = 'mono';
          right.style.fontSize = '12px';
          if (item) {
            const delta = new Date(item.scheduledAt).getTime() - current.getTime();
            right.style.color = delta < 0 ? '#df2531' : '#7ee8d0';
            right.textContent = formatCountdownClock(delta);
          } else {
            right.textContent = '—';
          }
          row.append(left, right);
          nextBox.appendChild(row);
        });
        container.appendChild(nextBox);
      };

      renderPiP();
      const interval = pipWin.setInterval(() => {
        if (!pipPaused) renderPiP();
      }, 1000);
      pipWin.addEventListener('pagehide', () => {
        pipWin.clearInterval(interval);
        setPipActive(false);
      });
    } catch {
      setMiniPipOpen(true);
      onClose();
      onToast('تم فتح نافذة المراقبة المصغرة داخل التطبيق.', 'info');
    }
  };

  const toggleCardVisibility = (cardKey: string) => {
    if (!onUpdateSettings) return;
    const isVisible = monitorCfg.visibleCards.includes(cardKey);
    const nextVisible = isVisible
      ? monitorCfg.visibleCards.filter((k) => k !== cardKey)
      : [...monitorCfg.visibleCards, cardKey];
    onUpdateSettings({ monitor: { ...monitorCfg, visibleCards: nextVisible } });
  };

  const moveKpiOrder = (key: string, dir: -1 | 1) => {
    if (!onUpdateSettings) return;
    const baseOrder = [
      ...monitorCfg.cardOrder.filter((k) => Boolean(KPI_SECTION_MAP[k])),
      ...Object.keys(KPI_SECTION_MAP).filter((k) => !monitorCfg.cardOrder.includes(k)),
    ];
    const idx = baseOrder.indexOf(key);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= baseOrder.length) return;
    const next = [...baseOrder];
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    const nonKpi = DEFAULT_MONITOR_CARDS.filter((k) => !KPI_SECTION_MAP[k]);
    onUpdateSettings({ monitor: { ...monitorCfg, cardOrder: [...next, ...nonKpi] } });
  };

  const visibleSet = new Set(monitorCfg.visibleCards);
  const kpiPillMeta: Record<
    string,
    { label: string; value: number; metricKey: keyof DashboardMetrics; tone: 'critical' | 'mint' | 'teal' | 'lime' }
  > = {
    overdue: {
      label: 'متأخرة',
      value: overview?.metrics.overdue ?? 0,
      metricKey: 'overdue',
      tone: 'critical',
    },
    todayPickups: {
      label: 'استلام اليوم',
      value: overview?.metrics.todayPickups ?? 0,
      metricKey: 'todayPickups',
      tone: 'mint',
    },
    todayDropoffs: {
      label: 'تسليم اليوم',
      value: overview?.metrics.todayDropoffs ?? 0,
      metricKey: 'todayDropoffs',
      tone: 'teal',
    },
    pending: {
      label: 'معلقة',
      value: overview?.metrics.pending ?? 0,
      metricKey: 'pending',
      tone: 'lime',
    },
    created: {
      label: 'جديدة',
      value: overview?.metrics.created ?? 0,
      metricKey: 'created',
      tone: 'mint',
    },
    autoExtended: {
      label: 'ممددة',
      value: overview?.metrics.autoExtended ?? 0,
      metricKey: 'autoExtended',
      tone: 'lime',
    },
  };

  const orderedKpis = [
    ...monitorCfg.cardOrder.filter((k) => Boolean(kpiPillMeta[k])),
    ...Object.keys(kpiPillMeta).filter((k) => !monitorCfg.cardOrder.includes(k)),
  ].filter((k) => visibleSet.has(k));

  const renderFloatingFallbackPiP = () => {
    if (!miniPipOpen) return null;
    const positionStyle = pipPos
      ? { left: `${pipPos.x}px`, top: `${pipPos.y}px`, bottom: 'auto' as const, right: 'auto' as const }
      : { bottom: '18px', left: '18px' };

    return (
      <aside
        ref={pipRef}
        aria-label="نافذة المراقبة العائمة القابلة للسحب"
        style={positionStyle}
        className={`glass-fluid-surface fixed z-50 select-none overflow-hidden rounded-[30px] text-white transition-[width] duration-200 ${
          pipCompact ? 'w-[270px]' : 'w-[340px]'
        } max-w-[calc(100vw-1.5rem)]`}
      >
        <div
          onPointerDown={handlePipPointerDown}
          onPointerMove={handlePipPointerMove}
          onPointerUp={handlePipPointerUp}
          onPointerCancel={handlePipPointerUp}
          className="flex cursor-grab items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5 active:cursor-grabbing"
          style={{ touchAction: 'none' }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-white/45" />
            <span dir="ltr" className="truncate font-display text-[11px] font-extrabold tracking-wide text-[#DF2531]">
              TOP GUN · LIVE
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={resetPipPosition}
              aria-label="إعادة موضع النافذة"
              className="rounded-full p-1 text-white/60 hover:bg-white/10 hover:text-white"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !pipCompact;
                setPipCompact(next);
                persistPip(pipPos, next);
              }}
              aria-label={pipCompact ? 'توسيع العرض' : 'عرض مصغر'}
              className="rounded-full p-1 text-white/60 hover:bg-white/10 hover:text-white"
            >
              {pipCompact ? <Maximize2 className="h-3 w-3" /> : <Minimize2 className="h-3 w-3" />}
            </button>
            <button
              type="button"
              onClick={() => setPipMinimized((v) => !v)}
              aria-label={pipMinimized ? 'استعادة النافذة' : 'تصغير النافذة'}
              className="rounded-full p-1 text-white/60 hover:bg-white/10 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setMiniPipOpen(false)}
              aria-label="إغلاق النافذة العائمة"
              className="rounded-full p-1 text-white/60 hover:bg-[#DF2531]/20 hover:text-[#DF2531]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {!pipMinimized && (
          <div className="space-y-3 p-4">
            <div className="flex items-center justify-around text-center">
              <div>
                <div className="text-[10px] text-white/55">Riyadh</div>
                <div dir="ltr" className="font-mono text-xs font-bold text-white tabular-nums">
                  {riyadh.time}
                </div>
              </div>
              <div className="h-6 w-px bg-white/10" />
              <div>
                <div className="text-[10px] text-white/55">Cairo</div>
                <div dir="ltr" className="font-mono text-xs font-bold text-white tabular-nums">
                  {cairo.time}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-center text-[11px]">
              <button
                type="button"
                onClick={() => onNavigateSection?.('overdue')}
                className="flex-1 rounded-full bg-[#DF2531]/16 py-2 transition-colors hover:bg-[#DF2531]/24"
              >
                <span className="block text-[9.5px] text-white/75">متأخرة</span>
                <span className="font-mono text-sm font-extrabold text-[#DF2531] tabular-nums">
                  {overview?.metrics.overdue ?? 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onNavigateSection?.('pending')}
                className="glass-metric-capsule flex-1 rounded-full py-2"
              >
                <span className="block text-[9.5px] text-white/65">معلقة</span>
                <span className="font-mono text-sm font-extrabold text-[#E3FBB0] tabular-nums">
                  {overview?.metrics.pending ?? 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onNavigateSection?.('today')}
                className="glass-metric-capsule flex-1 rounded-full py-2"
              >
                <span className="block text-[9.5px] text-white/65">نشطة</span>
                <span className="font-mono text-sm font-extrabold text-[#7EE8D0] tabular-nums">
                  {overview?.metrics.active ?? 0}
                </span>
              </button>
            </div>

            {!pipCompact && (
              <div className="divide-y divide-white/[0.08] text-[11px]">
                {[
                  { label: 'استلام قادم', item: nearestPickup },
                  { label: 'تسليم قادم', item: nearestDropoff },
                ].map(({ label, item }) => (
                  <button
                    key={label}
                    type="button"
                    disabled={!item}
                    onClick={() => item && onOpenBooking(item.bookingId)}
                    className="flex w-full items-center justify-between gap-2 py-2 text-right transition-colors hover:text-[#7EE8D0] disabled:opacity-50"
                  >
                    <span className="truncate text-white/85">
                      {label}: {item ? `#${item.bookingNumber}` : 'لا يوجد'}
                    </span>
                    {item && (
                      <span
                        dir="ltr"
                        className={`shrink-0 font-mono font-bold tabular-nums ${
                          new Date(item.scheduledAt).getTime() - effectiveNow.getTime() < 0
                            ? 'text-[#DF2531]'
                            : 'text-[#7EE8D0]'
                        }`}
                      >
                        {formatCountdownClock(new Date(item.scheduledAt).getTime() - effectiveNow.getTime())}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>
    );
  };

  if (!open) return renderFloatingFallbackPiP();

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#08090D] text-white"
        style={{
          backgroundImage:
            criticalCount > 0
              ? 'radial-gradient(ellipse 60% 42% at 50% 46%, rgba(223,37,49,0.16), transparent 62%), radial-gradient(ellipse 46% 36% at 10% 88%, rgba(60,196,180,0.11), transparent 60%), radial-gradient(ellipse 42% 32% at 90% 10%, rgba(126,232,208,0.08), transparent 60%)'
              : 'radial-gradient(ellipse 58% 44% at 50% 46%, rgba(60,196,180,0.13), transparent 64%), radial-gradient(ellipse 44% 32% at 88% 12%, rgba(223,37,49,0.09), transparent 60%)',
        }}
        role="dialog"
        aria-modal="true"
        aria-label="شاشة المراقبة الحية TOP GUN"
      >
        {/* TOP LAYER — Slim Floating Operational Overview Header */}
        <header className="relative z-20 mx-auto w-full max-w-[1480px] px-4 pt-4 sm:px-6">
          <div className="glass-topbar-floating flex flex-wrap items-center justify-between gap-3 rounded-[28px] px-4 py-2.5 sm:rounded-full sm:px-5">
            {/* Title & Live Status */}
            <div className="flex min-w-0 items-center gap-3">
              <span className="sidebar-active-cinematic flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
                <Activity className="h-4 w-4 text-white" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="truncate font-display text-sm font-extrabold text-white sm:text-base">
                    مركز المراقبة الحية
                  </h1>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap ${
                      displayPaused
                        ? 'text-amber-300'
                        : connectionOnline
                          ? 'text-[#7EE8D0]'
                          : 'text-[#DF2531]'
                    }`}
                  >
                    {connectionOnline ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                    <span>{displayPaused ? 'متوقف مؤقتاً' : connectionOnline ? 'مباشر' : 'يعيد الاتصال'}</span>
                  </span>
                </div>
              </div>
            </div>

            {/* Dual Compact Clocks */}
            <div className="hidden items-center gap-3 rounded-full bg-white/[0.045] px-4 py-1.5 text-xs md:flex">
              {(tzDisplay === 'both' || tzDisplay === 'riyadh') && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-[10.5px] text-white/55">الرياض</span>
                  <span dir="ltr" className="font-mono font-bold text-white tabular-nums">
                    {riyadh.time}
                  </span>
                </span>
              )}
              {tzDisplay === 'both' && <span className="h-3 w-px bg-white/14" />}
              {(tzDisplay === 'both' || tzDisplay === 'cairo') && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-[10.5px] text-white/55">القاهرة</span>
                  <span dir="ltr" className="font-mono font-bold text-white tabular-nums">
                    {cairo.time}
                  </span>
                </span>
              )}
            </div>

            {/* Compact Control Orbs */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDisplayPaused((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
                  displayPaused
                    ? 'bg-amber-400/20 text-amber-300'
                    : 'glass-icon-orb text-white/88'
                }`}
              >
                {displayPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{displayPaused ? 'استئناف' : 'إيقاف العرض'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowCustomize((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
                  showCustomize ? 'bg-white/16 text-white' : 'glass-icon-orb text-white/85'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">تخصيص</span>
              </button>

              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة'}
                className="glass-icon-orb flex h-8 w-8 items-center justify-center rounded-full text-white/82"
              >
                {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              </button>

              <button
                type="button"
                onClick={launchDocumentPiP}
                aria-label={pipSupported ? 'نافذة عائمة PiP' : 'نافذة مصغرة PiP'}
                title={pipActive ? 'النافذة العائمة نشطة' : 'فتح نافذة عائمة مصغرة'}
                className="glass-icon-orb flex h-8 w-8 items-center justify-center rounded-full text-[#DF2531]"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => {
                  onRefreshNow();
                  loadRadarBookings();
                }}
                aria-label="تحديث البيانات الآن"
                className="glass-icon-orb flex h-8 w-8 items-center justify-center rounded-full text-white/82"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={onClose}
                aria-label="إغلاق شاشة المراقبة"
                className="glass-icon-orb flex h-8 w-8 items-center justify-center rounded-full text-white/82 hover:text-[#DF2531]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Integrated Metric Ribbon (Replaces Disconnected KPI Cards) */}
          <div className="mt-3 flex items-center gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigateSection?.('all');
              }}
              className={`glass-metric-capsule inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-xs whitespace-nowrap ${
                changedMetrics.has('active') ? 'metric-flash' : ''
              }`}
            >
              <span className="h-2 w-2 rounded-full bg-[#7EE8D0]" aria-hidden="true" />
              <span className="text-white/68">حجوزات نشطة</span>
              <span className="font-mono text-sm font-extrabold text-white tabular-nums">
                {overview?.metrics.active ?? 0}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigateSection?.('overdue');
              }}
              className={`inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-xs whitespace-nowrap transition-colors ${
                criticalCount > 0
                  ? 'border border-[#DF2531]/42 bg-[#DF2531]/16 text-white hover:bg-[#DF2531]/24'
                  : 'glass-metric-capsule text-white/80'
              } ${changedMetrics.has('overdue') ? 'metric-flash' : ''}`}
            >
              <AlertTriangle className={`h-3.5 w-3.5 ${criticalCount > 0 ? 'text-[#DF2531]' : 'text-[#7EE8D0]'}`} />
              <span>تنبيهات حرجة</span>
              <span className={`font-mono text-sm font-extrabold tabular-nums ${criticalCount > 0 ? 'text-[#DF2531]' : 'text-white'}`}>
                {criticalCount}
              </span>
            </button>

            {orderedKpis.map((key) => {
              const meta = kpiPillMeta[key];
              const isUrgent = meta.tone === 'critical' && meta.value > 0;
              const toneColor =
                isUrgent
                  ? 'text-[#DF2531]'
                  : meta.tone === 'lime'
                    ? 'text-[#E3FBB0]'
                    : meta.tone === 'teal'
                      ? 'text-[#3CC4B4]'
                      : 'text-[#7EE8D0]';
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    const section = KPI_SECTION_MAP[key];
                    if (section && onNavigateSection) {
                      onClose();
                      onNavigateSection(section);
                    }
                  }}
                  className={`glass-metric-capsule inline-flex shrink-0 items-center gap-2 rounded-full px-3.5 py-2 text-xs whitespace-nowrap ${
                    changedMetrics.has(meta.metricKey) ? 'metric-flash' : ''
                  }`}
                >
                  <span className="text-white/65">{meta.label}</span>
                  <span className={`font-mono text-sm font-extrabold tabular-nums ${toneColor}`}>
                    {meta.value}
                  </span>
                </button>
              );
            })}
          </div>
        </header>

        {/* Inline Fluid Customization Drawer */}
        <AnimatePresence>
          {showCustomize && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="relative z-20 mx-auto mt-2 w-full max-w-[1480px] px-4 sm:px-6"
            >
              <div className="glass-fluid-surface rounded-[28px] px-5 py-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-bold text-white/90">العناصر الظاهرة:</span>
                    {DEFAULT_MONITOR_CARDS.map((key) => (
                      <label key={key} className="inline-flex cursor-pointer items-center gap-1.5 text-white/75 hover:text-white">
                        <input
                          type="checkbox"
                          checked={visibleSet.has(key)}
                          onChange={() => toggleCardVisibility(key)}
                          className="accent-[#DF2531]"
                        />
                        <span>{CARD_LABELS[key]}</span>
                      </label>
                    ))}
                  </div>
                  {onUpdateSettings && (
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-white/55">معدل التحديث:</span>
                      {[5, 10, 30, 60].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() =>
                            onUpdateSettings({
                              notifications: { ...settings.notifications, refreshIntervalSeconds: sec },
                            })
                          }
                          className={`rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                            settings.notifications.refreshIntervalSeconds === sec
                              ? 'bg-[#DF2531] text-white'
                              : 'bg-white/[0.06] text-white/75 hover:bg-white/[0.12]'
                          }`}
                        >
                          {sec}ث
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {onUpdateSettings && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/[0.08] pt-2.5">
                    <span className="font-bold text-white/60">ترتيب المؤشرات:</span>
                    {orderedKpis.map((key, idx) => (
                      <div
                        key={key}
                        className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2.5 py-1"
                      >
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveKpiOrder(key, -1)}
                          aria-label={`تحريك ${CARD_LABELS[key]} يميناً`}
                          className="text-white/55 hover:text-white disabled:opacity-30"
                        >
                          <ArrowRight className="h-3 w-3" />
                        </button>
                        <span className="text-white/88">{CARD_LABELS[key]}</span>
                        <button
                          type="button"
                          disabled={idx === orderedKpis.length - 1}
                          onClick={() => moveKpiOrder(key, 1)}
                          aria-label={`تحريك ${CARD_LABELS[key]} يساراً`}
                          className="text-white/55 hover:text-white disabled:opacity-30"
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* CENTER & SECONDARY LAYERS — Spatial Fluid Command Viewport */}
        <div className="relative z-10 flex min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="mx-auto grid w-full max-w-[1480px] grid-cols-1 items-start gap-6 lg:grid-cols-12 lg:items-center">
            {/* Side Panel A: Upcoming Pickups & Returns Stream */}
            {visibleSet.has('upcoming') && (
              <section
                aria-label="أقرب المواعيد"
                className="glass-fluid-surface order-2 rounded-[36px] p-5 lg:order-1 lg:col-span-4 xl:col-span-3"
              >
                <div className="mb-3 flex items-center justify-between gap-2 px-1">
                  <h2 className="flex items-center gap-2 text-xs font-bold text-white">
                    <Clock className="h-3.5 w-3.5 text-[#3CC4B4]" />
                    <span>أقرب {monitorCfg.upcomingCount} مواعيد</span>
                  </h2>
                  <span className="font-mono text-[10.5px] text-white/50 tabular-nums">
                    {(overview?.upcomingSchedules ?? []).length}
                  </span>
                </div>

                <div className="max-h-[420px] divide-y divide-white/[0.08] overflow-y-auto pl-1">
                  {(overview?.upcomingSchedules ?? []).length === 0 ? (
                    <p className="py-8 text-center text-xs text-white/50">لا توجد مواعيد قادمة حالياً.</p>
                  ) : (
                    (overview?.upcomingSchedules ?? []).slice(0, monitorCfg.upcomingCount).map((item) => {
                      const delta = new Date(item.scheduledAt).getTime() - effectiveNow.getTime();
                      const overdue = delta < 0;
                      const call = formatCallNumber(item.customerPhone, settings.calling);
                      const dual = formatDualZonedTimes(item.scheduledAt, tzDisplay, clockFormat);
                      return (
                        <div key={`${item.bookingId}-${item.type}`} className="py-3 first:pt-1">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenBooking(item.bookingId);
                              }}
                              className="min-w-0 text-right"
                            >
                              <div className="flex items-center gap-1.5 text-[10.5px]">
                                <span
                                  className={
                                    overdue
                                      ? 'font-bold text-[#DF2531]'
                                      : item.type === 'pickup'
                                        ? 'font-bold text-[#E3FBB0]'
                                        : 'font-bold text-[#3CC4B4]'
                                  }
                                >
                                  {item.type === 'pickup' ? 'استلام' : 'تسليم'}
                                </span>
                                <span className="text-white/25">·</span>
                                <span dir="ltr" className="font-mono font-bold text-white/90">
                                  #{item.bookingNumber}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate text-xs font-semibold text-white">
                                {item.customerName}
                              </div>
                            </button>

                            <span
                              dir="ltr"
                              className={`shrink-0 font-mono text-xs font-extrabold tabular-nums ${
                                overdue ? 'text-[#DF2531]' : 'text-[#7EE8D0]'
                              }`}
                            >
                              {formatCountdownClock(delta)}
                            </span>
                          </div>

                          <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-white/50">
                            <span className="truncate">
                              {dual[0]?.label}:{' '}
                              <span dir="ltr" className="font-mono tabular-nums">
                                {dual[0]?.formatted}
                              </span>
                            </span>
                            {call.telHref && (
                              <a
                                href={call.telHref}
                                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#DF2531]/85 px-2.5 py-0.5 text-[10px] font-bold text-white transition-opacity hover:opacity-90"
                              >
                                <PhoneCall className="h-2.5 w-2.5" />
                                <span>اتصال</span>
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            )}

            {/* Centerpiece Live Holographic Radar (floats freely without rectangular box) */}
            <div className="order-1 flex flex-col items-center justify-center lg:order-2 lg:col-span-4 xl:col-span-6">
              <div className="relative flex w-full flex-col items-center justify-center px-2 py-2 sm:py-4">
                <div className="mb-3 flex flex-wrap items-center justify-center gap-3 text-[11px] font-semibold text-white/68">
                  <span className="inline-flex items-center gap-1.5">
                    <Radar className="h-3.5 w-3.5 text-[#7EE8D0]" />
                    <span>نطاق المراقبة الحية: {monitorCfg.radarRangeHours || 24} ساعة</span>
                  </span>
                  <button
                    type="button"
                    onClick={toggleRadarItemsVisible}
                    aria-pressed={!radarItemsVisible}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      !radarItemsVisible
                        ? 'bg-[#3CC4B4]/25 text-[#7EE8D0]'
                        : 'bg-white/[0.08] text-white/85 hover:bg-white/[0.14]'
                    }`}
                  >
                    {radarItemsVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    <span>{radarItemsVisible ? 'إخفاء الحجوزات' : 'إظهار الحجوزات'}</span>
                  </button>
                </div>

                <FluidRadarInstrument
                  blips={radarItemsVisible ? radarBlips : []}
                  ringLabels={getRadarRingLabels(monitorCfg.radarRangeHours || 24)}
                  speed={monitorCfg.radarSpeed ?? 'normal'}
                  paused={displayPaused}
                  reduceMotion={reduceMotion}
                  selectedId={radarItemsVisible ? radarSelectedId : null}
                  hoveredId={radarItemsVisible ? radarHoveredId : null}
                  onSelect={(id) => {
                    setRadarSelectedId(id);
                    const found = radarBlips.find((b) => b.id === id);
                    if (found) {
                      onClose();
                      onOpenBooking(found.booking.id);
                    }
                  }}
                  onHover={setRadarHoveredId}
                  compact
                  testId="monitor-center-radar"
                />

                {/* Contextual Mini Preview Below Radar */}
                <div className="mt-4 min-h-[38px] w-full max-w-sm text-center text-xs">
                  {!radarItemsVisible ? (
                    <span className="text-[11px] text-[#7EE8D0]/85">
                      الحجوزات مخفية من عرض الرادار — المراقبة والتنبيهات مستمرة في الخلفية
                    </span>
                  ) : selectedRadarBlip ? (
                    <div className="glass-pill-dock inline-flex items-center gap-2.5 rounded-full px-4 py-1.5">
                      <span dir="ltr" className="font-mono font-bold text-white">
                        #{selectedRadarBlip.booking.bookingNumber}
                      </span>
                      <span className="truncate text-white/75">{selectedRadarBlip.booking.customerName}</span>
                      <span
                        dir="ltr"
                        className={`font-mono font-bold tabular-nums ${
                          selectedRadarBlip.deltaMs < 0 ? 'text-[#DF2531]' : 'text-[#7EE8D0]'
                        }`}
                      >
                        {formatCountdownClock(selectedRadarBlip.deltaMs)}
                      </span>
                    </div>
                  ) : (
                    <span className="text-[11px] text-white/50">
                      اضغط على أي مؤشر داخل الرادار لفتح تفاصيل الحجز فوراً
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Side Panel B: Floating Live Activity Stream */}
            {(visibleSet.has('extensions') || visibleSet.has('alerts')) && (
              <section
                aria-label="تدفق النشاط الحي"
                className="glass-fluid-surface order-3 rounded-[36px] p-5 lg:col-span-4 xl:col-span-3"
              >
                <div className="mb-3 flex items-center justify-between gap-2 px-1">
                  <h2 className="flex items-center gap-2 text-xs font-bold text-white">
                    <Bell className="h-3.5 w-3.5 text-[#E3FBB0]" />
                    <span>تدفق النشاط المباشر</span>
                  </h2>
                  <span className="font-mono text-[10.5px] text-white/50 tabular-nums">
                    {activityStream.length}
                  </span>
                </div>

                <div className="max-h-[420px] divide-y divide-white/[0.08] overflow-y-auto pl-1">
                  {activityStream.length === 0 ? (
                    <p className="py-8 text-center text-xs text-white/50">
                      لا توجد أحداث تشغيلية حديثة.
                    </p>
                  ) : (
                    activityStream.map((ev) => {
                      const { Icon, colorClass } = getActivityMeta(ev.kind);
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          disabled={!ev.bookingId}
                          onClick={() => {
                            if (ev.bookingId) {
                              onClose();
                              onOpenBooking(ev.bookingId);
                            }
                          }}
                          className="flex w-full items-start gap-2.5 py-3 text-right transition-colors first:pt-1 hover:opacity-100 disabled:cursor-default"
                        >
                          <span
                            className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/[0.06] ${colorClass}`}
                          >
                            <Icon className="h-3.5 w-3.5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="truncate font-bold text-white">{ev.title}</span>
                              {ev.bookingNumber && (
                                <span dir="ltr" className="shrink-0 font-mono text-[10px] text-[#7EE8D0]">
                                  #{ev.bookingNumber}
                                </span>
                              )}
                            </span>
                            <span className="mt-0.5 block truncate text-[10.5px] text-white/62">
                              {ev.detail}
                            </span>
                            <span dir="ltr" className="mt-0.5 block text-right font-mono text-[9.5px] text-white/42 tabular-nums">
                              {formatZonedDateTime(ev.timestamp, settings.schedule.primaryTimezone, false, clockFormat)}
                            </span>
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
            )}
          </div>
        </div>

        {/* BOTTOM LAYER — Compact Integrated System Health Strip */}
        {visibleSet.has('systemStatus') && (
          <footer className="relative z-20 mx-auto w-full max-w-[1480px] px-4 pb-4 sm:px-6">
            <div className="glass-pill-dock flex flex-wrap items-center justify-between gap-3 rounded-[24px] px-5 py-2.5 text-[11px] sm:rounded-full">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
                {[
                  {
                    label: 'اتصال API',
                    healthy: overview?.systemStatus.api === 'healthy' && connectionOnline,
                    okText: 'متصل',
                    badText: 'مشكلة اتصال',
                    Icon: Wifi,
                  },
                  {
                    label: 'قاعدة البيانات',
                    healthy: (overview?.systemStatus.database ?? 'healthy') === 'healthy',
                    okText: 'مستقرة',
                    badText: 'تحتاج مراجعة',
                    Icon: Database,
                  },
                  {
                    label: 'المزامنة',
                    healthy: (overview?.systemStatus.sync ?? 'healthy') !== 'degraded',
                    okText: overview?.systemStatus.sync === 'syncing' ? 'جارٍ التحديث' : 'تعمل بكفاءة',
                    badText: 'متعثرة',
                    Icon: RefreshCw,
                  },
                ].map((sys) => {
                  const Icon = sys.Icon;
                  return (
                    <span key={sys.label} className="inline-flex items-center gap-1.5">
                      <Icon className={`h-3.5 w-3.5 ${sys.healthy ? 'text-[#7EE8D0]' : 'text-[#DF2531]'}`} />
                      <span className="text-white/60">{sys.label}:</span>
                      <span className={`font-bold ${sys.healthy ? 'text-[#7EE8D0]' : 'text-[#DF2531]'}`}>
                        {sys.healthy ? sys.okText : sys.badText}
                      </span>
                    </span>
                  );
                })}
              </div>

              <div className="flex items-center gap-3 text-white/55">
                <span>
                  آخر مزامنة:{' '}
                  <span dir="ltr" className="font-mono font-semibold text-white/85 tabular-nums">
                    {overview?.systemStatus.lastSuccessfulSyncAt
                      ? formatZonedClock(
                          new Date(overview.systemStatus.lastSuccessfulSyncAt),
                          settings.schedule.primaryTimezone,
                          'en-GB',
                          clockFormat,
                        ).time
                      : '—'}
                  </span>
                </span>
                <span aria-hidden="true" className="h-3 w-px bg-white/14" />
                <span className={displayPaused ? 'font-semibold text-amber-300' : 'font-semibold text-[#3CC4B4]'}>
                  {displayPaused ? 'العرض متوقف' : 'المراقبة نشطة'}
                </span>
              </div>
            </div>
          </footer>
        )}
      </div>
      {renderFloatingFallbackPiP()}
    </>
  );
}
