import type { Booking, DashboardMetrics, PriorityActionItem, SystemNotification } from '../types.ts';
import {
  getEffectiveReturnDateIso,
  isBookingAwaitingPickup,
  isBookingEligibleForPendingNotification,
  isBookingEligibleForPickupNotification,
  isBookingEligibleForReturnNotification,
  isCancelledOrRejectedBooking,
  isDropoffOverdue,
  isHistoricalOverdue,
  isPickedUpRawStatus,
  isPickupOverdue,
  isPreviousDayOverdue,
  isTerminalExcludedFromOverdue,
  isVerifiedPickupOrActiveRental,
} from './bookingRules.ts';
import { isStrictlyCreatedReservation } from './createdReservations.ts';
import { formatEnglishDuration } from './time.ts';

export type RadarCategory =
  | 'overdue'
  | 'deadline_soon'
  | 'pickup_soon'
  | 'dropoff_soon'
  | 'confirmed'
  | 'extended'
  | 'pending'
  | 'created'
  | 'data_issue';

export interface RadarBlip {
  id: string;
  booking: Booking;
  category: RadarCategory;
  label: string;
  deltaMs: number;
  ringFraction: number;
  angleDeg: number;
  lowPriority: boolean;
  isCritical: boolean;
  targetTimestamp: string;
}

export interface RadarCategoryMeta {
  label: string;
  shortLabel: string;
  hex: string;
  glowRgba: string;
  textClass: string;
  softBgClass: string;
}

export const RADAR_CATEGORY_META: Record<RadarCategory, RadarCategoryMeta> = {
  overdue: {
    label: 'متأخر / حرج',
    shortLabel: 'متأخر',
    hex: '#DF2531',
    glowRgba: 'rgba(223, 37, 49, 0.72)',
    textClass: 'text-[#DF2531]',
    softBgClass: 'bg-[#DF2531]/14 text-[#DF2531]',
  },
  deadline_soon: {
    label: 'موعد قريب جداً',
    shortLabel: 'عاجل قادم',
    hex: '#E3FBB0',
    glowRgba: 'rgba(227, 251, 176, 0.65)',
    textClass: 'text-lime-700 dark:text-[#E3FBB0]',
    softBgClass: 'bg-[#E3FBB0]/14 text-lime-700 dark:text-[#E3FBB0]',
  },
  pickup_soon: {
    label: 'استلام قريب',
    shortLabel: 'استلام',
    hex: '#7EE8D0',
    glowRgba: 'rgba(126, 232, 208, 0.62)',
    textClass: 'text-teal-700 dark:text-[#7EE8D0]',
    softBgClass: 'bg-[#7EE8D0]/14 text-teal-700 dark:text-[#7EE8D0]',
  },
  dropoff_soon: {
    label: 'تسليم قريب',
    shortLabel: 'تسليم',
    hex: '#3CC4B4',
    glowRgba: 'rgba(60, 196, 180, 0.62)',
    textClass: 'text-teal-800 dark:text-[#3CC4B4]',
    softBgClass: 'bg-[#3CC4B4]/14 text-teal-800 dark:text-[#3CC4B4]',
  },
  confirmed: {
    label: 'مؤكد نشط',
    shortLabel: 'مؤكد',
    hex: '#7EE8D0',
    glowRgba: 'rgba(126, 232, 208, 0.5)',
    textClass: 'text-emerald-700 dark:text-[#7EE8D0]',
    softBgClass: 'bg-[#7EE8D0]/12 text-emerald-700 dark:text-[#7EE8D0]',
  },
  extended: {
    label: 'ممدد',
    shortLabel: 'ممدد',
    hex: '#E3FBB0',
    glowRgba: 'rgba(227, 251, 176, 0.55)',
    textClass: 'text-lime-700 dark:text-[#E3FBB0]',
    softBgClass: 'bg-[#E3FBB0]/12 text-lime-700 dark:text-[#E3FBB0]',
  },
  pending: {
    label: 'معلق',
    shortLabel: 'معلق',
    hex: '#FBBF24',
    glowRgba: 'rgba(251, 191, 36, 0.55)',
    textClass: 'text-amber-600 dark:text-amber-300',
    softBgClass: 'bg-amber-400/14 text-amber-600 dark:text-amber-300',
  },
  created: {
    label: 'جديد',
    shortLabel: 'جديد',
    hex: '#38BDF8',
    glowRgba: 'rgba(56, 189, 248, 0.55)',
    textClass: 'text-sky-600 dark:text-sky-300',
    softBgClass: 'bg-sky-400/14 text-sky-600 dark:text-sky-300',
  },
  data_issue: {
    label: 'مشكلة بيانات',
    shortLabel: 'بيانات',
    hex: '#FDA4AF',
    glowRgba: 'rgba(253, 164, 175, 0.6)',
    textClass: 'text-rose-500 dark:text-rose-300',
    softBgClass: 'bg-rose-300/14 text-rose-500 dark:text-rose-300',
  },
};

export const RADAR_FILTER_ORDER: RadarCategory[] = [
  'overdue',
  'deadline_soon',
  'pickup_soon',
  'dropoff_soon',
  'extended',
  'pending',
  'confirmed',
  'data_issue',
];

export function hashRadarAngle(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h % 360);
}

export function getRadarRingLabels(rangeHours: number): [string, string, string, string] {
  if (rangeHours <= 6) {
    return ['متأخر', '30د', '2س', `${rangeHours}س`];
  }
  if (rangeHours <= 24) {
    return ['متأخر', '2س', '6س', `${rangeHours}س`];
  }
  return ['متأخر', '6س', '24س', `${rangeHours}س`];
}

export interface ClassifyRadarOptions {
  rangeHours: number;
  category?: 'all' | RadarCategory;
  hideLowPriority?: boolean;
  deadlineSoonMs?: number;
  timeZone?: string;
  excludeHistoricalOverdue?: boolean;
}

const DEFAULT_DEADLINE_SOON_MS = 2 * 3600_000;

export function classifyRadarBlips(
  bookings: Booking[],
  now: Date,
  options: ClassifyRadarOptions,
): RadarBlip[] {
  const nowMs = now.getTime();
  const maxWindowMs = Math.max(1, options.rangeHours) * 3600_000;
  const deadlineSoonMs = options.deadlineSoonMs ?? DEFAULT_DEADLINE_SOON_MS;
  const filterCat = options.category ?? 'all';
  const hideLowPriority = Boolean(options.hideLowPriority);
  const timeZone = options.timeZone ?? 'Asia/Riyadh';
  const excludeHistoricalOverdue = options.excludeHistoricalOverdue ?? true;

  const list: RadarBlip[] = [];

  for (const b of bookings) {
    if (
      isCancelledOrRejectedBooking(b) ||
      isTerminalExcludedFromOverdue(b) ||
      isStrictlyCreatedReservation(b)
    ) {
      continue;
    }
    if (
      excludeHistoricalOverdue &&
      (isPreviousDayOverdue(b, now, timeZone) || isHistoricalOverdue(b, now, timeZone))
    ) {
      continue;
    }

    const effectiveReturnIso = getEffectiveReturnDateIso(b);
    const pickupMs = new Date(b.pickupAt).getTime();
    const dropoffMs = new Date(effectiveReturnIso).getTime();
    const pickupDelta = pickupMs - nowMs;
    const dropoffDelta = dropoffMs - nowMs;

    const pickupEligible = isBookingEligibleForPickupNotification(b, now, timeZone);
    const returnEligible = isBookingEligibleForReturnNotification(b, now, timeZone);
    const pendingEligible = isBookingEligibleForPendingNotification(b, now, timeZone);
    const isPickedUpOrActive = isVerifiedPickupOrActiveRental(b);
    const isPickedUpRaw = isPickedUpRawStatus(b.officialStatus ?? b.rawStatus);

    const isAwaitingPickup = isBookingAwaitingPickup(b);

    // Strictly exclude previous-day pending reservations when excluding historical/previous-day items
    if (
      excludeHistoricalOverdue &&
      b.bookingStatus === 'pending' &&
      !isPickedUpOrActive &&
      !isAwaitingPickup &&
      !pendingEligible
    ) {
      continue;
    }

    let category: RadarCategory | null = null;
    let deltaMs = pickupDelta;
    let label = '';
    let lowPriority = false;
    let isCritical = false;
    let targetTimestamp = b.pickupAt;

    if (isPickupOverdue(b, now) && pickupEligible) {
      category = 'overdue';
      deltaMs = pickupDelta;
      label = `استلام متأخر ${formatEnglishDuration(pickupDelta)}`;
      isCritical = true;
      targetTimestamp = b.pickupAt;
    } else if (isDropoffOverdue(b, now) && returnEligible) {
      category = 'overdue';
      deltaMs = dropoffDelta;
      label = `تسليم متأخر ${formatEnglishDuration(dropoffDelta)}`;
      isCritical = true;
      targetTimestamp = effectiveReturnIso;
    } else if (b.dataIntegrityIssue || b.missingFromSourceAt) {
      category = 'data_issue';
      deltaMs = pickupDelta;
      label = b.dataIntegrityIssue ?? 'مفقود من آخر مزامنة';
      isCritical = true;
      targetTimestamp = b.sourceUpdatedAt;
    } else if (pickupEligible && pickupDelta >= 0 && pickupDelta <= maxWindowMs) {
      if (pickupDelta <= deadlineSoonMs) {
        category = 'deadline_soon';
        label = `استلام خلال ${formatEnglishDuration(pickupDelta)}`;
      } else {
        category = 'pickup_soon';
        label = `استلام خلال ${formatEnglishDuration(pickupDelta)}`;
        lowPriority = pickupDelta > 6 * 3600_000;
      }
      deltaMs = pickupDelta;
      targetTimestamp = b.pickupAt;
    } else if (returnEligible && dropoffDelta >= 0 && dropoffDelta <= maxWindowMs) {
      if (dropoffDelta <= deadlineSoonMs) {
        category = 'deadline_soon';
        label = `تسليم خلال ${formatEnglishDuration(dropoffDelta)}`;
      } else {
        category = 'dropoff_soon';
        label = `تسليم خلال ${formatEnglishDuration(dropoffDelta)}`;
        lowPriority = dropoffDelta > 6 * 3600_000;
      }
      deltaMs = dropoffDelta;
      targetTimestamp = effectiveReturnIso;
    } else if (b.extensionStatus !== 'none' || (b.extensions?.length ?? 0) > 0) {
      category = 'extended';
      deltaMs = Math.max(0, dropoffDelta);
      label = 'حجز ممدد';
      lowPriority = true;
      targetTimestamp = effectiveReturnIso;
    } else if (b.bookingStatus === 'pending' && !isAwaitingPickup) {
      if (excludeHistoricalOverdue && !pendingEligible) continue;
      category = 'pending';
      deltaMs = Math.max(0, pickupDelta);
      label = 'بانتظار الاعتماد';
      targetTimestamp = b.pickupAt;
    } else if (b.bookingStatus === 'created') {
      category = 'created';
      deltaMs = Math.max(0, pickupDelta);
      label = 'حجز جديد';
      lowPriority = true;
      targetTimestamp = b.pickupAt;
    } else if (isPickedUpOrActive || isAwaitingPickup) {
      category = 'confirmed';
      deltaMs = Math.max(0, isAwaitingPickup ? pickupDelta : dropoffDelta);
      label = isPickedUpRaw
        ? 'تم الاستلام (مسحوبة)'
        : isPickedUpOrActive
          ? 'رحلة نشطة'
          : 'بانتظار الاستلام';
      lowPriority = true;
      targetTimestamp = isAwaitingPickup ? b.pickupAt : effectiveReturnIso;
    }

    if (!category) continue;
    if (filterCat !== 'all' && category !== filterCat) continue;
    if (hideLowPriority && lowPriority) continue;

    const absDelta = Math.abs(deltaMs);
    const ringFraction =
      category === 'overdue'
        ? 0.31 + Math.min(0.1, (absDelta / (6 * 3600_000)) * 0.09)
        : category === 'deadline_soon'
          ? 0.45 + (Math.min(deadlineSoonMs, absDelta) / Math.max(1, deadlineSoonMs)) * 0.12
          : Math.min(0.92, 0.59 + Math.sqrt(Math.min(1, absDelta / maxWindowMs)) * 0.33);

    list.push({
      id: b.id,
      booking: b,
      category,
      label,
      deltaMs,
      ringFraction,
      angleDeg: hashRadarAngle(b.bookingNumber),
      lowPriority,
      isCritical,
      targetTimestamp,
    });
  }

  return list;
}

/**
 * Gently separates markers that would overlap radially & angularly while keeping
 * each marker on its true time-distance ring.
 */
export function spreadRadarBlips(blips: RadarBlip[]): RadarBlip[] {
  const sorted = [...blips].sort((a, b) => a.ringFraction - b.ringFraction);
  const positioned: RadarBlip[] = [];
  for (const item of sorted) {
    let angle = item.angleDeg;
    for (let attempt = 0; attempt < 12; attempt++) {
      const collides = positioned.some((other) => {
        const rDiff = Math.abs(other.ringFraction - item.ringFraction);
        const aDiff = Math.min(
          Math.abs(other.angleDeg - angle),
          360 - Math.abs(other.angleDeg - angle),
        );
        return rDiff < 0.085 && aDiff < 24;
      });
      if (!collides) break;
      angle = (angle + 25) % 360;
    }
    positioned.push({ ...item, angleDeg: angle });
  }
  return positioned;
}

export function countRadarCategories(blips: RadarBlip[]): Record<'all' | RadarCategory, number> {
  const counts: Record<'all' | RadarCategory, number> = {
    all: blips.length,
    overdue: 0,
    deadline_soon: 0,
    pickup_soon: 0,
    dropoff_soon: 0,
    confirmed: 0,
    extended: 0,
    pending: 0,
    created: 0,
    data_issue: 0,
  };
  for (const item of blips) {
    counts[item.category]++;
  }
  return counts;
}

export function computeChangedMetricKeys(
  prev: Partial<DashboardMetrics> | null,
  next: Partial<DashboardMetrics> | null,
): Set<keyof DashboardMetrics> {
  const changed = new Set<keyof DashboardMetrics>();
  if (!prev || !next) return changed;
  const keys = Object.keys(next) as Array<keyof DashboardMetrics>;
  for (const key of keys) {
    if (typeof prev[key] === 'number' && typeof next[key] === 'number' && prev[key] !== next[key]) {
      changed.add(key);
    }
  }
  return changed;
}

export type LiveActivityKind =
  | 'new_booking'
  | 'status_changed'
  | 'pickup_approaching'
  | 'return_approaching'
  | 'return_overdue'
  | 'extension_confirmed'
  | 'sync_issue'
  | 'sync_recovered';

export interface LiveActivityEvent {
  id: string;
  kind: LiveActivityKind;
  title: string;
  detail: string;
  bookingId?: string;
  bookingNumber?: string;
  timestamp: string;
  tone: 'critical' | 'lime' | 'mint' | 'teal' | 'warning';
}

export interface ActivityOverviewInput {
  priorityQueue: PriorityActionItem[];
  recentExtensions?: Array<{
    id: string;
    bookingId: string;
    bookingNumber: string;
    customerName: string;
    summary: string;
    createdAt: string;
  }>;
  recentUpdates?: Array<{
    id: string;
    bookingNumber: string;
    customerName: string;
    bookingStatus: string;
    rawStatus: string;
    extensionStatus: string;
    sourceUpdatedAt: string;
  }>;
  recentAlerts?: SystemNotification[];
  systemStatus: {
    api: 'healthy' | 'down';
    database: 'healthy' | 'down';
    sync: 'healthy' | 'syncing' | 'degraded';
    lastSuccessfulSyncAt: string | null;
  };
}

export function buildLiveActivityStream(
  overview: ActivityOverviewInput | null,
  limit = 14,
): LiveActivityEvent[] {
  if (!overview) return [];
  const events: LiveActivityEvent[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (ev: LiveActivityEvent) => {
    if (seenIds.has(ev.id)) return;
    seenIds.add(ev.id);
    events.push(ev);
  };

  if (overview.systemStatus.sync === 'degraded' || overview.systemStatus.api === 'down') {
    pushUnique({
      id: 'sys-sync-issue',
      kind: 'sync_issue',
      title: overview.systemStatus.api === 'down' ? 'تعذّر الاتصال بمصدر الحجوزات' : 'تعثر مؤقت في المزامنة',
      detail: 'تحقق من إعدادات Rental Gate API وأعد المحاولة.',
      timestamp: overview.systemStatus.lastSuccessfulSyncAt ?? new Date().toISOString(),
      tone: 'critical',
    });
  } else if (overview.systemStatus.lastSuccessfulSyncAt) {
    pushUnique({
      id: `sys-sync-ok-${overview.systemStatus.lastSuccessfulSyncAt}`,
      kind: 'sync_recovered',
      title: 'المزامنة متصلة ومحدّثة',
      detail: 'آخر مزامنة ناجحة مع مصدر البيانات.',
      timestamp: overview.systemStatus.lastSuccessfulSyncAt,
      tone: 'mint',
    });
  }

  for (const item of overview.priorityQueue.slice(0, 6)) {
    const b = item.booking;
    if (item.tier === 1 || item.tier === 2) {
      pushUnique({
        id: `pq-${item.id}`,
        kind: 'return_overdue',
        title: item.tierLabel,
        detail: b ? `${b.customerName} — ${item.requiredAction}` : (item.issueTitle ?? item.requiredAction),
        bookingId: b?.id,
        bookingNumber: b?.bookingNumber,
        timestamp: item.targetTimestamp ?? b?.sourceUpdatedAt ?? new Date().toISOString(),
        tone: 'critical',
      });
    } else if (item.tier === 3) {
      const isPickup = item.tierLabel.includes('استلام');
      pushUnique({
        id: `pq-${item.id}`,
        kind: isPickup ? 'pickup_approaching' : 'return_approaching',
        title: item.tierLabel,
        detail: b ? `${b.customerName} — ${item.requiredAction}` : item.requiredAction,
        bookingId: b?.id,
        bookingNumber: b?.bookingNumber,
        timestamp: item.targetTimestamp ?? new Date().toISOString(),
        tone: isPickup ? 'lime' : 'teal',
      });
    }
  }

  for (const ext of (overview.recentExtensions ?? []).slice(0, 5)) {
    pushUnique({
      id: `ext-${ext.id}`,
      kind: 'extension_confirmed',
      title: 'تأكيد تمديد',
      detail: `${ext.customerName} · ${ext.summary}`,
      bookingId: ext.bookingId,
      bookingNumber: ext.bookingNumber,
      timestamp: ext.createdAt,
      tone: 'lime',
    });
  }

  for (const upd of (overview.recentUpdates ?? []).slice(0, 5)) {
    if (
      upd.bookingStatus === 'created' ||
      upd.rawStatus.trim().toUpperCase() === 'CREATED'
    ) {
      continue;
    }
    pushUnique({
      id: `upd-${upd.id}`,
      kind: 'status_changed',
      title: `تحديث حالة (${upd.rawStatus})`,
      detail: upd.customerName,
      bookingId: upd.id,
      bookingNumber: upd.bookingNumber,
      timestamp: upd.sourceUpdatedAt,
      tone: upd.extensionStatus !== 'none' ? 'lime' : 'teal',
    });
  }

  const toneWeight: Record<LiveActivityEvent['tone'], number> = {
    critical: 0,
    warning: 1,
    lime: 2,
    teal: 3,
    mint: 4,
  };

  return events
    .sort((a, b) => {
      if (a.tone === 'critical' && b.tone !== 'critical') return -1;
      if (b.tone === 'critical' && a.tone !== 'critical') return 1;
      const tDiff = new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      if (tDiff !== 0) return tDiff;
      return toneWeight[a.tone] - toneWeight[b.tone];
    })
    .slice(0, limit);
}
