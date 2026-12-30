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
  | 'overdue'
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
  paymentMethod?: string;
}

export interface BookingExtensionRecord {
  id: string;
  extendedAt: string; // UTC ISO
  previousDropoffAt: string; // UTC ISO
  newDropoffAt: string; // UTC ISO
  requestedNewDropoffAt?: string; // UTC ISO (when pending/rejected)
  durationHours: number;
  amount?: number;
  currency?: string;
  status: 'confirmed' | 'pending' | 'rejected' | 'local_recorded';
  source: 'rental_gate' | 'operator_local';
  confirmedAt?: string; // UTC ISO
  apiReference?: string;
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
  pickupExecutionStatus: ExecutionStatus;
  dropoffExecutionStatus: ExecutionStatus;
  extensionStatus: ExtensionStatus;
  extensions?: BookingExtensionRecord[];
  discounts?: BookingDiscountInfo;
  createdAt: string; // UTC ISO
  pickupAt: string; // UTC ISO
  dropoffAt: string; // UTC ISO
  originalDropoffAt?: string; // Preserved original time when extended
  pickupLocation?: string;
  returnLocation?: string;
  sourceUpdatedAt: string; // UTC ISO
  dataFingerprint: string;
  vehicle?: VehicleInfo;
  payment?: PaymentInfo;
  notes?: string;
  dataIntegrityIssue?: string;
  missingFromSourceAt?: string; // Never deleted when absent from source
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

export interface ReconciliationRecord {
  id: string;
  dateKey: string;
  sourceCount: number;
  localCount: number;
  delta: number;
  status: 'matched' | 'mismatch';
  probableCause?: string;
  missingBookingNumbers: string[];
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
  | 'customerName'
  | 'customerPhone'
  | 'customerNationalId'
  | 'bookingStatus'
  | 'pickupExecutionStatus'
  | 'dropoffExecutionStatus'
  | 'extensionStatus'
  | 'vehicleBranch'
  | 'paymentStatus';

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
  upcoming: number;
  completed: number;
  created: number;
  pending: number;
  overdue: number;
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
