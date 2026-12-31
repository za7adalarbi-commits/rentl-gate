import type { AdvancedFilterQuery, Booking, BookingSectionKey } from '../types.ts';
import { computeAllSectionCounts, matchesBookingSection } from './bookingRules.ts';
import { deduplicateReservationsByBookingId } from './createdReservations.ts';
import { matchesAdvancedFilter, matchesQuickSearch } from './filters.ts';
import {
  type BookingSortField,
  compareBookings,
  compareOfficialReservationOrder,
  stripRawPayloadForCache,
  verifyOrderingIntegrity,
} from './reservationOrder.ts';

const DB_NAME = 'topgun_reservations_cache_v1';
const DB_VERSION = 1;
const BOOKINGS_STORE = 'bookings';
const META_STORE = 'meta';
const META_KEY = 'cache_state';

export const CACHE_SCHEMA_VERSION = 2;
export const DEFAULT_CACHE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 7; // 7 days hard expiry for unused cache
const CROSS_TAB_CHANNEL_NAME = 'topgun_bookings_sync';
const CROSS_TAB_STORAGE_KEY = 'topgun.bookings.crossTabEvent';

export interface CrossTabCacheEvent {
  type: 'updated' | 'cleared' | 'sync_started' | 'sync_finished';
  revision?: string | null;
  at: string;
}

let broadcastChannel: BroadcastChannel | null = null;
function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof window.BroadcastChannel === 'undefined') return null;
  if (!broadcastChannel) {
    try {
      broadcastChannel = new window.BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return broadcastChannel;
}

export function notifyCrossTabCacheEvent(
  type: CrossTabCacheEvent['type'],
  revision?: string | null,
): void {
  if (typeof window === 'undefined') return;
  const payload: CrossTabCacheEvent = { type, revision, at: new Date().toISOString() };
  try {
    getBroadcastChannel()?.postMessage(payload);
  } catch {
    // ignore channel errors
  }
  try {
    window.localStorage.setItem(CROSS_TAB_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function subscribeCrossTabCacheEvents(
  listener: (event: CrossTabCacheEvent) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const ch = getBroadcastChannel();
  const onMessage = (ev: MessageEvent) => {
    if (ev.data && typeof ev.data === 'object' && typeof ev.data.type === 'string') {
      listener(ev.data as CrossTabCacheEvent);
    }
  };
  const onStorage = (ev: StorageEvent) => {
    if (ev.key !== CROSS_TAB_STORAGE_KEY || !ev.newValue) return;
    try {
      const parsed = JSON.parse(ev.newValue) as CrossTabCacheEvent;
      if (parsed && typeof parsed.type === 'string') listener(parsed);
    } catch {
      // ignore malformed payloads
    }
  };
  ch?.addEventListener('message', onMessage);
  window.addEventListener('storage', onStorage);
  return () => {
    ch?.removeEventListener('message', onMessage);
    window.removeEventListener('storage', onStorage);
  };
}

export interface CacheMeta {
  key: string;
  schemaVersion: number;
  serverRevision: string | null;
  lastSuccessfulSyncAt: string | null;
  lastCheckedAt: string | null;
  lastCacheUpdatedAt: string | null;
  lastServerCount: number;
  sortRule: string;
  perfStats: CachePerfSnapshot;
}

export interface CachePerfSnapshot {
  initialLoadMs: number | null;
  lastCacheReadMs: number | null;
  lastApiLatencyMs: number | null;
  lastBackgroundRefreshMs: number | null;
  cachedRecordCount: number;
  lastChangedCount: number;
  lastAddedCount: number;
  lastUnchangedCount: number;
  cacheHits: number;
  cacheMisses: number;
  cacheHitRate: number;
}

export function createEmptyPerfSnapshot(): CachePerfSnapshot {
  return {
    initialLoadMs: null,
    lastCacheReadMs: null,
    lastApiLatencyMs: null,
    lastBackgroundRefreshMs: null,
    cachedRecordCount: 0,
    lastChangedCount: 0,
    lastAddedCount: 0,
    lastUnchangedCount: 0,
    cacheHits: 0,
    cacheMisses: 0,
    cacheHitRate: 0,
  };
}

export function computeCacheHitRate(hits: number, misses: number): number {
  const total = hits + misses;
  if (total <= 0) return 0;
  return Math.round((hits / total) * 1000) / 10;
}

export interface CacheValidationResult {
  validRecords: Booking[];
  duplicatesRemoved: number;
  corruptedRemoved: number;
  reordered: boolean;
  needsFullRebuild: boolean;
}

/**
 * Validates and safely repairs cached booking records without wiping valid data unnecessarily.
 * Rejects corrupted entries, deduplicates by bookingNumber/sourceId keeping newest sourceUpdatedAt,
 * and enforces exact official Rental Gate order.
 */
export function validateAndRepairCachedBookings(rawRecords: unknown[]): CacheValidationResult {
  const validCandidates: Booking[] = [];
  let corruptedRemoved = 0;

  for (const item of rawRecords) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      corruptedRemoved++;
      continue;
    }
    const rec = item as Partial<Booking>;
    const hasValidCreated =
      typeof rec.createdAt === 'string' &&
      rec.createdAt.trim().length > 0 &&
      !Number.isNaN(new Date(rec.createdAt).getTime());
    const allowedMissingCreated =
      rec.hasMissingCreatedAt === true && (rec.createdAt === '' || rec.createdAt === undefined);
    if (
      typeof rec.id !== 'string' ||
      !rec.id.trim() ||
      typeof rec.bookingNumber !== 'string' ||
      !rec.bookingNumber.trim() ||
      (!hasValidCreated && !allowedMissingCreated)
    ) {
      corruptedRemoved++;
      continue;
    }
    validCandidates.push(stripRawPayloadForCache(rec as Booking));
  }

  const beforeDedup = validCandidates.length;
  const deduped = deduplicateReservationsByBookingId(validCandidates);
  const duplicatesRemoved = beforeDedup - deduped.length;

  const integrityBefore = verifyOrderingIntegrity(deduped);
  const sorted = [...deduped].sort(compareOfficialReservationOrder);

  return {
    validRecords: sorted,
    duplicatesRemoved,
    corruptedRemoved,
    reordered: integrityBefore.outOfOrderPairs > 0,
    needsFullRebuild: corruptedRemoved > 0 && validCandidates.length === 0,
  };
}

export interface DeltaMergeResult {
  merged: Booking[];
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
}

/**
 * Merges only new/modified/removed records into cached bookings, preserving unchanged records,
 * preventing duplicates by id/bookingNumber/sourceId, and maintaining exact official order.
 */
export function mergeDeltaIntoBookings(
  cached: Booking[],
  changedBookings: Booking[],
  removedIds: string[] = [],
): DeltaMergeResult {
  const removedSet = new Set(removedIds.map((id) => id.trim()).filter(Boolean));
  const byId = new Map<string, Booking>();
  const keyToId = new Map<string, string>();

  const register = (b: Booking) => {
    const clean = stripRawPayloadForCache(b);
    byId.set(clean.id, clean);
    keyToId.set(`num:${clean.bookingNumber.trim().toLowerCase()}`, clean.id);
    if (clean.sourceId) keyToId.set(`src:${clean.sourceId.trim().toLowerCase()}`, clean.id);
  };

  let removed = 0;
  for (const b of cached) {
    if (removedSet.has(b.id)) {
      removed++;
      continue;
    }
    register(b);
  }

  let added = 0;
  let updated = 0;
  let unchanged = 0;

  for (const incomingRaw of changedBookings) {
    const incoming = stripRawPayloadForCache(incomingRaw);
    const numKey = `num:${incoming.bookingNumber.trim().toLowerCase()}`;
    const srcKey = incoming.sourceId ? `src:${incoming.sourceId.trim().toLowerCase()}` : '';
    const existingId =
      (byId.has(incoming.id) ? incoming.id : undefined) ??
      keyToId.get(numKey) ??
      (srcKey ? keyToId.get(srcKey) : undefined);

    if (!existingId) {
      register(incoming);
      added++;
      continue;
    }

    const existing = byId.get(existingId);
    if (!existing) {
      register(incoming);
      added++;
      continue;
    }

    if (
      existing.dataFingerprint === incoming.dataFingerprint &&
      existing.rawStatus === incoming.rawStatus &&
      existing.sourceUpdatedAt === incoming.sourceUpdatedAt &&
      existing.sourceOrderIndex === incoming.sourceOrderIndex
    ) {
      unchanged++;
      continue;
    }

    if (existing.id !== incoming.id) {
      byId.delete(existing.id);
    }
    register(incoming);
    updated++;
  }

  const merged = Array.from(byId.values()).sort(compareOfficialReservationOrder);
  return {
    merged,
    added,
    updated,
    unchanged: Math.max(unchanged, cached.length - removed - updated),
    removed,
  };
}

export interface LocalBookingQueryParams {
  section: BookingSectionKey;
  search?: string;
  sortBy: BookingSortField;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: string; // number or 'all'
  filter?: AdvancedFilterQuery | null;
  timezone?: string;
  weekStartDay?: 0 | 1 | 6;
  now?: Date;
}

export interface LocalBookingQueryResult {
  items: Booking[];
  total: number;
  displayedCount: number;
  page: number;
  totalPages: number;
  sectionCounts: Record<string, number>;
  lastUpdatedAt: string | null;
}

const ALL_SECTIONS: BookingSectionKey[] = [
  'all',
  'created',
  'pending',
  'awaiting_pickup',
  'overdue',
  'overdue_current',
  'overdue_historical',
  'overdue_pickup',
  'overdue_dropoff',
  'auto_extended',
  'rejected',
  'cancelled',
  'today',
  'week',
  'month',
];

/**
 * Executes instant section counting, quick search, advanced filtering, official sorting,
 * and pagination strictly over in-memory/IndexedDB cached bookings.
 */
export function queryCachedBookings(
  allBookings: Booking[],
  params: LocalBookingQueryParams,
): LocalBookingQueryResult {
  const now = params.now ?? new Date();
  const tz = params.timezone ?? 'Asia/Riyadh';
  const weekStart = params.weekStartDay ?? 0;
  const search = (params.search ?? '').trim();

  const sectionCounts: Record<string, number> = computeAllSectionCounts(
    allBookings,
    now,
    tz,
    weekStart,
  );

  const filtered = allBookings.filter((b) => {
    if (!matchesBookingSection(b, params.section, now, tz, weekStart)) return false;
    if (search && !matchesQuickSearch(b, search)) return false;
    if (params.filter && !matchesAdvancedFilter(b, params.filter, tz)) return false;
    return true;
  });

  filtered.sort((a, b) => compareBookings(a, b, params.sortBy, params.sortDir));

  const total = filtered.length;
  const isAll = params.pageSize.trim().toLowerCase() === 'all';
  const numericSize = isAll
    ? Math.max(1, Math.min(500, total))
    : Math.min(200, Math.max(5, Number(params.pageSize) || 25));
  const totalPages = Math.max(1, Math.ceil(total / numericSize));
  const safePage = Math.min(Math.max(1, params.page), totalPages);
  const start = (safePage - 1) * numericSize;
  const items = filtered.slice(start, start + numericSize);

  let lastUpdatedAt: string | null = null;
  for (const b of allBookings) {
    if (!lastUpdatedAt || b.sourceUpdatedAt > lastUpdatedAt) {
      lastUpdatedAt = b.sourceUpdatedAt;
    }
  }

  return {
    items,
    total,
    displayedCount: items.length,
    page: safePage,
    totalPages,
    sectionCounts,
    lastUpdatedAt,
  };
}

// ============================================================
// IndexedDB Driver (with graceful in-memory fallback)
// NEVER stores auth tokens, API keys, or passcodes.
// ============================================================
let memoryFallbackBookings: Booking[] = [];
let memoryFallbackMeta: CacheMeta | null = null;
let openDbPromise: Promise<IDBDatabase | null> | null = null;

function isIndexedDbAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) return Promise.resolve(null);
  if (openDbPromise) return openDbPromise;

  openDbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BOOKINGS_STORE)) {
          const store = db.createObjectStore(BOOKINGS_STORE, { keyPath: 'id' });
          store.createIndex('bookingNumber', 'bookingNumber', { unique: false });
          store.createIndex('sourceId', 'sourceId', { unique: false });
          store.createIndex('createdAt', 'createdAt', { unique: false });
          store.createIndex('pickupAt', 'pickupAt', { unique: false });
          store.createIndex('sourceUpdatedAt', 'sourceUpdatedAt', { unique: false });
          store.createIndex('bookingStatus', 'bookingStatus', { unique: false });
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          openDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        openDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      openDbPromise = null;
      resolve(null);
    }
  });

  return openDbPromise;
}

export async function readBookingsCache(): Promise<{
  bookings: Booking[];
  meta: CacheMeta | null;
  readMs: number;
  validation: CacheValidationResult;
  expired: boolean;
}> {
  const start = performance.now();
  const db = await openCacheDb();

  if (!db) {
    const validation = validateAndRepairCachedBookings(memoryFallbackBookings);
    const expired =
      Boolean(memoryFallbackMeta?.lastSuccessfulSyncAt) &&
      Date.now() - new Date(memoryFallbackMeta!.lastSuccessfulSyncAt!).getTime() >
        DEFAULT_CACHE_MAX_AGE_MS;
    return {
      bookings: validation.validRecords,
      meta: memoryFallbackMeta,
      readMs: Math.max(0.1, Math.round((performance.now() - start) * 10) / 10),
      validation,
      expired,
    };
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([BOOKINGS_STORE, META_STORE], 'readonly');
      const bReq = tx.objectStore(BOOKINGS_STORE).getAll();
      const mReq = tx.objectStore(META_STORE).get(META_KEY);

      tx.oncomplete = () => {
        const rawList = Array.isArray(bReq.result) ? bReq.result : [];
        const meta = (mReq.result as CacheMeta | undefined) ?? null;
        const schemaMismatch = Boolean(meta && meta.schemaVersion !== CACHE_SCHEMA_VERSION);
        const validation = validateAndRepairCachedBookings(schemaMismatch ? [] : rawList);
        const effectiveMeta = schemaMismatch ? null : meta;
        memoryFallbackBookings = validation.validRecords;
        memoryFallbackMeta = effectiveMeta;
        const expired =
          Boolean(effectiveMeta?.lastSuccessfulSyncAt) &&
          Date.now() - new Date(effectiveMeta!.lastSuccessfulSyncAt!).getTime() > DEFAULT_CACHE_MAX_AGE_MS;
        resolve({
          bookings: validation.validRecords,
          meta: effectiveMeta,
          readMs: Math.max(0.1, Math.round((performance.now() - start) * 10) / 10),
          validation,
          expired,
        });
      };
      tx.onerror = () => {
        const validation = validateAndRepairCachedBookings(memoryFallbackBookings);
        resolve({
          bookings: validation.validRecords,
          meta: memoryFallbackMeta,
          readMs: Math.max(0.1, Math.round((performance.now() - start) * 10) / 10),
          validation,
          expired: false,
        });
      };
    } catch {
      const validation = validateAndRepairCachedBookings(memoryFallbackBookings);
      resolve({
        bookings: validation.validRecords,
        meta: memoryFallbackMeta,
        readMs: Math.max(0.1, Math.round((performance.now() - start) * 10) / 10),
        validation,
        expired: false,
      });
    }
  });
}

export async function writeBookingsCacheDelta(params: {
  changed: Booking[];
  removedIds: string[];
  meta: CacheMeta;
}): Promise<boolean> {
  const cleanChanged = params.changed.map(stripRawPayloadForCache);
  const db = await openCacheDb();

  if (!db) {
    const merged = mergeDeltaIntoBookings(memoryFallbackBookings, cleanChanged, params.removedIds);
    memoryFallbackBookings = merged.merged;
    memoryFallbackMeta = params.meta;
    return true;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([BOOKINGS_STORE, META_STORE], 'readwrite');
      const bStore = tx.objectStore(BOOKINGS_STORE);
      for (const id of params.removedIds) {
        bStore.delete(id);
      }
      for (const item of cleanChanged) {
        bStore.put(item);
      }
      tx.objectStore(META_STORE).put({ ...params.meta, key: META_KEY });
      tx.oncomplete = () => {
        const merged = mergeDeltaIntoBookings(memoryFallbackBookings, cleanChanged, params.removedIds);
        memoryFallbackBookings = merged.merged;
        memoryFallbackMeta = params.meta;
        notifyCrossTabCacheEvent('updated', params.meta.serverRevision);
        resolve(true);
      };
      tx.onerror = () => {
        const merged = mergeDeltaIntoBookings(memoryFallbackBookings, cleanChanged, params.removedIds);
        memoryFallbackBookings = merged.merged;
        memoryFallbackMeta = params.meta;
        resolve(false);
      };
    } catch {
      resolve(false);
    }
  });
}

export async function replaceBookingsCache(
  bookings: Booking[],
  meta: CacheMeta,
): Promise<boolean> {
  const cleanList = bookings.map(stripRawPayloadForCache);
  memoryFallbackBookings = cleanList;
  memoryFallbackMeta = meta;
  const db = await openCacheDb();
  if (!db) return true;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([BOOKINGS_STORE, META_STORE], 'readwrite');
      const bStore = tx.objectStore(BOOKINGS_STORE);
      bStore.clear();
      for (const item of cleanList) {
        bStore.put(item);
      }
      tx.objectStore(META_STORE).put({ ...meta, key: META_KEY });
      tx.oncomplete = () => {
        notifyCrossTabCacheEvent('updated', meta.serverRevision);
        resolve(true);
      };
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function saveCacheMeta(meta: CacheMeta): Promise<void> {
  memoryFallbackMeta = meta;
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ ...meta, key: META_KEY });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function upsertSingleBookingInCache(booking: Booking): Promise<boolean> {
  const clean = stripRawPayloadForCache(booking);
  const existingIdx = memoryFallbackBookings.findIndex(
    (b) => b.id === clean.id || b.bookingNumber === clean.bookingNumber,
  );
  if (existingIdx >= 0) {
    memoryFallbackBookings = memoryFallbackBookings.map((b, i) => (i === existingIdx ? clean : b));
  } else {
    memoryFallbackBookings = [clean, ...memoryFallbackBookings].sort(compareOfficialReservationOrder);
  }

  const db = await openCacheDb();
  if (!db) return true;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([BOOKINGS_STORE], 'readwrite');
      tx.objectStore(BOOKINGS_STORE).put(clean);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function clearBookingsCache(): Promise<void> {
  memoryFallbackBookings = [];
  memoryFallbackMeta = null;
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([BOOKINGS_STORE, META_STORE], 'readwrite');
      tx.objectStore(BOOKINGS_STORE).clear();
      tx.objectStore(META_STORE).clear();
      tx.oncomplete = () => {
        notifyCrossTabCacheEvent('cleared');
        resolve();
      };
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
