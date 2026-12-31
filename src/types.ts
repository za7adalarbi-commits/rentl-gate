export type BookingStatus =
  | 'created'
  | 'pending'
  | 'confirmed'
  | 'active'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export type ExecutionStatus = 'not_started' | 'in_progress' | 'completed' | 'missed';

export type ExtensionStatus = 'none' | 'source_extended' | 'local_rule_extended';

export type BookingSectionKey =
  | 'all'
  | 'created'
  | 'pending'
  | 'awaiting_pickup'
  | 'overdue'
  | 'overdue_current'
  | 'overdue_historical'
  | 'overdue_pickup'
  | 'overdue_dropoff'
  | 'auto_extended'
  | 'rejected'
  | 'cancelled'
  | 'today'
  | 'week'
  | 'month';

export interface VehicleInfo {
  make?: string;
  model?: string;
  year?: number;
  plateNumber?: string;
  category?: string;
  branch?: string;
  companyName?: string;
}

export interface PaymentTransaction {
  id?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  status?: string;
  method?: string;
  paidAt?: string;
  type?: string;
  note?: string;
}

export interface PaymentInfo {
  baseAmount?: number;
  dailyRate?: number;
  rentalDays?: number;
  insuranceAmount?: number;
  addonAmount?: number;
  extensionFee?: number;
  adminFee?: number;
  otherCharges?: number;
  discountAmount?: number;
  taxAmount?: number;
  totalAmount?: number;
  paidAmount?: number;
  remainingAmount?: number;
  currency?: string;
  paymentStatus?: 'unpaid' | 'partial' | 'paid' | 'refunded';
  paymentStatusRaw?: string;
  paymentMethod?: string;
  refundAmount?: number;
  refundStatus?: string;
  transactions?: PaymentTransaction[];
}

export interface ReasonHistoryItem {
  status?: string;
  reason?: string;
  note?: string;
  at?: string;
  actor?: string;
}

export interface CancellationInfo {
  cancelledAt?: string; // UTC ISO
  reason?: string;
  description?: string;
  reasonCode?: string;
  notes?: string;
  rawStatus?: string;
  source?: string;
  actor?: string;
  refundAmount?: number;
  refundStatus?: string;
  references?: string[];
  history?: ReasonHistoryItem[];
}

export interface RejectionInfo {
  rejectedAt?: string; // UTC ISO
  reason?: string;
  description?: string;
  reasonCode?: string;
  notes?: string;
  rawStatus?: string;
  category?: string;
  source?: string;
  actor?: string;
  references?: string[];
  history?: ReasonHistoryItem[];
}

export interface BookingExtensionRecord {
  id: string;
  extendedAt: string; // UTC ISO
  previousDropoffAt: string; // UTC ISO (or previous target date)
  newDropoffAt: string; // UTC ISO (stays equal to previous until confirmed)
  requestedNewDropoffAt?: string; // UTC ISO (proposed new date when pending/rejected/failed)
  confirmedOfficialDate?: string; // UTC ISO (only set once officially confirmed by Rental Gate)
  targetField?: 'dropoffAt' | 'pickupAt';
  durationHours: number;
  amount?: number;
  currency?: string;
  note?: string; // Mandatory operator reason note
  actor?: string; // User who requested/performed the extension
  status: 'confirmed' | 'pending' | 'rejected' | 'failed' | 'local_recorded';
  source: 'rental_gate' | 'operator_local';
  syncState?: 'synced_official' | 'pending_official_confirmation' | 'rejected' | 'failed' | 'local_only';
  idempotencyKey?: string;
  confirmedAt?: string; // UTC ISO
  apiReference?: string;
  apiResponseSummary?: string;
  recordedAt: string; // UTC ISO
}

export interface BookingDiscountInfo {
  couponCode?: string;
  discountAmount?: number;
  discountType?: 'fixed' | 'percentage';
  discountPercent?: number;
  validUntil?: string;
  pointsUsed?: number;
  pointsValue?: number;
  pointsBalanceBefore?: number;
  pointsBalanceAfter?: number;
  transactionRef?: string;
  offerName?: string;
  currency?: string;
}

export interface BookingEvent {
  id: string;
  bookingId: string;
  eventType:
    | 'synced_new'
    | 'synced_update'
    | 'status_changed'
    | 'pickup_executed'
    | 'dropoff_executed'
    | 'extended'
    | 'extension_requested'
    | 'extension_confirmed'
    | 'extension_rejected'
    | 'extension_failed'
    | 'overdue_resolved'
    | 'schedule_changed'
    | 'missing_from_source'
    | 'reconciled';
  summary: string;
  actor: string;
  createdAt: string;
  previousValue?: string;
  newValue?: string;
}

export interface Booking {
  id: string; // Internal UUID
  bookingNumber: string; // Unique source booking key
  sourceId: string; // Original source ID
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerNationalId?: string;
  customerEmail?: string;
  bookingStatus: BookingStatus;
  rawStatus?: string; // Unmodified status value returned by Rental Gate API
  officialStatus?: string; // Explicit alias of exact official API status (never overwritten)
  operationalClassification?: string; // TOP GUN internal operational classification
  isDriverDeliveredCompleted?: boolean; // True when official status is verified driver delivery (FINISHED_BY_DRIVER)
  pickupExecutionStatus: ExecutionStatus;
  dropoffExecutionStatus: ExecutionStatus;
  extensionStatus: ExtensionStatus;
  extensions?: BookingExtensionRecord[];
  discounts?: BookingDiscountInfo;
  createdAt: string; // UTC ISO (empty string only when API omitted creation timestamp)
  pickupAt: string; // UTC ISO (empty string only when API omitted pickup timestamp)
  dropoffAt: string; // UTC ISO (empty string only when API omitted dropoff timestamp)
  actualPickupAt?: string; // UTC ISO from official API when provided
  actualDropoffAt?: string; // UTC ISO from official API when provided
  originalDropoffAt?: string; // Preserved original time when extended
  extensionCount?: number;
  extensionDays?: number;
  rawTimestamps?: {
    createdAt?: string;
    pickupAt?: string;
    dropoffAt?: string;
    actualPickupAt?: string;
    actualDropoffAt?: string;
    cancelledAt?: string;
    rejectedAt?: string;
    updatedAt?: string;
  };
  hasMissingCreatedAt?: boolean;
  hasMissingPickupAt?: boolean;
  hasMissingDropoffAt?: boolean;
  pickupLocation?: string;
  returnLocation?: string;
  sourceUpdatedAt: string; // UTC ISO
  dataFingerprint: string;
  vehicle?: VehicleInfo;
  payment?: PaymentInfo;
  cancellation?: CancellationInfo;
  rejection?: RejectionInfo;
  notes?: string;
  dataIntegrityIssue?: string;
  missingFromSourceAt?: string; // Never deleted when absent from source
  sourceOrderIndex?: number; // Authoritative 0-based sequence index returned by Rental Gate API
  sourcePass?: 'operational' | 'created';
  rawSourcePayload?: Record<string, unknown>;
}

export interface Customer {
  id: string;
  fullName: string;
  phoneRaw: string;
  phoneNormalized: string;
  nationalId?: string;
  email?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  mergedFromIds?: string[];
}

export interface CustomerMergeRecord {
  id: string;
  primaryCustomerId: string;
  mergedCustomerId: string;
  matchReason: 'national_id' | 'normalized_phone';
  mergedBy: string;
  mergedAt: string;
  transferredBookingsCount: number;
}

export type SyncJobType = 'latest' | 'month' | 'year' | 'single' | 'manual_now';
export type SyncJobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed';

export interface SyncJob {
  id: string;
  type: SyncJobType;
  status: SyncJobStatus;
  targetParam?: string; // e.g., "2026-12" or "2026" or "RG-88421"
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  totalDiscovered: number;
  processedCount: number;
  remainingCount: number;
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  failedCount: number;
  failureReasons: string[];
  checkpointCursor?: string;
  pagesFetched: number;
  currentBatch?: number;
  totalBatches?: number;
}

export interface ReconciliationDiscrepancy {
  bookingNumber: string;
  type: 'missing_local' | 'duplicate' | 'status' | 'date' | 'financial' | 'company' | 'other';
  field?: string;
  sourceValue?: string;
  localValue?: string;
}

export interface ReconciliationRecord {
  id: string;
  dateKey: string;
  sourceCount: number;
  localCount: number;
  delta: number;
  status: 'matched' | 'mismatch';
  countSource?: 'api_verified' | 'local_calculated' | 'incomplete';
  probableCause?: string;
  missingBookingNumbers: string[];
  missingCount?: number;
  duplicateCount?: number;
  exactMatches?: number;
  statusMismatches?: number;
  dateMismatches?: number;
  financialMismatches?: number;
  companyMismatches?: number;
  apiStatusCounts?: Record<string, number>;
  localStatusCounts?: Record<string, number>;
  truncated?: boolean;
  discrepancies?: ReconciliationDiscrepancy[];
  checkedAt: string;
}

export type NotificationEventType =
  | 'new_booking'
  | 'pending_booking'
  | 'pickup_in_5m'
  | 'pickup_due'
  | 'dropoff_in_5m'
  | 'dropoff_due'
  | 'pickup_overdue'
  | 'dropoff_overdue'
  | 'extension_requested'
  | 'extension_confirmed'
  | 'extension_rejected'
  | 'extension_failed'
  | 'booking_date_changed'
  | 'overdue_resolved'
  | 'overdue_remains_active'
  | 'sync_failed'
  | 'sync_stalled'
  | 'reconciliation_mismatch'
  | 'integration_error';

export interface NotificationDelivery {
  channel: 'in_app' | 'sound' | 'web_push' | 'desktop';
  status: 'delivered' | 'attempted' | 'failed' | 'skipped';
  attemptedAt: string;
  detail?: string;
}

export interface SystemNotification {
  id: string;
  uniqueKey: string;
  eventType: NotificationEventType;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  message: string;
  bookingId?: string;
  bookingNumber?: string;
  scheduledFor?: string;
  createdAt: string;
  readAt?: string;
  acknowledgedAt?: string;
  cancelledAt?: string;
  deliveries: NotificationDelivery[];
}

export interface IntegrationCredentialState {
  baseUrl: string;
  hasToken: boolean;
  maskedToken: string | null;
  tokenStatus: 'valid' | 'expiring_soon' | 'expired' | 'invalid' | 'not_configured';
  authScheme: 'Bearer' | 'API-Key' | 'Unknown';
  supportsRefreshToken: boolean;
  refreshPolicyNote: string;
  tokenUpdatedAt?: string;
  tokenExpiresAt?: string;
  lastTestedAt?: string;
  lastSuccessfulConnectionAt?: string;
  lastTestResult?: ConnectionTestResult;
  authErrors: Array<{
    id: string;
    timestamp: string;
    httpStatus?: number;
    message: string;
    endpoint: string;
  }>;
}

export interface ConnectionTestResult {
  success: boolean;
  httpStatus: number;
  latencyMs: number;
  authStatus: 'authenticated' | 'unauthorized' | 'forbidden' | 'unreachable' | 'network_error';
  testedAt: string;
  failureReason?: string;
  lastSuccessfulConnectionAt?: string;
  endpointTested: string;
  note: string;
}

export interface HealthCheckItem {
  id: string;
  service:
    | 'rental_gate_api'
    | 'database'
    | 'authentication'
    | 'sync_engine'
    | 'cron_scheduler'
    | 'web_push'
    | 'service_worker'
    | 'blob_storage';
  label: string;
  status: 'healthy' | 'degraded' | 'down';
  latencyMs: number;
  checkedAt: string;
  failureReason?: string;
  technicalDetails: string;
  suggestedResolution?: string;
}

export interface IncidentRecord {
  id: string; // e.g., INC-2026-001
  title: string;
  service: HealthCheckItem['service'];
  severity: 'critical' | 'warning' | 'info';
  status: 'open' | 'investigating' | 'resolved';
  openedAt: string;
  resolvedAt?: string;
  summary: string;
  resolutionNotes?: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  actor: string;
  targetType: string;
  targetId?: string;
  summary: string;
  createdAt: string;
}

export type FilterField =
  | 'bookingNumber'
  | 'officialStatus'
  | 'customerName'
  | 'customerPhone'
  | 'customerNationalId'
  | 'companyName'
  | 'bookingStatus'
  | 'pickupExecutionStatus'
  | 'dropoffExecutionStatus'
  | 'extensionStatus'
  | 'vehicleBranch'
  | 'paymentStatus'
  | 'paymentMethod'
  | 'cancellationReason'
  | 'rejectionReason';

export type FilterOperator = 'contains' | 'equals' | 'not_equals';

export interface FilterCondition {
  id: string;
  field: FilterField;
  operator: FilterOperator;
  value: string;
}

export interface DateRangeFilter {
  from?: string; // ISO local datetime string YYYY-MM-DDTHH:mm
  to?: string;
}

export interface AdvancedFilterQuery {
  combinator: 'AND' | 'OR';
  conditions: FilterCondition[];
  createdRange: DateRangeFilter;
  pickupRange: DateRangeFilter;
  dropoffRange: DateRangeFilter;
}

export interface SavedFilter {
  id: string;
  name: string;
  shared: boolean;
  query: AdvancedFilterQuery;
  createdAt: string;
  updatedAt: string;
}

export interface SavedView {
  id: string;
  name: string;
  visibleColumns: string[];
  density: 'compact' | 'comfortable';
}

export interface SystemSettings {
  general: {
    systemName: string;
    theme: 'dark' | 'light';
    primaryColor: string;
    fontSize: 'sm' | 'md' | 'lg';
    tableDensity: 'compact' | 'comfortable';
    glassIntensity?: 'subtle' | 'medium' | 'high';
    reduceMotion: boolean;
    defaultPageSize?: number;
    dashboardCardOrder: string[];
    dashboardHiddenCards?: string[];
  };
  schedule: {
    reminderLeadMinutes: number;
    weekStartDay: 0 | 1 | 6; // 0 = Sunday, 6 = Saturday, 1 = Monday
    primaryTimezone: string;
    secondaryTimezone: string;
    timezoneDisplay?: 'both' | 'riyadh' | 'cairo';
    clockFormat?: '12h' | '24h';
    localAutoExtensionEnabled: boolean; // Off by default
    localAutoExtensionGraceMinutes: number;
  };
  calling: {
    dialPrefix: string; // Default "9"
    saudiLocalPrefix: string; // Default "0" -> results in 9 + 0 + 5xxxxxxxx
    internationalPrefix: string; // Default "00" -> results in 9 + 00 + countryCode + number
    supportedCountries: string[];
  };
  sync: {
    intervalSeconds: number; // Default 60
    batchSize: number;
    maxRetries: number;
    timeoutMs: number;
    retryBackoffBaseMs: number;
    autoSyncEnabled: boolean;
  };
  notifications: {
    soundEnabled: boolean;
    desktopEnabled: boolean;
    webPushEnabled: boolean;
    refreshIntervalSeconds: number; // Default 10
  };
  monitor?: {
    visibleCards: string[];
    cardOrder: string[];
    cardSize: 'compact' | 'normal' | 'large';
    upcomingCount: number;
    radarRangeHours: number;
    radarSpeed: 'slow' | 'normal' | 'fast';
    radarEffectsEnabled: boolean;
  };
}

export interface PriorityActionItem {
  id: string;
  tier: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  tierLabel: string;
  requiredAction: string;
  booking?: Booking;
  issueTitle?: string;
  issueDetail?: string;
  deltaMs: number; // negative = overdue, positive = remaining
  isOverdue: boolean;
  targetTimestamp?: string;
}

export interface DashboardMetrics {
  total: number;
  active: number;
  awaitingPickup: number;
  upcoming: number;
  completed: number;
  created: number;
  pending: number;
  overdue: number;
  overdueCurrent: number;
  overdueHistorical: number;
  overdueHistoricalPickup: number;
  overdueHistoricalDropoff: number;
  overduePickup: number;
  overdueDropoff: number;
  attention: number;
  todayPickups: number;
  todayDropoffs: number;
  autoExtended: number;
  rejected: number;
  cancelled: number;
  todayBookings: number;
  weekBookings: number;
  monthBookings: number;
  unreadNotifications: number;
}
