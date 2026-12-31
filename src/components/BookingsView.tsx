import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  columnOrderingFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createSortedRowModel,
  flexRender,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnOrderState,
  type ColumnPinningState,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type SortingState,
} from '@tanstack/react-table';

const bookingsTableFeatures = tableFeatures({
  rowSortingFeature,
  columnVisibilityFeature,
  columnOrderingFeature,
  columnSizingFeature,
  columnResizingFeature,
  columnPinningFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns,
});
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Bookmark,
  Building2,
  CalendarClock,
  Car,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Columns3,
  Copy,
  CreditCard,
  DownloadCloud,
  ExternalLink,
  Filter,
  GripVertical,
  PhoneCall,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  StickyNote,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type {
  AdvancedFilterQuery,
  Booking,
  BookingSectionKey,
  FilterCondition,
  SavedFilter,
  SystemSettings,
} from '../types';
import { ApiError, apiRequest } from '../lib/api';
import {
  BOOKING_STATUS_LABELS,
  CANCELLATION_REASON_UNAVAILABLE,
  EXECUTION_STATUS_LABELS,
  REJECTION_REASON_UNAVAILABLE,
  buildBookingDraft,
  getBookingExtensionEligibility,
  getEffectiveReturnDateIso,
  getRawStatusLabelAr,
  isBookingAwaitingPickup,
  isBookingEligibleForReturn,
  isCreatedBooking,
  isDropoffOverdue,
  isPickupOverdue,
  isVerifiedPickupOrActiveRental,
  resolveOperationalClassification,
} from '../lib/bookingRules';
import {
  copyTextToClipboard,
  getExtensionSummary,
  getOperationalStatusLabel,
} from '../lib/bookingCopy';
import { createEmptyFilterQuery } from '../lib/filters';
import {
  CACHE_SCHEMA_VERSION,
  type CacheMeta,
  type CachePerfSnapshot,
  clearBookingsCache,
  computeCacheHitRate,
  createEmptyPerfSnapshot,
  mergeDeltaIntoBookings,
  queryCachedBookings,
  readBookingsCache,
  replaceBookingsCache,
  saveCacheMeta,
  subscribeCrossTabCacheEvents,
  writeBookingsCacheDelta,
} from '../lib/browserCache';
import { type BookingSortField, OFFICIAL_DEFAULT_SORT } from '../lib/reservationOrder';
import { formatCallNumber } from '../lib/phone';
import {
  formatCountdownClock,
  formatCurrencyEn,
  formatDualZonedTimes,
  formatEnglishDuration,
  formatZonedDateTime,
} from '../lib/time';
import { CreatedReservationsView } from './CreatedReservationsView';
import { ExtendBookingModal, type ExtendBookingResult } from './ExtendBookingModal';
import { GlassConfirmDialog } from './GlassConfirmDialog';
import { GlassDateTimePicker } from './GlassDateTimePicker';
import { GlassDropdown } from './GlassDropdown';
import { TableSkeleton } from './Skeleton';

const TABLE_PREFS_STORAGE_PREFIX = 'topgun.bookings.tablePrefs.v3';

function getTablePrefsStorageKey(section: BookingSectionKey): string {
  return `${TABLE_PREFS_STORAGE_PREFIX}.${section}`;
}

interface PersistedTablePrefs {
  columnVisibility?: ColumnVisibilityState;
  columnOrder?: ColumnOrderState;
  columnSizing?: ColumnSizingState;
  pageSize?: string;
}

function mergeColumnOrder(savedOrder?: ColumnOrderState): ColumnOrderState {
  if (!savedOrder || savedOrder.length === 0) return INITIAL_COLUMN_ORDER;
  const known = new Set(INITIAL_COLUMN_ORDER);
  const filtered = savedOrder.filter((id) => known.has(id) && id !== 'actions');
  const seen = new Set(filtered);
  if (!seen.has('bookingNumber')) {
    filtered.unshift('bookingNumber');
    seen.add('bookingNumber');
  } else {
    const idx = filtered.indexOf('bookingNumber');
    if (idx > 0) {
      filtered.splice(idx, 1);
      filtered.unshift('bookingNumber');
    }
  }
  const missing = INITIAL_COLUMN_ORDER.filter((id) => id !== 'actions' && !seen.has(id));
  return [...filtered, ...missing, 'actions'];
}

function loadTablePrefs(section: BookingSectionKey): PersistedTablePrefs {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getTablePrefsStorageKey(section));
    if (!raw) return {};
    return JSON.parse(raw) as PersistedTablePrefs;
  } catch {
    return {};
  }
}

const DEFAULT_COLUMN_VISIBILITY: ColumnVisibilityState = {
  customerPhone: false,
  branch: false,
  vehicleCategory: false,
  createdAt: false,
  actualPickupAt: false,
  actualDropoffAt: false,
  rawStatus: false,
  extensions: false,
  extensionFees: false,
  baseAmount: false,
  discounts: false,
  taxes: false,
  payment: false,
  paidAmount: false,
  remainingAmount: false,
  paymentStatus: false,
  paymentMethod: false,
  cancellationReason: false,
  rejectionReason: false,
  execution: false,
  lastUpdated: false,
};

const DEFAULT_COLUMN_SIZING: ColumnSizingState = {
  bookingNumber: 195,
  customer: 180,
  customerPhone: 140,
  companyName: 165,
  branch: 140,
  vehicle: 175,
  vehicleCategory: 125,
  createdAt: 175,
  pickup: 215,
  dropoff: 215,
  actualPickupAt: 175,
  actualDropoffAt: 175,
  status: 175,
  rawStatus: 145,
  extensions: 105,
  extensionFees: 120,
  baseAmount: 120,
  discounts: 115,
  taxes: 110,
  payment: 125,
  paidAmount: 120,
  remainingAmount: 120,
  paymentStatus: 125,
  paymentMethod: 125,
  cancellationReason: 190,
  rejectionReason: 190,
  execution: 145,
  lastUpdated: 150,
  actions: 188,
};

const SECTION_TABS: Array<{ key: BookingSectionKey; label: string }> = [
  { key: 'all', label: 'الكل' },
  { key: 'created', label: 'تم الإنشاء' },
  { key: 'pending', label: 'المعلقة' },
  { key: 'awaiting_pickup', label: 'حجوزات الاستلام' },
  { key: 'overdue', label: 'كل المتأخرة' },
  { key: 'overdue_current', label: 'متأخر الشهر الحالي' },
  { key: 'overdue_historical', label: 'الأشهر الماضية' },
  { key: 'overdue_pickup', label: 'تأخر الاستلام' },
  { key: 'overdue_dropoff', label: 'تأخر التسليم' },
  { key: 'auto_extended', label: 'الممتدة' },
];

const FIELD_LABELS: Partial<Record<FilterCondition['field'], string>> = {
  bookingNumber: 'رقم الحجز',
  officialStatus: 'الحالة الرسمية (API)',
  customerName: 'اسم العميل',
  customerPhone: 'رقم الجوال',
  customerNationalId: 'رقم الهوية',
  companyName: 'شركة التأجير',
  bookingStatus: 'حالة الحجز',
  vehicleBranch: 'الفرع',
  paymentStatus: 'حالة الدفع',
  paymentMethod: 'طريقة الدفع',
  cancellationReason: 'سبب الإلغاء',
  rejectionReason: 'سبب الرفض',
};

const OPERATOR_LABELS: Record<FilterCondition['operator'], string> = {
  contains: 'يحتوي',
  equals: 'يساوي',
  not_equals: 'لا يساوي',
};

const COLUMN_LABELS: Record<string, string> = {
  bookingNumber: 'رقم الحجز والحالة الرسمية',
  customer: 'العميل',
  customerPhone: 'رقم الجوال',
  companyName: 'شركة التأجير',
  branch: 'الفرع',
  vehicle: 'المركبة',
  vehicleCategory: 'فئة المركبة',
  createdAt: 'تاريخ الإنشاء',
  pickup: 'الاستلام',
  dropoff: 'التسليم',
  actualPickupAt: 'الاستلام الفعلي',
  actualDropoffAt: 'التسليم الفعلي',
  status: 'الحالة التشغيلية',
  rawStatus: 'الحالة الرسمية (API)',
  extensions: 'التمديدات',
  extensionFees: 'رسوم التمديد',
  baseAmount: 'السعر الأساسي',
  discounts: 'الخصم',
  taxes: 'الضريبة',
  payment: 'الإجمالي',
  paidAmount: 'المدفوع',
  remainingAmount: 'المتبقي',
  paymentStatus: 'حالة الدفع',
  paymentMethod: 'طريقة الدفع',
  cancellationReason: 'سبب الإلغاء الرسمي',
  rejectionReason: 'سبب الرفض الرسمي',
  execution: 'التنفيذ',
  lastUpdated: 'آخر تحديث',
  actions: 'الإجراءات',
};

const INITIAL_COLUMN_ORDER = [
  'bookingNumber',
  'customer',
  'companyName',
  'vehicle',
  'pickup',
  'dropoff',
  'status',
  'rawStatus',
  'customerPhone',
  'branch',
  'vehicleCategory',
  'createdAt',
  'actualPickupAt',
  'actualDropoffAt',
  'extensions',
  'extensionFees',
  'baseAmount',
  'discounts',
  'taxes',
  'payment',
  'paidAmount',
  'remainingAmount',
  'paymentStatus',
  'paymentMethod',
  'cancellationReason',
  'rejectionReason',
  'execution',
  'lastUpdated',
  'actions',
];

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  paid: 'مدفوع',
  partial: 'مدفوع جزئياً',
  unpaid: 'غير مدفوع',
  refunded: 'مسترد',
};

function getStatusBadgeMeta(b: Booking, now: Date): {
  label: string;
  badgeClass: string;
  dotClass: string;
  proximityText: string | null;
  proximityTone: 'urgent' | 'warning' | 'info' | 'neutral';
  isDelayed: boolean;
} {
  if (isCreatedBooking(b)) {
    return {
      label: 'تم الإنشاء',
      badgeClass:
        'border-sky-500/35 bg-sky-500/12 text-sky-800 dark:border-sky-400/35 dark:bg-sky-500/15 dark:text-sky-300',
      dotClass: 'bg-sky-500 dark:bg-sky-400',
      proximityText: null,
      proximityTone: 'neutral',
      isDelayed: false,
    };
  }

  const nowMs = now.getTime();
  const pickupMs = new Date(b.pickupAt).getTime();
  const dropoffMs = new Date(getEffectiveReturnDateIso(b)).getTime();
  const pOver = isPickupOverdue(b, now);
  const dOver = isDropoffOverdue(b, now);

  if (pOver || dOver) {
    const overdueMs = Math.max(0, nowMs - (pOver ? pickupMs : dropoffMs));
    return {
      label: pOver ? 'تأخر استلام' : 'تأخر تسليم',
      badgeClass:
        'border-[#df2531]/40 bg-[#df2531]/14 text-[#b91c26] dark:border-[#df2531]/45 dark:bg-[#df2531]/18 dark:text-[#ff9299]',
      dotClass: 'bg-[#df2531]',
      proximityText: Number.isFinite(overdueMs) && overdueMs > 0 ? `-${formatEnglishDuration(overdueMs)}` : null,
      proximityTone: 'urgent',
      isDelayed: true,
    };
  }

  let proximityText: string | null = null;
  let proximityTone: 'urgent' | 'warning' | 'info' | 'neutral' = 'neutral';

  if (b.bookingStatus !== 'completed' && b.bookingStatus !== 'cancelled' && b.bookingStatus !== 'rejected') {
    if (isBookingAwaitingPickup(b) && Number.isFinite(pickupMs)) {
      const delta = pickupMs - nowMs;
      if (delta > 0 && delta <= 24 * 3600_000) {
        proximityText =
          delta <= 3600_000 ? `Pickup ${formatCountdownClock(delta)}` : `Pickup in ${formatEnglishDuration(delta)}`;
        proximityTone = delta <= 3600_000 ? 'warning' : 'info';
      }
    } else if (isBookingEligibleForReturn(b) && Number.isFinite(dropoffMs)) {
      const delta = dropoffMs - nowMs;
      if (delta > 0 && delta <= 24 * 3600_000) {
        proximityText =
          delta <= 3600_000 ? `Return ${formatCountdownClock(delta)}` : `Return in ${formatEnglishDuration(delta)}`;
        proximityTone = delta <= 3600_000 ? 'warning' : 'info';
      }
    }
  }

  if (resolveOperationalClassification(b) === 'PICKED_UP') {
    return {
      label: 'تم الاستلام',
      badgeClass:
        'border-[#3cc4b4]/45 bg-[#3cc4b4]/16 text-teal-800 dark:border-[#3cc4b4]/45 dark:bg-[#3cc4b4]/18 dark:text-[#7ee8d0]',
      dotClass: 'bg-[#3cc4b4]',
      proximityText,
      proximityTone,
      isDelayed: false,
    };
  }

  if (resolveOperationalClassification(b) === 'AWAITING_PICKUP') {
    return {
      label: 'بانتظار الاستلام',
      badgeClass:
        'border-emerald-500/32 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-500/14 dark:text-[#6ee7b7]',
      dotClass: 'bg-emerald-500 dark:bg-emerald-400',
      proximityText,
      proximityTone,
      isDelayed: false,
    };
  }

  switch (b.bookingStatus) {
    case 'confirmed':
      return {
        label: 'مؤكد',
        badgeClass:
          'border-emerald-500/32 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-500/14 dark:text-[#6ee7b7]',
        dotClass: 'bg-emerald-500 dark:bg-emerald-400',
        proximityText,
        proximityTone,
        isDelayed: false,
      };
    case 'active':
      return {
        label: 'نشط',
        badgeClass:
          'border-[#3cc4b4]/38 bg-[#3cc4b4]/14 text-teal-800 dark:border-[#3cc4b4]/42 dark:bg-[#3cc4b4]/16 dark:text-[#7ee8d0]',
        dotClass: 'bg-[#3cc4b4]',
        proximityText,
        proximityTone,
        isDelayed: false,
      };
    case 'pending':
      return {
        label: 'قيد الانتظار',
        badgeClass:
          'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-300',
        dotClass: 'bg-amber-500 dark:bg-amber-400',
        proximityText,
        proximityTone,
        isDelayed: false,
      };
    case 'completed':
      return {
        label: 'مكتمل',
        badgeClass:
          'border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/28 dark:bg-emerald-500/10 dark:text-emerald-300',
        dotClass: 'bg-emerald-500',
        proximityText: null,
        proximityTone: 'neutral',
        isDelayed: false,
      };
    case 'cancelled':
      return {
        label: 'ملغي',
        badgeClass:
          'border-zinc-400/35 bg-zinc-500/12 text-zinc-700 dark:border-zinc-500/35 dark:bg-zinc-500/14 dark:text-zinc-300',
        dotClass: 'bg-zinc-400',
        proximityText: null,
        proximityTone: 'neutral',
        isDelayed: false,
      };
    case 'rejected':
      return {
        label: 'مرفوض',
        badgeClass:
          'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-300',
        dotClass: 'bg-rose-500',
        proximityText: null,
        proximityTone: 'neutral',
        isDelayed: false,
      };
    case 'created':
    default:
      return {
        label: 'تم الإنشاء',
        badgeClass:
          'border-sky-500/35 bg-sky-500/12 text-sky-800 dark:border-sky-400/35 dark:bg-sky-500/15 dark:text-sky-300',
        dotClass: 'bg-sky-500 dark:bg-sky-400',
        proximityText: null,
        proximityTone: 'neutral',
        isDelayed: false,
      };
  }
}

const PAGE_SIZE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '10', label: '10' },
  { value: '25', label: '25' },
  { value: '50', label: '50' },
  { value: '100', label: '100' },
  { value: '200', label: '200' },
  { value: 'all', label: 'الكل' },
];

interface BookingsViewProps {
  activeSection: BookingSectionKey;
  onChangeSection: (section: BookingSectionKey) => void;
  settings: SystemSettings;
  onOpenBooking: (bookingId: string, preview?: Booking) => void;
  onOpenCustomer?: (customerId: string) => void;
  onOpenIntegration?: () => void;
  onSyncCompleted?: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  refreshTick: number;
}

export function BookingsView({
  activeSection,
  onChangeSection,
  settings,
  onOpenBooking,
  onOpenCustomer,
  onOpenIntegration,
  onSyncCompleted,
  onToast,
  refreshTick,
}: BookingsViewProps) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [sectionCounts, setSectionCounts] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [displayedCount, setDisplayedCount] = useState(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [initialPrefs] = useState<PersistedTablePrefs>(() => loadTablePrefs(activeSection));
  const prefsSectionRef = useRef<BookingSectionKey>(activeSection);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [tableScrollTop, setTableScrollTop] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<string>(
    initialPrefs.pageSize ?? String(settings.general.defaultPageSize ?? 25),
  );
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);

  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState<BookingSortField>(OFFICIAL_DEFAULT_SORT.sortBy);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(OFFICIAL_DEFAULT_SORT.sortDir);

  // Persistent IndexedDB browser cache & real performance metrics (NO tokens/secrets stored)
  const cachedAllRef = useRef<Booking[]>([]);
  const cacheMetaRef = useRef<CacheMeta | null>(null);
  const cacheBootedRef = useRef(false);
  const syncInFlightRef = useRef(false);
  const mountStartedAtRef = useRef<number>(typeof performance !== 'undefined' ? performance.now() : 0);
  const [cacheRevisionTick, setCacheRevisionTick] = useState(0);
  const [bgSyncState, setBgSyncState] = useState<'idle' | 'checking' | 'updating' | 'offline'>('idle');
  const [lastCacheCheckAt, setLastCacheCheckAt] = useState<string | null>(null);
  const [perfMetrics, setPerfMetrics] = useState<CachePerfSnapshot>(() => createEmptyPerfSnapshot());

  // Instant Booking Number Lookup & Source Pull state
  const [pullingAll, setPullingAll] = useState(false);
  const [pullError, setPullError] = useState<{
    message: string;
    hint?: string;
    httpStatus?: number;
  } | null>(null);
  const [lastFullPullAt, setLastFullPullAt] = useState<string | null>(null);
  const [localRefreshTick, setLocalRefreshTick] = useState(0);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupResult, setLookupResult] = useState<{
    booking?: Booking;
    notFoundLocal?: boolean;
    pulledFromSource?: boolean;
    searchedNumber?: string;
  } | null>(null);

  // Advanced Filter Drawer & Saved Filters
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState<AdvancedFilterQuery>(createEmptyFilterQuery());
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [filterName, setFilterName] = useState('');
  const [filterShared, setFilterShared] = useState(false);

  // TanStack Table states (clean balanced default columns + toggleable advanced columns)
  const [showColumnsMenu, setShowColumnsMenu] = useState(false);
  const [columnSearch, setColumnSearch] = useState('');
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(() => new Set());
  const toggleExpandRow = useCallback((id: string) => {
    setExpandedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>(() => ({
    ...DEFAULT_COLUMN_VISIBILITY,
    ...(initialPrefs.columnVisibility ?? {}),
  }));
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>(() =>
    mergeColumnOrder(initialPrefs.columnOrder),
  );
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(() => ({
    ...DEFAULT_COLUMN_SIZING,
    ...(initialPrefs.columnSizing ?? {}),
  }));
  const [columnPinning, setColumnPinning] = useState<ColumnPinningState>({
    start: ['bookingNumber'],
    end: [],
  });
  const [draggedColumnId, setDraggedColumnId] = useState<string | null>(null);

  // Load saved column preferences when switching sections
  useEffect(() => {
    if (prefsSectionRef.current === activeSection) return;
    const saved = loadTablePrefs(activeSection);
    prefsSectionRef.current = activeSection;
    setColumnVisibility({
      ...DEFAULT_COLUMN_VISIBILITY,
      ...(saved.columnVisibility ?? {}),
    });
    setColumnOrder(mergeColumnOrder(saved.columnOrder));
    setColumnSizing({
      ...DEFAULT_COLUMN_SIZING,
      ...(saved.columnSizing ?? {}),
    });
    if (saved.pageSize) {
      setPageSize(saved.pageSize);
    }
    setTableScrollTop(0);
    if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0;
  }, [activeSection]);

  // Persist table layout & page size preferences per section in localStorage
  useEffect(() => {
    if (prefsSectionRef.current !== activeSection) return;
    try {
      const payload: PersistedTablePrefs = {
        columnVisibility,
        columnOrder,
        columnSizing,
        pageSize,
      };
      window.localStorage.setItem(getTablePrefsStorageKey(activeSection), JSON.stringify(payload));
    } catch {
      // ignore quota/private-mode errors
    }
  }, [activeSection, columnVisibility, columnOrder, columnSizing, pageSize]);

  const resetTablePrefs = () => {
    setColumnVisibility(DEFAULT_COLUMN_VISIBILITY);
    setColumnOrder(INITIAL_COLUMN_ORDER);
    setColumnSizing(DEFAULT_COLUMN_SIZING);
    setPageSize(String(settings.general.defaultPageSize ?? 25));
    setPage(1);
    onToast('تمت إعادة ضبط أعمدة هذا القسم وتفضيلاته', 'info');
  };

  const handleExportCsv = () => {
    if (bookings.length === 0) {
      onToast('لا توجد حجوزات لتصديرها ضمن الفلتر الحالي', 'info');
      return;
    }
    const headers = [
      'رقم الحجز',
      'الحالة الأصلية',
      'الحالة التشغيلية',
      'العميل',
      'الجوال',
      'شركة التأجير',
      'الفرع',
      'المركبة',
      'تاريخ الإنشاء',
      'الاستلام',
      'التسليم',
      'الاستلام الفعلي',
      'التسليم الفعلي',
      'عدد التمديدات',
      'رسوم التمديد',
      'السعر الأساسي',
      'الخصم',
      'الضريبة',
      'الإجمالي',
      'المدفوع',
      'المتبقي',
      'حالة الدفع',
      'طريقة الدفع',
      'العملة',
      'سبب الإلغاء الرسمي',
      'سبب الرفض الرسمي',
    ];
    const csvEscape = (val: unknown) => {
      const s = String(val ?? '');
      return `"${s.replaceAll('"', '""')}"`;
    };
    const rows = bookings.map((b) => {
      const op = getOperationalStatusLabel(b, now);
      const ext = getExtensionSummary(b);
      return [
        b.bookingNumber,
        b.officialStatus ?? b.rawStatus ?? 'غير متوفر',
        op.label,
        b.customerName,
        b.customerPhone,
        b.vehicle?.companyName ?? 'غير متوفر',
        b.vehicle?.branch ?? 'غير متوفر',
        [b.vehicle?.make, b.vehicle?.model, b.vehicle?.year].filter(Boolean).join(' ') || 'غير متوفر',
        b.hasMissingCreatedAt ? 'غير متوفر' : formatZonedDateTime(b.createdAt, tz, false, clockFormat),
        b.hasMissingPickupAt ? 'غير متوفر' : formatZonedDateTime(b.pickupAt, tz, false, clockFormat),
        b.hasMissingDropoffAt ? 'غير متوفر' : formatZonedDateTime(b.dropoffAt, tz, false, clockFormat),
        b.actualPickupAt ? formatZonedDateTime(b.actualPickupAt, tz, false, clockFormat) : 'غير متوفر',
        b.actualDropoffAt ? formatZonedDateTime(b.actualDropoffAt, tz, false, clockFormat) : 'غير متوفر',
        ext.count,
        b.payment?.extensionFee ?? 'غير متوفر',
        b.payment?.baseAmount ?? 'غير متوفر',
        b.payment?.discountAmount ?? 'غير متوفر',
        b.payment?.taxAmount ?? 'غير متوفر',
        b.payment?.totalAmount ?? 'غير متوفر',
        b.payment?.paidAmount ?? 'غير متوفر',
        b.payment?.remainingAmount ?? 'غير متوفر',
        b.payment?.paymentStatus
          ? PAYMENT_STATUS_LABELS[b.payment.paymentStatus] ?? b.payment.paymentStatus
          : b.payment?.paymentStatusRaw ?? 'غير متوفر',
        b.payment?.paymentMethod ?? 'غير متوفر',
        b.payment?.currency ?? 'غير متوفر',
        b.bookingStatus === 'cancelled'
          ? b.cancellation?.reason?.trim() || CANCELLATION_REASON_UNAVAILABLE
          : '',
        b.bookingStatus === 'rejected'
          ? b.rejection?.reason?.trim() || REJECTION_REASON_UNAVAILABLE
          : '',
      ]
        .map(csvEscape)
        .join(',');
    });
    const csvContent = `\uFEFF${headers.map(csvEscape).join(',')}\n${rows.join('\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `top-gun-bookings-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    onToast(`تم تصدير ${bookings.length} حجز إلى ملف CSV`, 'success');
  };

  const tz = settings.schedule.primaryTimezone;
  const tzDisplay = settings.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings.schedule.clockFormat ?? '24h';
  const compact = settings.general.tableDensity === 'compact';
  const [nowTick, setNowTick] = useState(() => Date.now());
  const now = useMemo(() => new Date(nowTick), [nowTick]);
  const nowRef = useRef<Date>(now);
  nowRef.current = now;

  // Compute whether any visible booking has an imminent (< 1h) pickup/dropoff without resetting timers every tick
  const hasImminent = useMemo(() => {
    const currentMs = Date.now();
    return bookings.some((b) => {
      if (b.bookingStatus === 'completed' || b.bookingStatus === 'cancelled' || b.bookingStatus === 'rejected') {
        return false;
      }
      const pDelta = new Date(b.pickupAt).getTime() - currentMs;
      const dDelta = new Date(b.dropoffAt).getTime() - currentMs;
      return (pDelta > 0 && pDelta <= 3600_000) || (dDelta > 0 && dDelta <= 3600_000);
    });
  }, [bookings]);

  // Keep real-data countdown clocks ticking only while tab is visible.
  useEffect(() => {
    const intervalMs = hasImminent ? 1000 : 30_000;
    const timer = window.setInterval(() => {
      if (!document.hidden) setNowTick(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [hasImminent]);

  // Update tick strictly on explicit external refreshTick — never on `bookings` (prevents infinite render loop)
  useEffect(() => {
    setNowTick(Date.now());
  }, [refreshTick]);

  // Debounce text search so typing never triggers redundant requests or UI jank
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchText);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const applyLocalCacheView = useCallback(
    (sourceList: Booking[]) => {
      const hasAdvFilter =
        filterQuery.conditions.some((c) => c.value.trim()) ||
        Boolean(filterQuery.createdRange.from || filterQuery.createdRange.to) ||
        Boolean(filterQuery.pickupRange.from || filterQuery.pickupRange.to) ||
        Boolean(filterQuery.dropoffRange.from || filterQuery.dropoffRange.to);

      const res = queryCachedBookings(sourceList, {
        section: activeSection,
        search: debouncedSearch,
        sortBy,
        sortDir,
        page,
        pageSize,
        filter: hasAdvFilter ? filterQuery : null,
        timezone: tz,
        weekStartDay: settings.schedule.weekStartDay,
        now: nowRef.current,
      });

      setBookings(res.items);
      setTotal(res.total);
      setDisplayedCount(res.displayedCount);
      setLastUpdatedAt(res.lastUpdatedAt);
      setTotalPages(res.totalPages);
      setSectionCounts(res.sectionCounts);
    },
    [activeSection, debouncedSearch, sortBy, sortDir, page, pageSize, filterQuery, tz, settings.schedule.weekStartDay],
  );

  // Immediately render from persistent IndexedDB cache on mount before network returns
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cached = await readBookingsCache();
      if (cancelled) return;
      cachedAllRef.current = cached.bookings;
      cacheMetaRef.current = cached.meta;
      cacheBootedRef.current = true;

      const initialElapsed =
        typeof performance !== 'undefined'
          ? Math.max(1, Math.round(performance.now() - mountStartedAtRef.current))
          : 0;

      if (cached.bookings.length > 0 && !cached.expired) {
        const prevPerf = cached.meta?.perfStats ?? createEmptyPerfSnapshot();
        const nextHits = prevPerf.cacheHits + 1;
        const nextPerf: CachePerfSnapshot = {
          ...prevPerf,
          initialLoadMs: prevPerf.initialLoadMs ?? initialElapsed,
          lastCacheReadMs: cached.readMs,
          cachedRecordCount: cached.bookings.length,
          cacheHits: nextHits,
          cacheHitRate: computeCacheHitRate(nextHits, prevPerf.cacheMisses),
        };
        setPerfMetrics(nextPerf);
        setLastCacheCheckAt(cached.meta?.lastCheckedAt ?? cached.meta?.lastSuccessfulSyncAt ?? null);
        setCacheRevisionTick((t) => t + 1);
        setLoading(false);
      } else if (cached.meta?.perfStats) {
        setPerfMetrics(cached.meta.perfStats);
      }

      // If cache was corrupted/reordered during validation, trigger full delta check
      void runBackgroundDeltaSync(cached.validation.needsFullRebuild || cached.expired);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Instant local query whenever filters, sort, section, page, debounced search, or cache version changes
  useEffect(() => {
    if (cachedAllRef.current.length > 0) {
      applyLocalCacheView(cachedAllRef.current);
      setLoading(false);
    }
  }, [cacheRevisionTick, applyLocalCacheView]);

  const runBackgroundDeltaSync = useCallback(
    async (forceFull = false) => {
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      setBgSyncState(cachedAllRef.current.length > 0 ? 'checking' : 'updating');

      try {
        const prevMeta = cacheMetaRef.current;
        const qs = new URLSearchParams();
        if (!forceFull && prevMeta?.serverRevision && cachedAllRef.current.length > 0) {
          qs.set('version', prevMeta.serverRevision);
          qs.set('count', String(cachedAllRef.current.length));
        }
        if (!forceFull && prevMeta?.lastSuccessfulSyncAt) {
          qs.set('since', prevMeta.lastSuccessfulSyncAt);
        }
        if (forceFull) qs.set('full', '1');

        const apiStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const delta = await apiRequest<{
          unchanged: boolean;
          mode: 'none' | 'delta' | 'full';
          version: string;
          total: number;
          changedBookings?: Booking[];
          allIds?: string[];
          removedIds?: string[];
          sectionCounts: Record<string, number>;
          lastUpdatedAt: string | null;
          serverTimeUtc: string;
          queryLatencyMs: number;
        }>(`/api/bookings/delta?${qs.toString()}`);
        const apiMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - apiStart));
        const refreshMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));
        const nowIso = delta.serverTimeUtc || new Date().toISOString();

        setLastCacheCheckAt(nowIso);

        if (delta.unchanged && cachedAllRef.current.length > 0) {
          setSectionCounts(delta.sectionCounts);
          setLastUpdatedAt(delta.lastUpdatedAt ?? null);
          setPerfMetrics((prev) => {
            const nextHits = prev.cacheHits + 1;
            const nextPerf: CachePerfSnapshot = {
              ...prev,
              lastApiLatencyMs: apiMs,
              lastBackgroundRefreshMs: refreshMs,
              cachedRecordCount: cachedAllRef.current.length,
              lastChangedCount: 0,
              lastAddedCount: 0,
              lastUnchangedCount: cachedAllRef.current.length,
              cacheHits: nextHits,
              cacheHitRate: computeCacheHitRate(nextHits, prev.cacheMisses),
            };
            const nextMeta: CacheMeta = {
              key: 'cache_state',
              schemaVersion: CACHE_SCHEMA_VERSION,
              serverRevision: delta.version,
              lastSuccessfulSyncAt: prevMeta?.lastSuccessfulSyncAt ?? nowIso,
              lastCheckedAt: nowIso,
              lastCacheUpdatedAt: prevMeta?.lastCacheUpdatedAt ?? nowIso,
              lastServerCount: delta.total,
              sortRule: 'official:desc',
              perfStats: nextPerf,
            };
            cacheMetaRef.current = nextMeta;
            void saveCacheMeta(nextMeta);
            return nextPerf;
          });
          setBgSyncState('idle');
          setLoading(false);
          return;
        }

        setBgSyncState('updating');
        const incoming = delta.changedBookings ?? [];
        const removedIdSet = new Set<string>(delta.removedIds ?? []);
        if (delta.mode === 'delta' && Array.isArray(delta.allIds)) {
          const validIds = new Set(delta.allIds);
          for (const existing of cachedAllRef.current) {
            if (!validIds.has(existing.id)) removedIdSet.add(existing.id);
          }
        }
        const removedIds = Array.from(removedIdSet);

        let nextList: Booking[];
        let addedCount = 0;
        let updatedCount = 0;
        let unchangedCount = 0;

        if (delta.mode === 'full') {
          const mergeRes = mergeDeltaIntoBookings([], incoming, []);
          nextList = mergeRes.merged;
          addedCount = Math.max(0, nextList.length - cachedAllRef.current.length);
          updatedCount = Math.min(nextList.length, incoming.length) - addedCount;
          unchangedCount = 0;
        } else {
          const mergeRes = mergeDeltaIntoBookings(cachedAllRef.current, incoming, removedIds);
          nextList = mergeRes.merged;
          addedCount = mergeRes.added;
          updatedCount = mergeRes.updated;
          unchangedCount = mergeRes.unchanged;
        }

        cachedAllRef.current = nextList;
        setCacheRevisionTick((t) => t + 1);

        const initialElapsed =
          typeof performance !== 'undefined'
            ? Math.max(1, Math.round(performance.now() - mountStartedAtRef.current))
            : null;

        setPerfMetrics((prev) => {
          const isMiss = prev.cachedRecordCount === 0 || delta.mode === 'full';
          const nextHits = isMiss ? prev.cacheHits : prev.cacheHits + 1;
          const nextMisses = isMiss ? prev.cacheMisses + 1 : prev.cacheMisses;
          const nextPerf: CachePerfSnapshot = {
            ...prev,
            initialLoadMs: prev.initialLoadMs ?? initialElapsed,
            lastApiLatencyMs: apiMs,
            lastBackgroundRefreshMs: refreshMs,
            cachedRecordCount: nextList.length,
            lastChangedCount: updatedCount,
            lastAddedCount: addedCount,
            lastUnchangedCount: unchangedCount,
            cacheHits: nextHits,
            cacheMisses: nextMisses,
            cacheHitRate: computeCacheHitRate(nextHits, nextMisses),
          };
          const nextMeta: CacheMeta = {
            key: 'cache_state',
            schemaVersion: CACHE_SCHEMA_VERSION,
            serverRevision: delta.version,
            lastSuccessfulSyncAt: nowIso,
            lastCheckedAt: nowIso,
            lastCacheUpdatedAt: nowIso,
            lastServerCount: delta.total,
            sortRule: 'official:desc',
            perfStats: nextPerf,
          };
          cacheMetaRef.current = nextMeta;
          if (delta.mode === 'full') {
            void replaceBookingsCache(nextList, nextMeta);
          } else {
            void writeBookingsCacheDelta({ changed: incoming, removedIds, meta: nextMeta });
          }
          return nextPerf;
        });

        setLastUpdatedAt(delta.lastUpdatedAt ?? nowIso);
        setBgSyncState('idle');
        setLoading(false);
      } catch {
        // Keep valid IndexedDB cache intact on transient API disconnects / offline states
        setBgSyncState('offline');
        setLoading(false);
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [],
  );

  // Kept for callers that trigger refresh after sync/delete/filter actions
  const fetchBookings = useCallback(async () => {
    await runBackgroundDeltaSync(false);
  }, [runBackgroundDeltaSync]);

  const fetchSavedFilters = useCallback(async () => {
    try {
      const data = await apiRequest<{ filters: SavedFilter[] }>('/api/filters');
      setSavedFilters(data.filters);
    } catch {
      // non-fatal
    }
  }, []);

  // Re-check delta in background on external refreshTick (without clearing valid cache)
  useEffect(() => {
    if (!cacheBootedRef.current) return;
    void runBackgroundDeltaSync(false);
  }, [refreshTick, runBackgroundDeltaSync]);

  // Automatic periodic background check while tab is visible (60s) + instant check on tab regain
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden && cacheBootedRef.current) {
        void runBackgroundDeltaSync(false);
      }
    };
    const timer = window.setInterval(onVisible, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [runBackgroundDeltaSync]);

  // Cross-tab cache synchronization via BroadcastChannel / localStorage fallback
  useEffect(() => {
    return subscribeCrossTabCacheEvents((evt) => {
      if (evt.type === 'cleared') {
        cachedAllRef.current = [];
        cacheMetaRef.current = null;
        setCacheRevisionTick((t) => t + 1);
        void runBackgroundDeltaSync(true);
        return;
      }
      if (
        (evt.type === 'updated' || evt.type === 'sync_finished') &&
        evt.revision !== cacheMetaRef.current?.serverRevision
      ) {
        void readBookingsCache().then(({ bookings: fresh, meta }) => {
          if (fresh.length > 0) {
            cachedAllRef.current = fresh;
            cacheMetaRef.current = meta;
            setCacheRevisionTick((t) => t + 1);
          } else {
            void runBackgroundDeltaSync(false);
          }
        });
      }
    });
  }, [runBackgroundDeltaSync]);

  useEffect(() => {
    fetchSavedFilters();
  }, [fetchSavedFilters]);

  const handleInstantLookup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const num = searchText.trim();
    if (!num) return;
    setLookupLoading(true);
    setLookupResult(null);
    try {
      const res = await apiRequest<{
        found: boolean;
        booking?: Booking;
      }>(`/api/bookings/lookup/${encodeURIComponent(num)}`);

      if (res.found && res.booking) {
        setLookupResult({
          booking: res.booking,
          searchedNumber: num,
        });
      } else {
        setLookupResult({
          notFoundLocal: true,
          searchedNumber: num,
        });
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر البحث برقم الحجز', 'error');
    } finally {
      setLookupLoading(false);
    }
  };

  const handlePullFromSource = async (bookingNumber: string) => {
    setLookupLoading(true);
    try {
      const res = await apiRequest<{ booking?: Booking }>('/api/sync/trigger', {
        method: 'POST',
        body: JSON.stringify({ type: 'single', targetParam: bookingNumber }),
      });
      if (res.booking) {
        setLookupResult({
          booking: res.booking,
          pulledFromSource: true,
          searchedNumber: bookingNumber,
        });
        onToast(`تم جلب الحجز #${res.booking.bookingNumber} وحفظه بنجاح`, 'success');
        fetchBookings();
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر جلب الحجز من المصدر', 'error');
    } finally {
      setLookupLoading(false);
    }
  };

  const addCondition = () => {
    const newCond: FilterCondition = {
      id: `cond_${Date.now()}`,
      field: 'customerName',
      operator: 'contains',
      value: '',
    };
    setFilterQuery((prev) => ({ ...prev, conditions: [...prev.conditions, newCond] }));
  };

  const saveCurrentFilter = async () => {
    if (filterName.trim().length < 2) {
      onToast('أدخل اسماً واضحاً للفلتر', 'error');
      return;
    }
    try {
      await apiRequest('/api/filters', {
        method: 'POST',
        body: JSON.stringify({ name: filterName.trim(), shared: filterShared, query: filterQuery }),
      });
      setFilterName('');
      onToast('تم حفظ الفلتر للوصول السريع لاحقاً', 'success');
      fetchSavedFilters();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر حفظ الفلتر', 'error');
    }
  };

  const [pendingDeleteFilter, setPendingDeleteFilter] = useState<SavedFilter | null>(null);
  const [confirmDeleteAllOpen, setConfirmDeleteAllOpen] = useState(false);
  const [extendingBooking, setExtendingBooking] = useState<Booking | null>(null);
  const pullingAllRef = useRef(false);

  const totalAllBookingsCount = sectionCounts.all ?? total;

  const confirmDeleteFilter = async () => {
    if (!pendingDeleteFilter) return;
    try {
      await apiRequest(`/api/filters/${pendingDeleteFilter.id}`, { method: 'DELETE' });
      onToast('تم حذف الفلتر المحفوظ', 'info');
      await fetchSavedFilters();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر حذف الفلتر';
      onToast(msg, 'error');
      throw err;
    }
  };

  const handlePullAllBookings = async () => {
    if (pullingAllRef.current) return;
    pullingAllRef.current = true;
    setPullingAll(true);
    setPullError(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        added?: number;
        updated?: number;
        unchanged?: number;
        pagesFetched?: number;
        syncedAt?: string;
        truncated?: boolean;
        warnings?: string[];
        error?: string;
        hint?: string;
        httpStatus?: number;
      }>('/api/bookings/sync', { method: 'POST' });

      setPage(1);
      setLastFullPullAt(res.syncedAt ?? new Date().toISOString());
      setLocalRefreshTick((t) => t + 1);
      await fetchBookings();
      onSyncCompleted?.();

      if (res.truncated || res.ok === false) {
        const warningText =
          res.warnings && res.warnings.length > 0
            ? res.warnings.join(' | ')
            : res.error ?? 'لم يكتمل سحب جميع الصفحات من Rental Gate.';
        setPullError({
          message: `تم سحب جزئي غير مكتمل (${res.pagesFetched ?? 0} صفحة): ${warningText}`,
          hint: res.hint ?? 'تم حفظ السجلات المستلمة دون حذف أي سجل محلي أو اعتماد النقطة المرجعية.',
          httpStatus: res.httpStatus,
        });
        onToast(
          `تنبيه: السحب غير مكتمل (${res.added ?? 0} جديد، ${res.updated ?? 0} محدث، ${res.pagesFetched ?? 0} صفحة) — راجع التنبيه`,
          'error',
        );
      } else {
        onToast(
          `تم سحب جميع الحجوزات: ${res.added ?? 0} جديد، ${res.updated ?? 0} محدث، ${res.unchanged ?? 0} دون تغيير (${res.pagesFetched ?? 1} صفحة)`,
          'success',
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذّر سحب الحجوزات من RentalGate حالياً';
      const errData =
        err instanceof ApiError && err.data && typeof err.data === 'object'
          ? (err.data as Record<string, unknown>)
          : null;
      const hint = typeof errData?.hint === 'string' ? errData.hint : undefined;
      const httpStatus =
        err instanceof ApiError
          ? typeof errData?.httpStatus === 'number'
            ? errData.httpStatus
            : err.status
          : undefined;
      setPullError({ message, hint, httpStatus });
      onToast('تعذّر سحب الحجوزات من المصدر — راجع التنبيه أعلى القائمة', 'error');
    } finally {
      pullingAllRef.current = false;
      setPullingAll(false);
    }
  };

  const handleRefreshList = async () => {
    setLocalRefreshTick((t) => t + 1);
    await fetchBookings();
    onToast('تم تحديث قائمة الحجوزات', 'info');
  };

  const handleDeleteAllBookings = async () => {
    try {
      const res = await apiRequest<{ ok: boolean; deletedCount: number }>('/api/bookings', {
        method: 'DELETE',
      });
      await clearBookingsCache();
      cachedAllRef.current = [];
      cacheMetaRef.current = null;
      setBookings([]);
      setTotal(0);
      setDisplayedCount(0);
      setSectionCounts({});
      setPerfMetrics(createEmptyPerfSnapshot());
      setPage(1);
      setSelectedRowIds(new Set());
      setExpandedRowIds(new Set());
      setLookupResult(null);
      setPullError(null);
      setLocalRefreshTick((t) => t + 1);
      await runBackgroundDeltaSync(true);
      onSyncCompleted?.();
      onToast(`تم حذف جميع الحجوزات (${res.deletedCount}) بنجاح`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر حذف الحجوزات حالياً';
      onToast(msg, 'error');
      throw err;
    }
  };

  const activeFilterChips = useMemo(() => {
    const chips: Array<{ id: string; label: string; onRemove: () => void }> = [];

    if (searchText.trim()) {
      chips.push({
        id: 'search',
        label: `بحث: ${searchText.trim()}`,
        onRemove: () => {
          setSearchText('');
          setLookupResult(null);
          setPage(1);
        },
      });
    }

    filterQuery.conditions
      .filter((c) => c.value.trim())
      .forEach((c) => {
        chips.push({
          id: c.id,
          label: `${FIELD_LABELS[c.field] ?? c.field} ${OPERATOR_LABELS[c.operator]} "${c.value}"`,
          onRemove: () => {
            setFilterQuery((prev) => ({
              ...prev,
              conditions: prev.conditions.filter((item) => item.id !== c.id),
            }));
            setPage(1);
          },
        });
      });

    const dateGroups: Array<{ key: 'createdRange' | 'pickupRange' | 'dropoffRange'; label: string }> = [
      { key: 'createdRange', label: 'الإنشاء' },
      { key: 'pickupRange', label: 'الاستلام' },
      { key: 'dropoffRange', label: 'التسليم' },
    ];
    dateGroups.forEach((grp) => {
      const range = filterQuery[grp.key];
      if (range.from || range.to) {
        chips.push({
          id: grp.key,
          label: `${grp.label}: ${range.from ? range.from.replace('T', ' ') : '—'} إلى ${range.to ? range.to.replace('T', ' ') : '—'}`,
          onRemove: () => {
            setFilterQuery((prev) => ({ ...prev, [grp.key]: {} }));
            setPage(1);
          },
        });
      }
    });

    return chips;
  }, [searchText, filterQuery]);

  const clearAllFilters = () => {
    setSearchText('');
    setLookupResult(null);
    setFilterQuery(createEmptyFilterQuery());
    setPage(1);
  };

  const columns = useMemo<ColumnDef<typeof bookingsTableFeatures, Booking>[]>(
    () => [
      {
        id: 'bookingNumber',
        accessorKey: 'bookingNumber',
        header: () => COLUMN_LABELS.bookingNumber,
        enableHiding: false,
        cell: ({ row }) => {
          const b = row.original;
          const ext = getExtensionSummary(b);
          const pOver = isPickupOverdue(b, now);
          const dOver = isDropoffOverdue(b, now);
          const officialStatusText = b.officialStatus ?? b.rawStatus ?? null;
          return (
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenBooking(b.id);
                  }}
                  dir="ltr"
                  className="font-mono text-xs font-bold text-slate-950 transition-colors hover:text-[var(--brand-primary)] hover:underline dark:text-white"
                >
                  #{b.bookingNumber}
                </button>
                <span
                  dir="auto"
                  title="الحالة الرسمية الأصلية من Rental Gate"
                  className="inline-flex max-w-[115px] items-center truncate rounded-md border border-slate-300/60 bg-slate-100/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:border-white/15 dark:bg-white/[0.08] dark:text-zinc-200"
                >
                  {officialStatusText ?? 'غير متوفر'}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {ext.count > 0 && (
                  <span
                    dir="ltr"
                    className="inline-flex items-center rounded-md border border-sky-500/30 bg-sky-500/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-700 dark:text-sky-300"
                  >
                    +{ext.count} ext
                  </span>
                )}
                {(pOver || dOver) && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[#df2531]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span>{pOver ? 'استلام' : 'تسليم'}</span>
                  </span>
                )}
              </div>
              {b.missingFromSourceAt && (
                <div className="mt-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  غائب بآخر تحديث · محفوظ
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'customer',
        accessorKey: 'customerName',
        header: () => COLUMN_LABELS.customer,
        cell: ({ row }) => {
          const b = row.original;
          return (
            <div className="min-w-0">
              {onOpenCustomer && b.customerId ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenCustomer(b.customerId);
                  }}
                  className="block max-w-full truncate text-right text-sm font-semibold text-slate-900 transition-colors hover:text-[var(--brand-primary)] hover:underline dark:text-zinc-50"
                >
                  {b.customerName}
                </button>
              ) : (
                <div className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-50">
                  {b.customerName}
                </div>
              )}
              <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums dark:text-zinc-400" dir="ltr">
                {b.customerPhone}
              </div>
            </div>
          );
        },
      },
      {
        id: 'customerPhone',
        accessorKey: 'customerPhone',
        header: () => COLUMN_LABELS.customerPhone,
        cell: ({ row }) => (
          <span className="font-mono text-xs text-slate-700 tabular-nums dark:text-zinc-300" dir="ltr">
            {row.original.customerPhone || 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'companyName',
        accessorFn: (b) => b.vehicle?.companyName ?? '',
        header: () => COLUMN_LABELS.companyName,
        cell: ({ row }) => {
          const company = row.original.vehicle?.companyName?.trim();
          return (
            <div className="min-w-0 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-zinc-100">
                <Building2 className="h-3.5 w-3.5 shrink-0 text-[var(--brand-primary)]/80" />
                <span className="truncate">{company || 'غير متوفر'}</span>
              </div>
            </div>
          );
        },
      },
      {
        id: 'branch',
        accessorFn: (b) => b.vehicle?.branch ?? '',
        header: () => COLUMN_LABELS.branch,
        cell: ({ row }) => (
          <span className="block truncate text-xs text-slate-700 dark:text-zinc-300">
            {row.original.vehicle?.branch?.trim() || 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'vehicle',
        accessorFn: (b) => `${b.vehicle?.make ?? ''} ${b.vehicle?.model ?? ''}`,
        header: () => COLUMN_LABELS.vehicle,
        enableSorting: false,
        cell: ({ row }) => {
          const v = row.original.vehicle;
          const vehicleName = [v?.make, v?.model].filter(Boolean).join(' ');
          return (
            <div className="min-w-0 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-slate-900 dark:text-zinc-100">
                <span className="truncate">{vehicleName || 'غير متوفر'}</span>
                {v?.year && (
                  <span className="shrink-0 font-mono text-[10px] text-slate-500 dark:text-zinc-400" dir="ltr">
                    {v.year}
                  </span>
                )}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-zinc-400">
                {v?.branch || 'غير متوفر'}
              </div>
            </div>
          );
        },
      },
      {
        id: 'vehicleCategory',
        accessorFn: (b) => b.vehicle?.category ?? '',
        header: () => COLUMN_LABELS.vehicleCategory,
        cell: ({ row }) => (
          <span className="block truncate text-xs text-slate-700 dark:text-zinc-300">
            {row.original.vehicle?.category?.trim() || 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header: () => COLUMN_LABELS.createdAt,
        cell: ({ row }) => (
          <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-slate-600 dark:text-zinc-300" dir="ltr">
            {row.original.hasMissingCreatedAt || !row.original.createdAt
              ? 'غير متوفر'
              : formatZonedDateTime(row.original.createdAt, tz, false, clockFormat)}
          </span>
        ),
      },
      {
        id: 'pickup',
        accessorKey: 'pickupAt',
        header: () => COLUMN_LABELS.pickup,
        cell: ({ row }) =>
          row.original.hasMissingPickupAt || !row.original.pickupAt ? (
            <span className="text-xs text-slate-400">غير متوفر</span>
          ) : (
            <div className="space-y-0.5 whitespace-nowrap">
              {formatDualZonedTimes(row.original.pickupAt, tzDisplay, clockFormat).map((t) => (
                <div key={t.timeZone} className="flex items-center justify-between gap-2 text-[11px]">
                  {tzDisplay === 'both' && (
                    <span className="shrink-0 text-[10px] text-slate-500 dark:text-zinc-400">{t.label}</span>
                  )}
                  <span className="whitespace-nowrap font-mono text-slate-800 tabular-nums dark:text-zinc-200" dir="ltr">
                    {t.formatted}
                  </span>
                </div>
              ))}
            </div>
          ),
      },
      {
        id: 'dropoff',
        accessorKey: 'dropoffAt',
        header: () => COLUMN_LABELS.dropoff,
        cell: ({ row }) =>
          row.original.hasMissingDropoffAt || !row.original.dropoffAt ? (
            <span className="text-xs text-slate-400">غير متوفر</span>
          ) : (
            <div className="space-y-0.5 whitespace-nowrap">
              {formatDualZonedTimes(row.original.dropoffAt, tzDisplay, clockFormat).map((t) => (
                <div key={t.timeZone} className="flex items-center justify-between gap-2 text-[11px]">
                  {tzDisplay === 'both' && (
                    <span className="shrink-0 text-[10px] text-slate-500 dark:text-zinc-400">{t.label}</span>
                  )}
                  <span className="whitespace-nowrap font-mono text-slate-800 tabular-nums dark:text-zinc-200" dir="ltr">
                    {t.formatted}
                  </span>
                </div>
              ))}
            </div>
          ),
      },
      {
        id: 'actualPickupAt',
        accessorKey: 'actualPickupAt',
        header: () => COLUMN_LABELS.actualPickupAt,
        cell: ({ row }) => (
          <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-slate-600 dark:text-zinc-300" dir="ltr">
            {row.original.actualPickupAt
              ? formatZonedDateTime(row.original.actualPickupAt, tz, false, clockFormat)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'actualDropoffAt',
        accessorKey: 'actualDropoffAt',
        header: () => COLUMN_LABELS.actualDropoffAt,
        cell: ({ row }) => (
          <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-slate-600 dark:text-zinc-300" dir="ltr">
            {row.original.actualDropoffAt
              ? formatZonedDateTime(row.original.actualDropoffAt, tz, false, clockFormat)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'status',
        accessorKey: 'bookingStatus',
        header: () => COLUMN_LABELS.status,
        cell: ({ row }) => {
          const b = row.original;
          const meta = getStatusBadgeMeta(b, now);
          const officialStatusText = b.officialStatus ?? b.rawStatus ?? null;
          return (
            <div className="space-y-1">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold backdrop-blur-md whitespace-nowrap ${meta.badgeClass}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                <span>{meta.label}</span>
              </span>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span dir="auto" className="font-mono text-[10px] text-slate-500 dark:text-zinc-400">
                  {officialStatusText ?? 'غير متوفر'}
                </span>
                {meta.proximityText && (
                  <span
                    dir="ltr"
                    className={`inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                      meta.proximityTone === 'urgent'
                        ? 'text-[#df2531] dark:text-[#ff8a92]'
                        : meta.proximityTone === 'warning'
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-sky-700 dark:text-sky-300'
                    }`}
                  >
                    <Clock className="h-2.5 w-2.5" />
                    <span>{meta.proximityText}</span>
                  </span>
                )}
              </div>
              {b.bookingStatus === 'cancelled' && (
                <div
                  className="max-w-[200px] truncate text-[10px] text-slate-600 dark:text-zinc-300"
                  title={b.cancellation?.reason?.trim() || CANCELLATION_REASON_UNAVAILABLE}
                >
                  {b.cancellation?.reason?.trim() || CANCELLATION_REASON_UNAVAILABLE}
                </div>
              )}
              {b.bookingStatus === 'rejected' && (
                <div
                  className="max-w-[200px] truncate text-[10px] text-[#df2531]/90 dark:text-[#ff8a92]"
                  title={b.rejection?.reason?.trim() || REJECTION_REASON_UNAVAILABLE}
                >
                  {b.rejection?.reason?.trim() || REJECTION_REASON_UNAVAILABLE}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'rawStatus',
        accessorFn: (b) => b.officialStatus ?? b.rawStatus ?? '',
        header: () => COLUMN_LABELS.rawStatus,
        cell: ({ row }) => {
          const b = row.original;
          const raw = b.officialStatus ?? b.rawStatus ?? null;
          return raw ? (
            <div>
              <div className="text-xs font-medium text-slate-700 dark:text-zinc-200">
                {getRawStatusLabelAr(raw, b.bookingStatus)}
              </div>
              <div dir="ltr" className="text-right font-mono text-[10px] text-slate-500 dark:text-zinc-400">
                {raw}
              </div>
            </div>
          ) : (
            <span className="text-xs text-slate-400">غير متوفر</span>
          );
        },
      },
      {
        id: 'extensions',
        accessorFn: (b) => getExtensionSummary(b).count,
        header: () => COLUMN_LABELS.extensions,
        cell: ({ row }) => {
          const ext = getExtensionSummary(row.original);
          return ext.count > 0 ? (
            <div className="text-xs">
              <span className="font-mono font-bold text-sky-600 dark:text-sky-400 tabular-nums">
                {ext.count}
              </span>
              <span className="mr-1 text-[10px] text-slate-500 dark:text-zinc-400">({ext.totalLabel})</span>
            </div>
          ) : (
            <span className="text-xs text-slate-400">—</span>
          );
        },
      },
      {
        id: 'extensionFees',
        accessorFn: (b) => b.payment?.extensionFee,
        sortUndefined: 'last',
        header: () => COLUMN_LABELS.extensionFees,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-zinc-200" dir="ltr">
            {row.original.payment?.extensionFee !== undefined
              ? formatCurrencyEn(row.original.payment.extensionFee, row.original.payment.currency)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'baseAmount',
        accessorFn: (b) => b.payment?.baseAmount,
        sortUndefined: 'last',
        header: () => COLUMN_LABELS.baseAmount,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-zinc-200" dir="ltr">
            {row.original.payment?.baseAmount !== undefined
              ? formatCurrencyEn(row.original.payment.baseAmount, row.original.payment.currency)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'discounts',
        accessorFn: (b) => b.payment?.discountAmount,
        sortUndefined: 'last',
        header: () => COLUMN_LABELS.discounts,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-zinc-200" dir="ltr">
            {row.original.payment?.discountAmount !== undefined
              ? formatCurrencyEn(row.original.payment.discountAmount, row.original.payment.currency)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'taxes',
        accessorFn: (b) => b.payment?.taxAmount,
        sortUndefined: 'last',
        header: () => COLUMN_LABELS.taxes,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-zinc-200" dir="ltr">
            {row.original.payment?.taxAmount !== undefined
              ? formatCurrencyEn(row.original.payment.taxAmount, row.original.payment.currency)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'payment',
        accessorFn: (b) => b.payment?.totalAmount,
        sortUndefined: 'last',
        header: () => COLUMN_LABELS.payment,
        cell: ({ row }) => (
          <span className="font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100" dir="ltr">
            {row.original.payment?.totalAmount !== undefined
              ? formatCurrencyEn(row.original.payment.totalAmount, row.original.payment.currency)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'paidAmount',
        accessorFn: (b) => b.payment?.paidAmount,
        sortUndefined: 'last',
        header: () => COLUMN_LABELS.paidAmount,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-emerald-700 dark:text-emerald-300" dir="ltr">
            {row.original.payment?.paidAmount !== undefined
              ? formatCurrencyEn(row.original.payment.paidAmount, row.original.payment.currency)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'remainingAmount',
        accessorFn: (b) => b.payment?.remainingAmount,
        sortUndefined: 'last',
        header: () => COLUMN_LABELS.remainingAmount,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-zinc-200" dir="ltr">
            {row.original.payment?.remainingAmount !== undefined
              ? formatCurrencyEn(row.original.payment.remainingAmount, row.original.payment.currency)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'paymentStatus',
        accessorFn: (b) => b.payment?.paymentStatus ?? b.payment?.paymentStatusRaw ?? '',
        header: () => COLUMN_LABELS.paymentStatus,
        cell: ({ row }) => {
          const p = row.original.payment;
          const label = p?.paymentStatus
            ? PAYMENT_STATUS_LABELS[p.paymentStatus] ?? p.paymentStatus
            : p?.paymentStatusRaw ?? null;
          return (
            <span className="text-xs text-slate-700 dark:text-zinc-300">
              {label || 'غير متوفر'}
            </span>
          );
        },
      },
      {
        id: 'paymentMethod',
        accessorFn: (b) => b.payment?.paymentMethod ?? '',
        header: () => COLUMN_LABELS.paymentMethod,
        cell: ({ row }) => (
          <span className="block truncate text-xs text-slate-700 dark:text-zinc-300">
            {row.original.payment?.paymentMethod?.trim() || 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'cancellationReason',
        accessorFn: (b) => b.cancellation?.reason ?? '',
        header: () => COLUMN_LABELS.cancellationReason,
        cell: ({ row }) => {
          const b = row.original;
          if (b.bookingStatus !== 'cancelled' && !b.cancellation?.reason) {
            return <span className="text-xs text-slate-400">—</span>;
          }
          const reason = b.cancellation?.reason?.trim() || CANCELLATION_REASON_UNAVAILABLE;
          return (
            <span className="block max-w-[180px] truncate text-xs text-slate-700 dark:text-zinc-300" title={reason}>
              {reason}
            </span>
          );
        },
      },
      {
        id: 'rejectionReason',
        accessorFn: (b) => b.rejection?.reason ?? '',
        header: () => COLUMN_LABELS.rejectionReason,
        cell: ({ row }) => {
          const b = row.original;
          if (b.bookingStatus !== 'rejected' && !b.rejection?.reason) {
            return <span className="text-xs text-slate-400">—</span>;
          }
          const reason = b.rejection?.reason?.trim() || REJECTION_REASON_UNAVAILABLE;
          return (
            <span className="block max-w-[180px] truncate text-xs text-[#df2531]/90 dark:text-[#ff8a92]" title={reason}>
              {reason}
            </span>
          );
        },
      },
      {
        id: 'execution',
        accessorFn: (b) => b.pickupExecutionStatus,
        header: () => COLUMN_LABELS.execution,
        enableSorting: false,
        cell: ({ row }) => (
          <div className="text-xs text-slate-600 dark:text-zinc-400">
            <div>استلام: {EXECUTION_STATUS_LABELS[row.original.pickupExecutionStatus]}</div>
            <div className="mt-0.5">تسليم: {EXECUTION_STATUS_LABELS[row.original.dropoffExecutionStatus]}</div>
          </div>
        ),
      },
      {
        id: 'lastUpdated',
        accessorKey: 'sourceUpdatedAt',
        header: () => COLUMN_LABELS.lastUpdated,
        cell: ({ row }) => (
          <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-zinc-400" dir="ltr">
            {row.original.sourceUpdatedAt
              ? formatZonedDateTime(row.original.sourceUpdatedAt, tz, false, clockFormat)
              : 'غير متوفر'}
          </span>
        ),
      },
      {
        id: 'actions',
        header: () => COLUMN_LABELS.actions,
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => {
          const b = row.original;
          const call = formatCallNumber(b.customerPhone, settings.calling);
          const isExpanded = expandedRowIds.has(b.id);
          return (
            <div
              className="flex items-center justify-end gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                aria-expanded={isExpanded}
                title={isExpanded ? 'طي التفاصيل السريعة' : 'عرض التفاصيل السريعة'}
                aria-label={isExpanded ? `طي تفاصيل الحجز #${b.bookingNumber}` : `توسيع تفاصيل الحجز #${b.bookingNumber}`}
                onClick={() => toggleExpandRow(b.id)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                  isExpanded
                    ? 'border-[var(--brand-primary)]/45 bg-[var(--brand-primary)]/15 text-[var(--brand-primary)]'
                    : 'border-slate-200 bg-white/60 text-slate-600 hover:bg-slate-100 dark:border-white/12 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:bg-white/[0.12]'
                }`}
              >
                {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                title="نسخ رقم الحجز"
                aria-label={`نسخ رقم الحجز #${b.bookingNumber}`}
                onClick={() => {
                  void copyTextToClipboard(b.bookingNumber).then((ok) =>
                    onToast(
                      ok ? `تم نسخ رقم الحجز #${b.bookingNumber}` : 'تعذّر النسخ التلقائي',
                      ok ? 'success' : 'error',
                    ),
                  );
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white/60 text-slate-600 transition-colors hover:bg-slate-100 dark:border-white/12 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:bg-white/[0.12]"
              >
                <Copy className="h-3 w-3" />
              </button>
              {onOpenCustomer && b.customerId && (
                <button
                  type="button"
                  title="ملف العميل"
                  aria-label={`عرض ملف العميل ${b.customerName}`}
                  onClick={() => onOpenCustomer(b.customerId)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white/60 text-slate-600 transition-colors hover:bg-slate-100 dark:border-white/12 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:bg-white/[0.12]"
                >
                  <User className="h-3.5 w-3.5" />
                </button>
              )}
              {call.telHref && (
                <a
                  href={call.telHref}
                  title={`اتصال: ${call.dialString}`}
                  aria-label={`اتصال بـ ${b.customerName}`}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--brand-primary)]/14 text-[var(--brand-primary)] transition-colors hover:bg-[var(--brand-primary)] hover:text-white"
                >
                  <PhoneCall className="h-3.5 w-3.5" />
                </a>
              )}
              {getBookingExtensionEligibility(b, now).eligible && (
                <button
                  type="button"
                  title="تمديد موعد الحجز"
                  aria-label={`تمديد موعد الحجز #${b.bookingNumber}`}
                  onClick={() => setExtendingBooking(b)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/12 px-2 text-[10px] font-bold text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300 whitespace-nowrap shrink-0"
                >
                  <CalendarClock className="h-3 w-3" />
                  <span>تمديد</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenBooking(b.id, b)}
                className="rounded-lg border border-slate-200 bg-white/70 px-2 py-1 text-[11px] font-semibold text-slate-800 transition-colors hover:bg-slate-100 dark:border-white/15 dark:bg-white/[0.06] dark:text-zinc-100 dark:hover:bg-white/[0.14] whitespace-nowrap shrink-0"
              >
                عرض
              </button>
            </div>
          );
        },
      },
    ],
    [
      now,
      tz,
      tzDisplay,
      clockFormat,
      settings.calling,
      onOpenBooking,
      onOpenCustomer,
      expandedRowIds,
      toggleExpandRow,
      onToast,
    ],
  );

  const table = useTable({
    features: bookingsTableFeatures,
    data: bookings,
    columns,
    state: {
      sorting,
      columnVisibility,
      columnOrder,
      columnSizing,
      columnPinning,
    },
    columnResizeMode: 'onChange',
    columnResizeDirection: 'rtl',
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    onColumnOrderChange: setColumnOrder,
    onColumnSizingChange: setColumnSizing,
    onColumnPinningChange: setColumnPinning,
  });

  const handleColumnDrop = (targetId: string) => {
    if (!draggedColumnId || draggedColumnId === targetId) return;
    if (draggedColumnId === 'bookingNumber' || targetId === 'bookingNumber') return;
    setColumnOrder((prev) => {
      const next = [...prev];
      const fromIdx = next.indexOf(draggedColumnId);
      const toIdx = next.indexOf(targetId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      next.splice(fromIdx, 1);
      next.splice(toIdx, 0, draggedColumnId);
      return next;
    });
    setDraggedColumnId(null);
  };

  const moveColumn = (id: string, dir: 'prev' | 'next') => {
    if (id === 'bookingNumber') return;
    setColumnOrder((prev) => {
      const next = [...prev];
      const idx = next.indexOf(id);
      const swap = dir === 'prev' ? idx - 1 : idx + 1;
      if (idx <= 0 || swap <= 0 || swap >= next.length) return prev;
      [next[idx], next[swap]] = [next[swap], next[idx]];
      return next;
    });
  };

  const advancedFilterCount =
    filterQuery.conditions.filter((c) => c.value.trim()).length +
    (filterQuery.createdRange.from || filterQuery.createdRange.to ? 1 : 0) +
    (filterQuery.pickupRange.from || filterQuery.pickupRange.to ? 1 : 0) +
    (filterQuery.dropoffRange.from || filterQuery.dropoffRange.to ? 1 : 0);

  return (
    <div className="space-y-4">
      {/* Clean Glass Segmented Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav
          aria-label="تصنيف الحجوزات"
          className="glass-panel flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl p-1"
        >
          {SECTION_TABS.map((tab) => {
            const active = activeSection === tab.key;
            const count = sectionCounts[tab.key];
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  onChangeSection(tab.key);
                  setPage(1);
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                    : 'text-zinc-600 hover:bg-zinc-100/70 hover:text-zinc-950 dark:text-zinc-300 dark:hover:bg-white/[0.08] dark:hover:text-white'
                }`}
              >
                <span>{tab.label}</span>
                {typeof count === 'number' && (
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active ? 'text-white/90' : 'text-zinc-400'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={pullingAll}
            onClick={() => void handlePullAllBookings()}
            aria-label="سحب جميع الحجوزات"
            className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white transition-all hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {pullingAll ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <DownloadCloud className="h-3.5 w-3.5" />
            )}
            <span>{pullingAll ? 'جاري السحب...' : 'سحب جميع الحجوزات'}</span>
          </button>

          <button
            type="button"
            disabled={loading || pullingAll}
            onClick={() => void handleRefreshList()}
            aria-label="تحديث الحجوزات"
            className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors disabled:cursor-not-allowed disabled:opacity-55 dark:text-zinc-200 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>

          <button
            type="button"
            disabled={totalAllBookingsCount === 0}
            onClick={() => setConfirmDeleteAllOpen(true)}
            aria-label="حذف جميع الحجوزات"
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#df2531]/35 bg-[#df2531]/10 px-3 py-1.5 text-xs font-semibold text-[#df2531] transition-colors hover:bg-[#df2531] hover:text-white disabled:cursor-not-allowed disabled:opacity-55 whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>حذف جميع الحجوزات</span>
          </button>
        </div>
      </div>

      {/* Honest Pull All Error Banner (No fabricated fallback data) */}
      {pullError && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          role="alert"
          className="glass-panel rounded-2xl border border-[#df2531]/35 bg-[#df2531]/[0.08] p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#df2531]" />
              <div className="space-y-1">
                <div className="text-xs font-bold text-[#df2531] dark:text-[#fda4af]">
                  تعذّر سحب الحجوزات من RentalGate{pullError.httpStatus ? ` (HTTP ${pullError.httpStatus})` : ''}
                </div>
                <p className="text-xs text-slate-700 dark:text-zinc-200">{pullError.message}</p>
                {pullError.hint && (
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">{pullError.hint}</p>
                )}
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  لم تتم إضافة أي بيانات وهمية؛ تبقى الحجوزات المحفوظة سابقاً معروضة بأمان.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onOpenIntegration && (
                <button
                  type="button"
                  onClick={onOpenIntegration}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 bg-white/70 px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-white dark:border-white/15 dark:bg-white/10 dark:text-white dark:hover:bg-white/15"
                >
                  <Settings className="h-3.5 w-3.5" />
                  <span>إعدادات التكامل</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handlePullAllBookings()}
                disabled={pullingAll}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#df2531] px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>إعادة المحاولة</span>
              </button>
              <button
                type="button"
                aria-label="إغلاق التنبيه"
                onClick={() => setPullError(null)}
                className="rounded-xl p-1.5 text-slate-500 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </motion.div>
      )}

      {activeSection !== 'created' && (
        <div className="flex flex-wrap items-center gap-3 px-1 text-xs text-zinc-500 dark:text-zinc-400">
          <span>
            المعروض:{' '}
            <strong className="font-mono text-zinc-950 dark:text-white tabular-nums">
              {displayedCount}
            </strong>{' '}
            من{' '}
            <strong className="font-mono text-zinc-950 dark:text-white tabular-nums">
              {total}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                bgSyncState === 'checking' || bgSyncState === 'updating'
                  ? 'animate-pulse bg-sky-500'
                  : bgSyncState === 'offline'
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
            />
            <span>
              {bgSyncState === 'checking'
                ? 'تحقق بالخلفية...'
                : bgSyncState === 'updating'
                  ? 'تحديث السجلات المتغيرة...'
                  : bgSyncState === 'offline'
                    ? 'عرض من الذاكرة المؤقتة'
                    : 'محدّث'}
            </span>
          </span>
          {lastUpdatedAt && (
            <span>
              · آخر تحديث:{' '}
              <span dir="ltr" className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                {formatZonedDateTime(lastUpdatedAt, tz, false, clockFormat)}
              </span>
            </span>
          )}
          {lastFullPullAt && (
            <span>
              · آخر سحب كامل:{' '}
              <span dir="ltr" className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                {formatZonedDateTime(lastFullPullAt, tz, false, clockFormat)}
              </span>
            </span>
          )}
          <details className="relative">
            <summary className="cursor-pointer select-none text-[11px] font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white">
              أداء الذاكرة المؤقتة
            </summary>
            <div className="absolute right-0 top-6 z-30 w-64 space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-white/95 p-3 text-[11px] shadow-xl backdrop-blur-xl dark:bg-zinc-900/95">
              <div className="flex justify-between">
                <span>السجلات المخزنة:</span>
                <span className="font-mono font-semibold tabular-nums">{perfMetrics.cachedRecordCount}</span>
              </div>
              <div className="flex justify-between">
                <span>وقت قراءة الكاش:</span>
                <span className="font-mono tabular-nums">{perfMetrics.lastCacheReadMs ?? '—'} ms</span>
              </div>
              <div className="flex justify-between">
                <span>زمن استجابة API:</span>
                <span className="font-mono tabular-nums">{perfMetrics.lastApiLatencyMs ?? '—'} ms</span>
              </div>
              <div className="flex justify-between">
                <span>التحديث بالخلفية:</span>
                <span className="font-mono tabular-nums">{perfMetrics.lastBackgroundRefreshMs ?? '—'} ms</span>
              </div>
              <div className="flex justify-between">
                <span>نسبة إصابة الكاش:</span>
                <span className="font-mono font-semibold tabular-nums">{perfMetrics.cacheHitRate}%</span>
              </div>
              <div className="flex justify-between border-t border-[var(--border-subtle)] pt-1.5">
                <span>آخر فرق (جديد/محدث/ثابت):</span>
                <span className="font-mono tabular-nums">
                  {perfMetrics.lastAddedCount}/{perfMetrics.lastChangedCount}/{perfMetrics.lastUnchangedCount}
                </span>
              </div>
              {lastCacheCheckAt && (
                <div className="flex justify-between text-[10px] text-zinc-400">
                  <span>آخر فحص:</span>
                  <span dir="ltr" className="font-mono">
                    {formatZonedDateTime(lastCacheCheckAt, tz, false, clockFormat)}
                  </span>
                </div>
              )}
            </div>
          </details>
        </div>
      )}

      {activeSection === 'created' ? (
        <CreatedReservationsView
          embedded
          settings={settings}
          onOpenBooking={onOpenBooking}
          onOpenCustomer={onOpenCustomer ?? (() => {})}
          onOpenIntegration={onOpenIntegration ?? (() => {})}
          onSyncCompleted={() => {
            void fetchBookings();
            onSyncCompleted?.();
          }}
          onToast={onToast}
          refreshTick={refreshTick + localRefreshTick}
        />
      ) : (
        <>
      {(activeSection === 'cancelled' || activeSection === 'rejected') && (
        <div
          className={`glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3.5 text-xs ${
            activeSection === 'rejected'
              ? 'border-[#df2531]/30 bg-[#df2531]/[0.05]'
              : 'border-slate-300/60 bg-slate-100/50 dark:border-zinc-700/70 dark:bg-zinc-900/40'
          }`}
        >
          <div className="space-y-0.5">
            <h2 className="font-bold text-slate-950 dark:text-white">
              {activeSection === 'cancelled' ? 'الحجوزات الملغية' : 'الحجوزات المرفوضة'}
            </h2>
            <p className="text-[11px] text-slate-600 dark:text-zinc-300">
              {activeSection === 'cancelled'
                ? 'تعرض جميع الحجوزات الملغية المتاحة من Rental Gate بما في ذلك السجلات التاريخية مع الحفاظ على الحالة وسبب الإلغاء الرسمي كما ورد من المصدر.'
                : `تعرض جميع الحجوزات المرفوضة المتاحة من Rental Gate بما في ذلك السجلات التاريخية. عند عدم توفر سبب من المصدر يُعرض: "${REJECTION_REASON_UNAVAILABLE}".`}
            </p>
          </div>
          <span className="font-mono text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
            {sectionCounts[activeSection] ?? total}
          </span>
        </div>
      )}
      {/* Prominent Search + Instant Number Pull + Page Size + Filter Drawer Trigger */}
      <div className="glass-panel rounded-2xl p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <form onSubmit={handleInstantLookup} className="relative min-w-[230px] flex-1">
            <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                setLookupResult(null);
                setPage(1);
              }}
              aria-label="بحث في الحجوزات"
              placeholder="ابحث برقم الحجز، اسم العميل، الجوال، أو الهوية..."
              className="w-full rounded-xl border border-zinc-200 bg-zinc-50/80 py-2.5 pr-10 pl-24 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--brand-primary)] focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-100"
            />
            {searchText.trim().length >= 3 && (
              <button
                type="submit"
                disabled={lookupLoading}
                className="absolute left-1.5 top-1/2 -translate-y-1/2 rounded-lg bg-[var(--brand-primary)]/15 px-2.5 py-1 text-[11px] font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-primary)] hover:text-white transition-colors whitespace-nowrap"
              >
                {lookupLoading ? 'جاري الفحص...' : 'جلب برقم الحجز'}
              </button>
            )}
          </form>

          <GlassDropdown<string>
            ariaLabel="ترتيب الحجوزات"
            value={`${sortBy}:${sortDir}`}
            onChange={(val) => {
              const [field, dir] = val.split(':');
              setSortBy(field as typeof sortBy);
              setSortDir(dir as 'asc' | 'desc');
            }}
            options={[
              { value: 'official:desc', label: 'الترتيب الرسمي (Rental Gate)' },
              { value: 'createdAt:desc', label: 'الأحدث إنشاءً' },
              { value: 'sourceUpdatedAt:desc', label: 'الأحدث تحديثاً' },
              { value: 'pickupAt:asc', label: 'الأقرب استلاماً' },
              { value: 'pickupAt:desc', label: 'الأبعد استلاماً' },
              { value: 'dropoffAt:asc', label: 'الأقرب تسليماً' },
              { value: 'totalAmount:desc', label: 'الأعلى قيمة' },
              { value: 'bookingNumber:desc', label: 'رقم الحجز (تنازلي)' },
              { value: 'bookingNumber:asc', label: 'رقم الحجز (تصاعدي)' },
            ]}
          />

          <GlassDropdown<string>
            ariaLabel="عدد السجلات في الصفحة"
            prefix="عرض"
            value={pageSize}
            onChange={(val) => {
              setPageSize(val);
              setPage(1);
            }}
            options={PAGE_SIZE_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label,
            }))}
          />

          <button
            type="button"
            onClick={handleExportCsv}
            aria-label="تصدير الحجوزات CSV"
            className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 dark:text-zinc-200 whitespace-nowrap shrink-0"
          >
            <DownloadCloud className="h-3.5 w-3.5" />
            <span>تصدير CSV</span>
          </button>

          <button
            type="button"
            aria-expanded={filterDrawerOpen}
            onClick={() => {
              setShowColumnsMenu(false);
              setFilterDrawerOpen((v) => !v);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              filterDrawerOpen || advancedFilterCount > 0
                ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/12 text-[var(--brand-primary)]'
                : 'glass-btn text-slate-800 dark:text-zinc-200'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>الفلاتر</span>
            {advancedFilterCount > 0 && (
              <span className="font-mono text-[11px] tabular-nums">({advancedFilterCount})</span>
            )}
          </button>

          <button
            type="button"
            aria-expanded={showColumnsMenu}
            onClick={() => {
              setFilterDrawerOpen(false);
              setShowColumnsMenu((v) => !v);
            }}
            className={`hidden items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors md:inline-flex whitespace-nowrap shrink-0 ${
              showColumnsMenu
                ? 'border-[#3cc4b4]/60 bg-[#3cc4b4]/12 text-[#0d9488] dark:text-[#7ee8d0]'
                : 'glass-btn text-slate-700 dark:text-zinc-200'
            }`}
          >
            <Columns3 className="h-3.5 w-3.5" />
            <span>الأعمدة</span>
          </button>
        </div>

        {/* Inline Floating Glass Advanced Filters Panel */}
        <AnimatePresence>
          {filterDrawerOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden"
            >
              <div className="glass-card mt-3 space-y-4 rounded-2xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                      الفلاتر المتقدمة
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      تصفية مباشرة داخل صفحة الحجوزات مع إبقاء الجدول مرئياً.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="glass-segment inline-flex rounded-xl p-0.5">
                      {(['AND', 'OR'] as const).map((comb) => (
                        <button
                          key={comb}
                          type="button"
                          onClick={() => setFilterQuery((prev) => ({ ...prev, combinator: comb }))}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                            filterQuery.combinator === comb
                              ? 'bg-[var(--brand-primary)] text-white'
                              : 'text-slate-600 dark:text-zinc-400'
                          }`}
                        >
                          {comb === 'AND' ? 'جميع الشروط (AND)' : 'أي شرط (OR)'}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      aria-label="إغلاق لوحة الفلاتر"
                      onClick={() => setFilterDrawerOpen(false)}
                      className="glass-btn flex h-7 w-7 items-center justify-center rounded-lg text-slate-500"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Dynamic Conditions */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                      شروط الحقول ({filterQuery.conditions.length})
                    </span>
                    <button
                      type="button"
                      onClick={addCondition}
                      className="glass-btn inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-semibold text-slate-800 dark:text-zinc-200"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>إضافة شرط</span>
                    </button>
                  </div>

                  {filterQuery.conditions.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-[var(--border-glass)] px-3 py-2.5 text-xs text-slate-500 dark:text-zinc-400">
                      لا توجد شروط مضافة بعد. اضغط «إضافة شرط» لبناء فلتر متعدد الحقول.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                      {filterQuery.conditions.map((cond) => (
                        <div
                          key={cond.id}
                          className="glass-panel flex flex-wrap items-center gap-2 rounded-xl p-2.5"
                        >
                          <GlassDropdown<FilterCondition['field']>
                            size="sm"
                            ariaLabel="اختر الحقل"
                            value={cond.field}
                            onChange={(val) =>
                              setFilterQuery((prev) => ({
                                ...prev,
                                conditions: prev.conditions.map((c) =>
                                  c.id === cond.id ? { ...c, field: val } : c,
                                ),
                              }))
                            }
                            options={Object.entries(FIELD_LABELS).map(([k, lbl]) => ({
                              value: k as FilterCondition['field'],
                              label: lbl,
                            }))}
                          />
                          <GlassDropdown<FilterCondition['operator']>
                            size="sm"
                            ariaLabel="المعامل"
                            value={cond.operator}
                            onChange={(val) =>
                              setFilterQuery((prev) => ({
                                ...prev,
                                conditions: prev.conditions.map((c) =>
                                  c.id === cond.id ? { ...c, operator: val } : c,
                                ),
                              }))
                            }
                            options={[
                              { value: 'contains', label: 'يحتوي' },
                              { value: 'equals', label: 'يساوي' },
                              { value: 'not_equals', label: 'لا يساوي' },
                            ]}
                          />
                          <input
                            type="text"
                            value={cond.value}
                            onChange={(e) =>
                              setFilterQuery((prev) => ({
                                ...prev,
                                conditions: prev.conditions.map((c) =>
                                  c.id === cond.id ? { ...c, value: e.target.value } : c,
                                ),
                              }))
                            }
                            placeholder="القيمة المطلوبة..."
                            className="glass-input min-w-[120px] flex-1 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                          />
                          <button
                            type="button"
                            aria-label="حذف الشرط"
                            onClick={() =>
                              setFilterQuery((prev) => ({
                                ...prev,
                                conditions: prev.conditions.filter((c) => c.id !== cond.id),
                              }))
                            }
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-[#df2531]/10 hover:text-[#df2531]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Date & Time Ranges (Custom Liquid Glass Date & Time Picker) */}
                <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-3 lg:grid-cols-3">
                  {(
                    [
                      { key: 'createdRange', label: 'تاريخ الإنشاء' },
                      { key: 'pickupRange', label: 'تاريخ الاستلام' },
                      { key: 'dropoffRange', label: 'تاريخ التسليم' },
                    ] as const
                  ).map((grp) => (
                    <div key={grp.key} className="space-y-1.5">
                      <div className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                        {grp.label}
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        <GlassDateTimePicker
                          mode="datetime"
                          compact
                          placeholder="من..."
                          ariaLabel={`${grp.label} من`}
                          value={filterQuery[grp.key].from ?? ''}
                          onChange={(val) => {
                            setFilterQuery((prev) => ({
                              ...prev,
                              [grp.key]: { ...prev[grp.key], from: val || undefined },
                            }));
                            setPage(1);
                          }}
                          clockFormat={clockFormat}
                          weekStartDay={settings.schedule.weekStartDay}
                          triggerClassName="w-full"
                        />
                        <GlassDateTimePicker
                          mode="datetime"
                          compact
                          placeholder="إلى..."
                          ariaLabel={`${grp.label} إلى`}
                          value={filterQuery[grp.key].to ?? ''}
                          onChange={(val) => {
                            setFilterQuery((prev) => ({
                              ...prev,
                              [grp.key]: { ...prev[grp.key], to: val || undefined },
                            }));
                            setPage(1);
                          }}
                          clockFormat={clockFormat}
                          weekStartDay={settings.schedule.weekStartDay}
                          triggerClassName="w-full"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Save Filter Presets + Actions Footer */}
                <div className="flex flex-wrap items-end justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex flex-1 flex-wrap items-center gap-2 min-w-[260px]">
                    <input
                      type="text"
                      value={filterName}
                      onChange={(e) => setFilterName(e.target.value)}
                      placeholder="اسم الفلتر لحفظه كإعداد سريع..."
                      className="glass-input min-w-[180px] flex-1 max-w-xs rounded-xl px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                    />
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
                      <input
                        type="checkbox"
                        checked={filterShared}
                        onChange={(e) => setFilterShared(e.target.checked)}
                        className="accent-[var(--brand-primary)]"
                      />
                      <span>مشترك</span>
                    </label>
                    <button
                      type="button"
                      onClick={saveCurrentFilter}
                      className="glass-btn inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-zinc-100"
                    >
                      <Bookmark className="h-3.5 w-3.5" />
                      <span>حفظ الفلتر</span>
                    </button>

                    {savedFilters.map((sf) => (
                      <div
                        key={sf.id}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-glass)] bg-black/[0.03] px-2.5 py-1 text-[11px] dark:bg-white/[0.05]"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setFilterQuery(sf.query);
                            setPage(1);
                            onToast(`تم تطبيق "${sf.name}"`, 'info');
                          }}
                          className="font-semibold text-slate-800 hover:text-[var(--brand-primary)] dark:text-zinc-200"
                        >
                          {sf.name}
                        </button>
                        <button
                          type="button"
                          aria-label={`حذف ${sf.name}`}
                          onClick={() => setPendingDeleteFilter(sf)}
                          className="text-slate-400 hover:text-[#df2531]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:text-[#df2531]"
                    >
                      إعادة ضبط الكل
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPage(1);
                        setFilterDrawerOpen(false);
                      }}
                      className="glass-btn-primary rounded-xl px-4 py-1.5 text-xs font-bold"
                    >
                      عرض النتائج ({total})
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Inline Floating Glass Column Manager Panel */}
        <AnimatePresence>
          {showColumnsMenu && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="hidden overflow-hidden md:block"
            >
              <div className="glass-card mt-3 space-y-3 rounded-2xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                      إدارة الأعمدة والترتيب
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      أظهر أو أخفِ أو أعد ترتيب أعمدة الجدول — تُحفظ تفضيلاتك تلقائياً.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={columnSearch}
                        onChange={(e) => setColumnSearch(e.target.value)}
                        placeholder="بحث في الأعمدة..."
                        className="glass-input w-44 rounded-xl py-1.5 pr-8 pl-2.5 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={resetTablePrefs}
                      className="glass-btn rounded-xl px-3 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-zinc-200"
                    >
                      استعادة الافتراضي
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowColumnsMenu(false)}
                      aria-label="إغلاق إدارة الأعمدة"
                      className="glass-btn flex h-7 w-7 items-center justify-center rounded-lg text-slate-500"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-zinc-400">
                  <span>اسحب الأعمدة لإعادة الترتيب أو فعّل/أخفِ الحقول الرسمية.</span>
                  <span>محفوظ لكل قسم مستقل</span>
                </div>
                <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                  {columnOrder
                    .filter((id) => id !== 'actions')
                    .filter((id) =>
                      !columnSearch.trim()
                        ? true
                        : (COLUMN_LABELS[id] ?? id)
                            .toLowerCase()
                            .includes(columnSearch.trim().toLowerCase()),
                    )
                    .map((colId) => {
                      const idx = columnOrder.indexOf(colId);
                      const col = table.getColumn(colId);
                      if (!col) return null;
                      const pinned = colId === 'bookingNumber';
                      const isDragging = draggedColumnId === colId;
                      return (
                        <div
                          key={colId}
                          draggable={!pinned}
                          onDragStart={() => !pinned && setDraggedColumnId(colId)}
                          onDragOver={(e) => !pinned && e.preventDefault()}
                          onDrop={() => !pinned && handleColumnDrop(colId)}
                          onDragEnd={() => setDraggedColumnId(null)}
                          className={`glass-panel flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs transition-opacity ${
                            isDragging ? 'opacity-50 ring-1 ring-[var(--brand-primary)]' : ''
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            {!pinned && (
                              <GripVertical
                                className="h-3.5 w-3.5 shrink-0 cursor-grab text-slate-400 dark:text-zinc-500"
                                aria-hidden="true"
                              />
                            )}
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-slate-800 dark:text-zinc-200">
                              <input
                                type="checkbox"
                                disabled={pinned}
                                checked={col.getIsVisible()}
                                onChange={col.getToggleVisibilityHandler()}
                                className="h-3.5 w-3.5 shrink-0 rounded accent-[var(--brand-primary)]"
                              />
                              <span className="truncate font-medium">{COLUMN_LABELS[colId]}</span>
                              {pinned && (
                                <span className="shrink-0 text-[10px] text-slate-400">(مثبّت)</span>
                              )}
                            </label>
                          </div>
                          {!pinned && (
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                aria-label={`تحريك عمود ${COLUMN_LABELS[colId]} يميناً`}
                                disabled={idx <= 1}
                                onClick={() => moveColumn(colId, 'prev')}
                                className="rounded p-1 text-slate-400 hover:bg-black/[0.06] hover:text-slate-900 disabled:opacity-30 dark:hover:bg-white/[0.08] dark:hover:text-white"
                              >
                                <ArrowRight className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={`تحريك عمود ${COLUMN_LABELS[colId]} يساراً`}
                                disabled={idx >= columnOrder.length - 2}
                                onClick={() => moveColumn(colId, 'next')}
                                className="rounded p-1 text-slate-400 hover:bg-black/[0.06] hover:text-slate-900 disabled:opacity-30 dark:hover:bg-white/[0.08] dark:hover:text-white"
                              >
                                <ArrowLeft className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Removable Active Filter Chips (§26.5) */}
        {activeFilterChips.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800/70">
            {activeFilterChips.map((chip) => (
              <span
                key={chip.id}
                className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
              >
                <span>{chip.label}</span>
                <button
                  type="button"
                  aria-label={`إزالة فلتر ${chip.label}`}
                  onClick={chip.onRemove}
                  className="text-zinc-400 hover:text-[#df2531]"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={clearAllFilters}
              className="text-xs font-semibold text-[#df2531] hover:underline"
            >
              إزالة جميع الفلاتر
            </button>
          </div>
        )}

        {/* Instant Lookup Result Banner */}
        {lookupResult && (
          <div className="glass-card mt-3 rounded-2xl p-3.5">
            {lookupResult.booking ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs">
                  <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                    {lookupResult.pulledFromSource
                      ? `تم جلب الحجز #${lookupResult.booking.bookingNumber} وحفظه`
                      : `تم العثور على الحجز #${lookupResult.booking.bookingNumber}`}
                  </div>
                  <div className="text-zinc-700 dark:text-zinc-300">
                    {lookupResult.booking.customerName} · {BOOKING_STATUS_LABELS[lookupResult.booking.bookingStatus]} ·{' '}
                    {formatZonedDateTime(lookupResult.booking.pickupAt, tz)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void copyTextToClipboard(
                        buildBookingDraft(lookupResult.booking!, tz, settings.calling, now),
                      ).then((ok) =>
                        onToast(
                          ok ? 'تم نسخ رسالة الحجز الجاهزة' : 'تعذّر النسخ التلقائي — يمكنك التحديد يدوياً',
                          ok ? 'success' : 'info',
                        ),
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <Copy className="h-3 w-3" />
                    <span>نسخ المسودة</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenBooking(lookupResult.booking!.id)}
                    className="rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    فتح التفاصيل
                  </button>
                  <button
                    type="button"
                    aria-label="إغلاق النتيجة"
                    onClick={() => setLookupResult(null)}
                    className="text-zinc-400 hover:text-zinc-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-zinc-700 dark:text-zinc-300">
                  الحجز <strong className="font-mono">{lookupResult.searchedNumber}</strong> غير موجود محلياً. هل ترغب في جلبه مباشرة من مصدر الحجوزات؟
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={lookupLoading}
                    onClick={() => handlePullFromSource(lookupResult.searchedNumber ?? searchText)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand-primary)] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                  >
                    <DownloadCloud className="h-3.5 w-3.5" />
                    <span>جلب من المصدر الآن</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLookupResult(null)}
                    className="text-zinc-500 hover:text-zinc-800"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Desktop Data Table Console (@tanstack/react-table with Liquid Glass console, expandable inline rows, sort, reorder, resize, pinned booking#) */}
      <div className="glass-table-console hidden overflow-hidden rounded-3xl md:block">
        {selectedRowIds.size > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#df2531]/20 bg-[#df2531]/[0.10] px-4 py-2 text-xs backdrop-blur-md">
            <span className="font-semibold text-[#b91c26] dark:text-[#ff9299]">
              تم تحديد <strong className="font-mono tabular-nums">{selectedRowIds.size}</strong> حجز
            </span>
            <button
              type="button"
              onClick={() => setSelectedRowIds(new Set())}
              className="rounded-lg px-2.5 py-1 font-semibold text-slate-700 hover:bg-black/[0.06] dark:text-white/85 dark:hover:bg-white/[0.12]"
            >
              مسح التحديد
            </button>
          </div>
        )}
        <div
          ref={tableScrollRef}
          onScroll={(e) => {
            if (table.getRowModel().rows.length > 60) {
              setTableScrollTop(e.currentTarget.scrollTop);
            }
          }}
          className={
            table.getRowModel().rows.length > 60
              ? 'max-h-[72vh] overflow-auto'
              : 'overflow-x-auto'
          }
        >
          <table
            className="w-full table-fixed text-right text-sm"
            style={{ minWidth: `${Math.max(1040, table.getTotalSize() + 40)}px` }}
          >
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr
                  key={headerGroup.id}
                  className="sticky top-0 z-10 border-b border-[var(--border-glass)] bg-white/86 text-xs font-semibold text-slate-600 backdrop-blur-xl dark:bg-[#0d0f15]/90 dark:text-zinc-300"
                >
                  <th className="w-10 px-3 py-3 text-center">
                    <input
                      type="checkbox"
                      aria-label="تحديد جميع الحجوزات المعروضة"
                      checked={
                        bookings.length > 0 && bookings.every((b) => selectedRowIds.has(b.id))
                      }
                      onChange={() => {
                        const allSelected =
                          bookings.length > 0 && bookings.every((b) => selectedRowIds.has(b.id));
                        if (allSelected) {
                          setSelectedRowIds(new Set());
                        } else {
                          setSelectedRowIds(new Set(bookings.map((b) => b.id)));
                        }
                      }}
                      className="h-3.5 w-3.5 rounded accent-[var(--brand-primary)]"
                    />
                  </th>
                  {headerGroup.headers.map((header) => {
                    const isPinned = header.column.id === 'bookingNumber';
                    const canReorder = !isPinned && header.column.id !== 'actions';
                    const canSort = header.column.getCanSort();
                    const sortDirState = header.column.getIsSorted();
                    return (
                      <th
                        key={header.id}
                        style={{ width: header.getSize() }}
                        draggable={canReorder}
                        onDragStart={() => canReorder && setDraggedColumnId(header.column.id)}
                        onDragOver={(e) => canReorder && e.preventDefault()}
                        onDrop={() => canReorder && handleColumnDrop(header.column.id)}
                        className={`relative select-none px-4 py-3 font-semibold ${
                          header.column.id === 'actions' ? 'text-left' : ''
                        } ${isPinned ? 'sticky right-0 z-20 bg-white/95 dark:bg-[#0d0f15]/96' : ''}`}
                      >
                        <div
                          className={`flex items-center gap-1.5 ${
                            header.column.id === 'actions' ? 'justify-end' : ''
                          }`}
                        >
                          {canReorder && (
                            <GripVertical
                              className="h-3 w-3 shrink-0 cursor-grab text-slate-300 dark:text-zinc-600"
                              aria-hidden="true"
                            />
                          )}
                          {canSort ? (
                            <button
                              type="button"
                              onClick={header.column.getToggleSortingHandler()}
                              className={`inline-flex items-center gap-1 whitespace-nowrap transition-colors hover:text-slate-950 dark:hover:text-white ${
                                sortDirState ? 'text-[var(--brand-primary)] dark:text-[#ff8a92]' : ''
                              }`}
                            >
                              <span>
                                {flexRender(header.column.columnDef.header, header.getContext())}
                              </span>
                              {sortDirState === 'asc' ? (
                                <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                              ) : sortDirState === 'desc' ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <ArrowUpDown className="h-3 w-3 shrink-0 text-slate-400" />
                              )}
                            </button>
                          ) : (
                            <span>
                              {flexRender(header.column.columnDef.header, header.getContext())}
                            </span>
                          )}
                        </div>

                        {header.column.id !== 'actions' && (
                          <div
                            onMouseDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={`تغيير عرض عمود ${COLUMN_LABELS[header.column.id]}`}
                            className={`absolute left-0 top-0 h-full w-1.5 cursor-col-resize select-none transition-colors hover:bg-[var(--brand-primary)]/50 ${
                              header.column.getIsResizing() ? 'bg-[var(--brand-primary)]' : ''
                            }`}
                          />
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>

            <tbody
              className={`divide-y divide-[var(--border-subtle)] transition-opacity ${
                loading && bookings.length > 0 ? 'opacity-60' : 'opacity-100'
              }`}
            >
              {loading && bookings.length === 0 ? (
                <tr>
                  <td colSpan={table.getVisibleLeafColumns().length + 1} className="p-0">
                    <TableSkeleton rows={6} cols={Math.min(7, table.getVisibleLeafColumns().length)} />
                  </td>
                </tr>
              ) : table.getRowModel().rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={table.getVisibleLeafColumns().length + 1}
                    className="px-6 py-14 text-center text-sm text-slate-500 dark:text-zinc-400"
                  >
                    لا توجد حجوزات مطابقة حالياً. جرّب إزالة بعض الفلاتر أو البحث برقم حجز آخر.
                  </td>
                </tr>
              ) : (
                (() => {
                  const allTableRows = table.getRowModel().rows;
                  const useWindowing = allTableRows.length > 60 && expandedRowIds.size === 0;
                  const estRowHeight = compact ? 54 : 68;
                  const overscan = 12;
                  const viewportHeight = 620;
                  const startIdx = useWindowing
                    ? Math.max(0, Math.floor(tableScrollTop / estRowHeight) - overscan)
                    : 0;
                  const endIdx = useWindowing
                    ? Math.min(allTableRows.length, Math.ceil((tableScrollTop + viewportHeight) / estRowHeight) + overscan)
                    : allTableRows.length;
                  const visibleSlice = allTableRows.slice(startIdx, endIdx);
                  const topSpacerPx = useWindowing ? startIdx * estRowHeight : 0;
                  const bottomSpacerPx = useWindowing ? Math.max(0, (allTableRows.length - endIdx) * estRowHeight) : 0;
                  const spacerColSpan = table.getVisibleLeafColumns().length + 1;

                  const renderedRows = visibleSlice.flatMap((row) => {
                  const b = row.original;
                  const cellPad = compact ? 'px-4 py-2' : 'px-4 py-3.5';
                  const rowId = b.id;
                  const isRowSelected = selectedRowIds.has(rowId);
                  const isExpanded = expandedRowIds.has(rowId);
                  const ext = getExtensionSummary(b);
                  const call = formatCallNumber(b.customerPhone, settings.calling);
                  const colCount = table.getVisibleLeafColumns().length + 1;
                  const paymentRemaining = b.payment?.remainingAmount;

                  const mainRow = (
                    <tr
                      key={row.id}
                      tabIndex={0}
                      onClick={() => toggleExpandRow(rowId)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          onOpenBooking(rowId);
                        } else if (e.key === ' ') {
                          e.preventDefault();
                          toggleExpandRow(rowId);
                        }
                      }}
                      className={`group cursor-pointer transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--brand-primary)] ${
                        isRowSelected
                          ? 'bg-[#df2531]/[0.10] shadow-[inset_-2px_0_0_rgba(223,37,49,0.75)]'
                          : isExpanded
                            ? 'bg-slate-100/65 dark:bg-white/[0.045]'
                            : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      <td
                        className={`${cellPad} text-center align-top`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isRowSelected}
                          aria-label={`تحديد الحجز #${b.bookingNumber}`}
                          onChange={() => {
                            setSelectedRowIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(rowId)) next.delete(rowId);
                              else next.add(rowId);
                              return next;
                            });
                          }}
                          className="mt-1 h-3.5 w-3.5 rounded accent-[var(--brand-primary)]"
                        />
                      </td>
                      {row.getVisibleCells().map((cell) => {
                        const isPinned = cell.column.id === 'bookingNumber';
                        return (
                          <td
                            key={cell.id}
                            className={`${cellPad} align-top ${
                              isPinned
                                ? `sticky right-0 z-10 backdrop-blur-md ${
                                    isRowSelected
                                      ? 'bg-[#f8e7e9]/95 dark:bg-[#221216]/95'
                                      : isExpanded
                                        ? 'bg-slate-100/95 dark:bg-[#141720]/96'
                                        : 'bg-white/90 group-hover:bg-slate-50/95 dark:bg-[#0d0f15]/92 dark:group-hover:bg-[#141720]/96'
                                  }`
                                : ''
                            }`}
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        );
                      })}
                    </tr>
                  );

                  if (!isExpanded) return [mainRow];

                  const detailRow = (
                    <tr key={`${row.id}_expanded`} className="bg-slate-50/75 dark:bg-black/28">
                      <td colSpan={colCount} className="p-0">
                        <motion.div
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                          className="border-t border-[var(--border-subtle)] px-5 py-4"
                        >
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
                            {/* Vehicle & Rental Company */}
                            <div className="glass-card rounded-2xl p-3">
                              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                                <Car className="h-3.5 w-3.5 text-[var(--brand-primary)]" />
                                <span>المركبة والشركة</span>
                              </div>
                              <div className="text-xs font-semibold text-slate-900 dark:text-white">
                                {[b.vehicle?.make, b.vehicle?.model, b.vehicle?.year].filter(Boolean).join(' ') || 'غير متوفر'}
                              </div>
                              <div className="mt-1 space-y-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                                <div className="flex items-center gap-1">
                                  <Building2 className="h-3 w-3 shrink-0" />
                                  <span>{b.vehicle?.companyName ?? 'غير متوفر'}</span>
                                </div>
                                <div>الفرع: {b.vehicle?.branch ?? 'غير متوفر'}</div>
                                {b.vehicle?.plateNumber && (
                                  <div dir="ltr" className="text-right font-mono">
                                    {b.vehicle.plateNumber}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Return & Schedule */}
                            <div className="glass-card rounded-2xl p-3">
                              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                                <Clock className="h-3.5 w-3.5 text-sky-500 dark:text-sky-400" />
                                <span>مواعيد التسليم والتمديدات</span>
                              </div>
                              <div className="space-y-1 text-[11px] text-slate-600 dark:text-zinc-300">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500 dark:text-zinc-400">التسليم</span>
                                  <span dir="ltr" className="font-mono tabular-nums text-slate-900 dark:text-white">
                                    {formatZonedDateTime(b.dropoffAt, tz, false, clockFormat)}
                                  </span>
                                </div>
                                {b.originalDropoffAt && b.originalDropoffAt !== b.dropoffAt && (
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-slate-500 dark:text-zinc-400">الأصلي</span>
                                    <span dir="ltr" className="font-mono tabular-nums line-through opacity-75">
                                      {formatZonedDateTime(b.originalDropoffAt, tz, false, clockFormat)}
                                    </span>
                                  </div>
                                )}
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500 dark:text-zinc-400">التمديدات</span>
                                  <span className="font-semibold text-sky-700 dark:text-sky-300">
                                    {ext.count > 0 ? `${ext.count} (${ext.totalLabel})` : 'لا يوجد'}
                                  </span>
                                </div>
                                {(b.pickupLocation || b.returnLocation) && (
                                  <div className="truncate text-[10px] text-slate-500 dark:text-zinc-400">
                                    {b.pickupLocation ?? '—'} → {b.returnLocation ?? '—'}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Payment Summary */}
                            <div className="glass-card rounded-2xl p-3">
                              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                                <CreditCard className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
                                <span>الملخص المالي</span>
                              </div>
                              <div className="space-y-1 text-[11px]">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500 dark:text-zinc-400">الإجمالي</span>
                                  <span dir="ltr" className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                                    {b.payment?.totalAmount !== undefined
                                      ? formatCurrencyEn(b.payment.totalAmount, b.payment.currency)
                                      : 'غير متوفر'}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500 dark:text-zinc-400">المدفوع</span>
                                  <span dir="ltr" className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                                    {b.payment?.paidAmount !== undefined
                                      ? formatCurrencyEn(b.payment.paidAmount, b.payment.currency)
                                      : 'غير متوفر'}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500 dark:text-zinc-400">المتبقي</span>
                                  <span dir="ltr" className="font-mono tabular-nums text-slate-700 dark:text-zinc-200">
                                    {paymentRemaining !== undefined
                                      ? formatCurrencyEn(paymentRemaining, b.payment?.currency)
                                      : 'غير متوفر'}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500 dark:text-zinc-400">حالة الدفع</span>
                                  <span className="font-medium text-slate-800 dark:text-zinc-200">
                                    {b.payment?.paymentStatus
                                      ? PAYMENT_STATUS_LABELS[b.payment.paymentStatus] ?? b.payment.paymentStatus
                                      : 'غير متوفر'}
                                  </span>
                                </div>
                              </div>
                            </div>

                            {/* Notes & Execution */}
                            <div className="glass-card rounded-2xl p-3">
                              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                                <StickyNote className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
                                <span>التنفيذ والملاحظات</span>
                              </div>
                              <div className="space-y-1 text-[11px] text-slate-600 dark:text-zinc-300">
                                <div>
                                  تنفيذ الاستلام: <strong>{EXECUTION_STATUS_LABELS[b.pickupExecutionStatus]}</strong>
                                </div>
                                <div>
                                  تنفيذ التسليم: <strong>{EXECUTION_STATUS_LABELS[b.dropoffExecutionStatus]}</strong>
                                </div>
                                <p className="line-clamp-2 pt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                                  {b.notes?.trim() ? b.notes : 'لا توجد ملاحظات مسجلة على هذا الحجز.'}
                                </p>
                              </div>
                            </div>
                          </div>

                          {/* Quick Contextual Actions Bar */}
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                            <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                              آخر تحديث من المصدر:{' '}
                              <span dir="ltr" className="font-mono tabular-nums text-slate-700 dark:text-zinc-200">
                                {formatZonedDateTime(b.sourceUpdatedAt, tz, false, clockFormat)}
                              </span>
                            </span>
                            <div className="flex flex-wrap items-center gap-2">
                              {call.telHref && (
                                <a
                                  href={call.telHref}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand-primary)]/14 px-3 py-1.5 text-xs font-semibold text-[var(--brand-primary)] transition-colors hover:bg-[var(--brand-primary)] hover:text-white"
                                >
                                  <PhoneCall className="h-3.5 w-3.5" />
                                  <span>اتصال بالعميل</span>
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  void copyTextToClipboard(b.bookingNumber).then((ok) =>
                                    onToast(
                                      ok ? `تم نسخ رقم الحجز #${b.bookingNumber}` : 'تعذّر النسخ التلقائي',
                                      ok ? 'success' : 'error',
                                    ),
                                  );
                                }}
                                className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                              >
                                <Copy className="h-3.5 w-3.5" />
                                <span>نسخ الرقم</span>
                              </button>
                              {onOpenCustomer && b.customerId && (
                                <button
                                  type="button"
                                  onClick={() => onOpenCustomer(b.customerId)}
                                  className="glass-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                                >
                                  <User className="h-3.5 w-3.5" />
                                  <span>ملف العميل</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onOpenBooking(b.id)}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand-primary)] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                <span>فتح التفاصيل الكاملة</span>
                              </button>
                            </div>
                          </div>
                        </motion.div>
                      </td>
                    </tr>
                  );

                  return [mainRow, detailRow];
                  });

                  return [
                    ...(topSpacerPx > 0
                      ? [
                          <tr key="__top_spacer" aria-hidden="true">
                            <td colSpan={spacerColSpan} style={{ height: `${topSpacerPx}px`, padding: 0, border: 0 }} />
                          </tr>,
                        ]
                      : []),
                    ...renderedRows,
                    ...(bottomSpacerPx > 0
                      ? [
                          <tr key="__bottom_spacer" aria-hidden="true">
                            <td colSpan={spacerColSpan} style={{ height: `${bottomSpacerPx}px`, padding: 0, border: 0 }} />
                          </tr>,
                        ]
                      : []),
                  ];
                })()
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-3 text-xs text-slate-500 dark:text-zinc-400">
          <span>
            المعروض <strong className="font-mono text-slate-900 dark:text-white tabular-nums">{displayedCount}</strong> من{' '}
            <strong className="font-mono text-slate-900 dark:text-white tabular-nums">{total}</strong> · صفحة{' '}
            <strong className="font-mono text-slate-900 dark:text-white tabular-nums">{page}</strong> من{' '}
            <strong className="font-mono text-slate-900 dark:text-white tabular-nums">{totalPages}</strong>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="glass-btn inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40 dark:text-zinc-200"
            >
              <ChevronRight className="h-3.5 w-3.5" />
              <span>السابق</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="glass-btn inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40 dark:text-zinc-200"
            >
              <span>التالي</span>
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Booking Cards View (§26.5) */}
      <div className="space-y-3 md:hidden">
        {loading && bookings.length === 0 ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="glass-card skeleton-shimmer h-32 rounded-2xl" />
          ))
        ) : bookings.length === 0 ? (
          <div className="glass-table-console rounded-2xl px-5 py-12 text-center text-sm text-slate-500 dark:text-zinc-400">
            لا توجد حجوزات مطابقة حالياً.
          </div>
        ) : (
          <div className={`space-y-3 transition-opacity ${loading ? 'opacity-60' : 'opacity-100'}`}>
            {bookings.map((b) => {
              const meta = getStatusBadgeMeta(b, now);
              const ext = getExtensionSummary(b);
              const call = formatCallNumber(b.customerPhone, settings.calling);
              const vehicleLabel = [b.vehicle?.make, b.vehicle?.model, b.vehicle?.year]
                .filter(Boolean)
                .join(' ');
              return (
                <article
                  key={b.id}
                  className={`glass-table-console rounded-2xl p-4 ${
                    meta.isDelayed ? 'border-[#df2531]/45' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenBooking(b.id)}
                          dir="ltr"
                          className="font-mono text-sm font-bold text-slate-950 dark:text-white"
                        >
                          #{b.bookingNumber}
                        </button>
                        <span
                          dir="auto"
                          className="inline-flex items-center rounded-md border border-slate-300/60 bg-slate-100/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:border-white/15 dark:bg-white/[0.08] dark:text-zinc-200"
                        >
                          {b.officialStatus ?? b.rawStatus ?? 'غير متوفر'}
                        </span>
                        {ext.count > 0 && (
                          <span
                            dir="ltr"
                            className="inline-flex items-center rounded-md border border-sky-500/30 bg-sky-500/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-700 dark:text-sky-300"
                          >
                            +{ext.count} ext
                          </span>
                        )}
                      </div>
                      {onOpenCustomer && b.customerId ? (
                        <button
                          type="button"
                          onClick={() => onOpenCustomer(b.customerId)}
                          className="mt-1 block truncate text-right text-sm font-semibold text-slate-900 hover:text-[var(--brand-primary)] dark:text-zinc-100"
                        >
                          {b.customerName}
                        </button>
                      ) : (
                        <div className="mt-1 truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                          {b.customerName}
                        </div>
                      )}
                      {(vehicleLabel || b.vehicle?.companyName) && (
                        <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-zinc-400">
                          {[vehicleLabel, b.vehicle?.companyName].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-left">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold backdrop-blur-md whitespace-nowrap ${meta.badgeClass}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                        <span>{meta.label}</span>
                      </span>
                      <div dir="ltr" className="mt-1 font-mono text-[10px] text-slate-500 dark:text-zinc-400">
                        {b.officialStatus ?? b.rawStatus ?? 'غير متوفر'}
                      </div>
                      {meta.proximityText && (
                        <div
                          dir="ltr"
                          className={`mt-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                            meta.proximityTone === 'urgent'
                              ? 'text-[#df2531] dark:text-[#ff8a92]'
                              : meta.proximityTone === 'warning'
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-sky-700 dark:text-sky-300'
                          }`}
                        >
                          {meta.proximityText}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-zinc-400">
                    <span className="font-mono tabular-nums" dir="ltr">
                      {formatZonedDateTime(b.pickupAt, tz, false, clockFormat)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums" dir="ltr">
                      {b.customerPhone}
                    </span>
                  </div>

                  <div className="mt-3 flex items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
                    {call.telHref && (
                      <a
                        href={call.telHref}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--brand-primary)] py-2 text-xs font-semibold text-white"
                      >
                        <PhoneCall className="h-3.5 w-3.5" />
                        <span>اتصال</span>
                      </a>
                    )}
                    <button
                      type="button"
                      aria-label={`نسخ رقم الحجز #${b.bookingNumber}`}
                      onClick={() => {
                        void copyTextToClipboard(b.bookingNumber).then((ok) =>
                          onToast(
                            ok ? `تم نسخ رقم الحجز #${b.bookingNumber}` : 'تعذّر النسخ التلقائي',
                            ok ? 'success' : 'error',
                          ),
                        );
                      }}
                      className="glass-btn inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-700 dark:text-zinc-200"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    {getBookingExtensionEligibility(b, now).eligible && (
                      <button
                        type="button"
                        onClick={() => setExtendingBooking(b)}
                        className="inline-flex items-center justify-center gap-1 rounded-xl border border-amber-500/35 bg-amber-500/12 px-3 py-2 text-xs font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap"
                      >
                        <CalendarClock className="h-3.5 w-3.5" />
                        <span>تمديد موعد الحجز</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenBooking(b.id, b)}
                      className="glass-btn inline-flex flex-1 items-center justify-center rounded-xl py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100"
                    >
                      عرض التفاصيل
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Mobile Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-1 text-xs text-slate-500 dark:text-zinc-400">
            <span>
              صفحة <strong className="font-mono text-slate-900 dark:text-white">{page}</strong> من{' '}
              <strong className="font-mono text-slate-900 dark:text-white">{totalPages}</strong>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="glass-btn rounded-xl px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40 dark:text-zinc-200"
              >
                السابق
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="glass-btn rounded-xl px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40 dark:text-zinc-200"
              >
                التالي
              </button>
            </div>
          </div>
        )}
      </div>

      <GlassConfirmDialog
        open={Boolean(pendingDeleteFilter)}
        onClose={() => setPendingDeleteFilter(null)}
        onConfirm={confirmDeleteFilter}
        tone="danger"
        title="حذف الفلتر المحفوظ؟"
        description="سيتم حذف هذا الفلتر المحفوظ نهائياً من قائمة الفلاتر السريعة."
        itemLabel={pendingDeleteFilter?.name}
        confirmLabel="حذف الفلتر"
        cancelLabel="إلغاء"
        loadingLabel="جاري الحذف..."
        successLabel="تم الحذف"
      />
        </>
      )}

      <GlassConfirmDialog
        open={confirmDeleteAllOpen}
        onClose={() => setConfirmDeleteAllOpen(false)}
        onConfirm={handleDeleteAllBookings}
        tone="danger"
        title="حذف جميع الحجوزات نهائياً؟"
        description="سيؤدي هذا الإجراء إلى مسح جميع الحجوزات وأحداثها والمطابقات والتنبيهات المرتبطة بها نهائياً ولا يمكن التراجع عنه."
        itemLabel={`${totalAllBookingsCount} حجز`}
        confirmLabel="تأكيد حذف الكل"
        cancelLabel="إلغاء"
        loadingLabel="جاري حذف جميع الحجوزات..."
        successLabel="تم حذف جميع الحجوزات"
      />

      <ExtendBookingModal
        open={Boolean(extendingBooking)}
        booking={extendingBooking}
        settings={settings}
        onClose={() => setExtendingBooking(null)}
        onSuccess={(result: ExtendBookingResult) => {
          // Immediately update in-memory cache ref so table & section counts refresh without full network refetch
          if (cachedAllRef.current.length > 0) {
            cachedAllRef.current = cachedAllRef.current.map((item) =>
              item.id === result.booking.id ? result.booking : item,
            );
            setCacheRevisionTick((t) => t + 1);
          } else {
            setBookings((prev) =>
              prev.map((item) => (item.id === result.booking.id ? result.booking : item)),
            );
          }
          onSyncCompleted?.();
        }}
        onToast={onToast}
      />
    </div>
  );
}
