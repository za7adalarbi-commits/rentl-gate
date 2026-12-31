import crypto from 'node:crypto';
import pg from 'pg';
import { getDatabaseUrl, isServerless } from './env.ts';
import { logger } from './logger.ts';
import { recordDbMetric } from './perfMetrics.ts';

const { Pool } = pg;

let poolInstance: pg.Pool | null = null;
let schemaInitPromise: Promise<void> | null = null;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Converts arbitrary internal string IDs (e.g., 'bk-01', 'cust-01') into deterministic RFC-4122 UUIDs
 * so they satisfy UUID primary/foreign keys in src/db/schema.sql without collisions or migration breakage.
 */
export function toStableUuid(id: string): string {
  const trimmed = id.trim();
  if (UUID_REGEX.test(trimmed)) return trimmed.toLowerCase();
  const hash = crypto.createHash('sha256').update(`topgun:${trimmed}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function shouldUseSsl(connectionString: string): boolean | { rejectUnauthorized: boolean } {
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    if (sslMode === 'disable') return false;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
    return { rejectUnauthorized: false };
  } catch {
    return { rejectUnauthorized: false };
  }
}

let lastDbPingCache: { connected: boolean; latencyMs: number; error?: string; checkedAtMs: number } | null = null;
const DB_PING_CACHE_TTL_MS = 10_000;

export function getPool(): pg.Pool | null {
  const connectionString = getDatabaseUrl();
  if (!connectionString) return null;

  if (!poolInstance) {
    const serverless = isServerless();
    poolInstance = new Pool({
      connectionString,
      max: serverless ? 5 : 12,
      idleTimeoutMillis: serverless ? 15_000 : 30_000,
      connectionTimeoutMillis: 8_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      statement_timeout: serverless ? 10_000 : 15_000,
      query_timeout: serverless ? 12_000 : 18_000,
      maxUses: 7500,
      ssl: shouldUseSsl(connectionString),
    });

    poolInstance.on('error', (err) => {
      recordDbMetric(0, { error: true });
      logger.error('pg_pool_error', { error: err });
    });
  }

  return poolInstance;
}

export function getPoolStats(): { totalCount: number; idleCount: number; waitingCount: number } {
  if (!poolInstance) {
    return { totalCount: 0, idleCount: 0, waitingCount: 0 };
  }
  return {
    totalCount: poolInstance.totalCount,
    idleCount: poolInstance.idleCount,
    waitingCount: poolInstance.waitingCount,
  };
}

const SLOW_QUERY_THRESHOLD_MS = 250;

export async function trackedQuery<R extends pg.QueryResultRow = pg.QueryResultRow>(
  pool: pg.Pool,
  sql: string,
  params?: unknown[],
): Promise<pg.QueryResult<R>> {
  const start = Date.now();
  try {
    const res = await pool.query<R>(sql, params);
    const durationMs = Math.max(1, Date.now() - start);
    recordDbMetric(durationMs);
    if (durationMs >= SLOW_QUERY_THRESHOLD_MS) {
      logger.warn('pg_slow_query', {
        durationMs,
        rows: res.rowCount ?? 0,
        sqlPreview: sql.replace(/\s+/g, ' ').trim().slice(0, 140),
      });
    }
    return res;
  } catch (err) {
    const durationMs = Math.max(1, Date.now() - start);
    const isTimeout =
      err instanceof Error &&
      (/timeout/i.test(err.message) || /statement_timeout/i.test(err.message));
    recordDbMetric(durationMs, { error: true, timeout: isTimeout });
    if (durationMs >= SLOW_QUERY_THRESHOLD_MS) {
      logger.warn('pg_slow_query_error', {
        durationMs,
        timeout: isTimeout,
        sqlPreview: sql.replace(/\s+/g, ' ').trim().slice(0, 140),
      });
    }
    throw err;
  }
}

export async function pingDatabase(): Promise<{
  connected: boolean;
  latencyMs: number;
  error?: string;
}> {
  const pool = getPool();
  if (!pool) {
    return { connected: false, latencyMs: 0, error: 'DATABASE_URL غير مضبوط' };
  }
  const start = Date.now();
  try {
    await trackedQuery(pool, 'SELECT 1 AS ok');
    const result = { connected: true, latencyMs: Math.max(1, Date.now() - start) };
    lastDbPingCache = { ...result, checkedAtMs: Date.now() };
    return result;
  } catch (err) {
    logger.error('db_ping_failed', { error: err });
    const result = {
      connected: false,
      latencyMs: Math.max(1, Date.now() - start),
      error: 'تعذر الاتصال بقاعدة البيانات PostgreSQL.',
    };
    lastDbPingCache = { ...result, checkedAtMs: Date.now() };
    return result;
  }
}

export async function getCachedDatabaseHealth(): Promise<{
  connected: boolean;
  latencyMs: number;
  error?: string;
}> {
  if (lastDbPingCache && Date.now() - lastDbPingCache.checkedAtMs < DB_PING_CACHE_TTL_MS) {
    return {
      connected: lastDbPingCache.connected,
      latencyMs: lastDbPingCache.latencyMs,
      error: lastDbPingCache.error,
    };
  }
  return pingDatabase();
}

const BOOTSTRAP_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  phone_raw TEXT NOT NULL,
  phone_normalized TEXT NOT NULL,
  national_id TEXT,
  email TEXT,
  merged_from_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customers_phone_norm ON customers(phone_normalized);
CREATE INDEX IF NOT EXISTS idx_customers_national_id ON customers(national_id);

CREATE TABLE IF NOT EXISTS bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL,
  customer_id UUID NOT NULL REFERENCES customers(id),
  booking_status TEXT NOT NULL,
  pickup_execution_status TEXT NOT NULL DEFAULT 'not_started',
  dropoff_execution_status TEXT NOT NULL DEFAULT 'not_started',
  extension_status TEXT NOT NULL DEFAULT 'none',
  created_at_utc TIMESTAMPTZ NOT NULL,
  pickup_at_utc TIMESTAMPTZ NOT NULL,
  dropoff_at_utc TIMESTAMPTZ NOT NULL,
  original_dropoff_at_utc TIMESTAMPTZ,
  source_updated_at_utc TIMESTAMPTZ NOT NULL,
  data_fingerprint TEXT NOT NULL,
  vehicle_json JSONB,
  payment_json JSONB,
  raw_payload JSONB,
  data_integrity_issue TEXT,
  missing_from_source_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS raw_status TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pickup_location TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS return_location TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS discounts_json JSONB;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS company_name TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS actual_pickup_at_utc TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS actual_dropoff_at_utc TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancellation_json JSONB;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS rejection_json JSONB;
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(booking_status);
CREATE INDEX IF NOT EXISTS idx_bookings_raw_status ON bookings(raw_status);
CREATE INDEX IF NOT EXISTS idx_bookings_company_name ON bookings(company_name);
CREATE INDEX IF NOT EXISTS idx_bookings_missing_source ON bookings(missing_from_source_at) WHERE missing_from_source_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bookings_created ON bookings(created_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_created_source_id ON bookings(created_at_utc DESC, source_id DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_status_pickup ON bookings(booking_status, pickup_at_utc);
CREATE INDEX IF NOT EXISTS idx_bookings_status_dropoff ON bookings(booking_status, dropoff_at_utc);
CREATE INDEX IF NOT EXISTS idx_bookings_updated_at ON bookings(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_source_id ON bookings(source_id);
CREATE INDEX IF NOT EXISTS idx_bookings_pickup ON bookings(pickup_at_utc);
CREATE INDEX IF NOT EXISTS idx_bookings_dropoff ON bookings(dropoff_at_utc);
CREATE INDEX IF NOT EXISTS idx_bookings_customer ON bookings(customer_id);
CREATE INDEX IF NOT EXISTS idx_bookings_source_updated ON bookings(source_updated_at_utc DESC);

CREATE TABLE IF NOT EXISTS booking_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  actor TEXT NOT NULL,
  previous_value TEXT,
  new_value TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_booking_events_booking_created ON booking_events(booking_id, created_at DESC);

CREATE TABLE IF NOT EXISTS booking_extensions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  extended_at_utc TIMESTAMPTZ NOT NULL,
  previous_dropoff_at_utc TIMESTAMPTZ NOT NULL,
  new_dropoff_at_utc TIMESTAMPTZ NOT NULL,
  requested_new_dropoff_at_utc TIMESTAMPTZ,
  duration_hours INTEGER NOT NULL,
  amount NUMERIC(12, 2),
  currency TEXT,
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  confirmed_at_utc TIMESTAMPTZ,
  api_reference TEXT,
  recorded_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (booking_id, api_reference)
);
ALTER TABLE booking_extensions ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE booking_extensions ADD COLUMN IF NOT EXISTS actor TEXT;
ALTER TABLE booking_extensions ADD COLUMN IF NOT EXISTS target_field TEXT DEFAULT 'dropoffAt';
ALTER TABLE booking_extensions ADD COLUMN IF NOT EXISTS confirmed_official_date_utc TIMESTAMPTZ;
ALTER TABLE booking_extensions ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE booking_extensions ADD COLUMN IF NOT EXISTS sync_state TEXT;
ALTER TABLE booking_extensions ADD COLUMN IF NOT EXISTS api_response_summary TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_extensions_idempotency
  ON booking_extensions(booking_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_booking_extensions_booking_recorded
  ON booking_extensions(booking_id, recorded_at_utc DESC);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL,
  status TEXT NOT NULL,
  target_param TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  total_discovered INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  added_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  unchanged_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  failure_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  checkpoint_cursor TEXT
);
ALTER TABLE sync_jobs ADD COLUMN IF NOT EXISTS payload_json JSONB;
CREATE INDEX IF NOT EXISTS idx_sync_jobs_started ON sync_jobs(started_at DESC);

CREATE TABLE IF NOT EXISTS sync_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_key TEXT NOT NULL UNIQUE,
  cursor_value TEXT NOT NULL,
  records_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL UNIQUE,
  base_url TEXT NOT NULL,
  auth_scheme TEXT NOT NULL DEFAULT 'Bearer',
  supports_refresh_token BOOLEAN NOT NULL DEFAULT FALSE,
  last_tested_at TIMESTAMPTZ,
  last_successful_connection_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE api_integrations ADD COLUMN IF NOT EXISTS state_json JSONB;

CREATE TABLE IF NOT EXISTS api_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id UUID NOT NULL REFERENCES api_integrations(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  masked_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'valid',
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unique_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  booking_id UUID REFERENCES bookings(id) ON DELETE SET NULL,
  scheduled_for TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  acknowledged_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS payload_json JSONB;
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(created_at DESC) WHERE read_at IS NULL AND cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS system_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  setting_key TEXT NOT NULL UNIQUE,
  setting_value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS saved_filters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  shared BOOLEAN NOT NULL DEFAULT FALSE,
  query_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  visible_columns JSONB NOT NULL,
  density TEXT NOT NULL DEFAULT 'comfortable'
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS system_health_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service TEXT NOT NULL,
  status TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  failure_reason TEXT,
  technical_details TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE system_health_checks ADD COLUMN IF NOT EXISTS payload_json JSONB;

CREATE TABLE IF NOT EXISTS incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id TEXT NOT NULL UNIQUE,
  payload_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id TEXT NOT NULL UNIQUE,
  date_key TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reconciliations_checked ON reconciliations(checked_at DESC);

CREATE TABLE IF NOT EXISTS customer_merges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id TEXT NOT NULL UNIQUE,
  payload_json JSONB NOT NULL,
  merged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS background_job_locks (
  lock_key TEXT PRIMARY KEY,
  locked_by TEXT NOT NULL,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
`;

export async function ensureSchemaInitialized(): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  if (!schemaInitPromise) {
    schemaInitPromise = (async () => {
      try {
        await pool.query('CREATE EXTENSION IF NOT EXISTS "pgcrypto";');
      } catch (extErr) {
        logger.warn('db_pgcrypto_extension_skipped', { error: extErr });
      }
      await pool.query(BOOTSTRAP_SCHEMA_SQL);
      logger.info('db_schema_ready');
    })().catch((err) => {
      schemaInitPromise = null;
      logger.error('db_schema_init_failed', { error: err });
      throw err;
    });
  }
  await schemaInitPromise;
}
