-- TOP GUN Smart Booking Operations & Monitoring Platform
-- Production Neon PostgreSQL Schema (21 Core Tables, UUID Primary Keys, UTC Timestamps, Unique Booking Number)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. sessions
CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. customers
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

-- 4. bookings (Unique booking_number, non-destructive source retention)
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
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(booking_status);
CREATE INDEX IF NOT EXISTS idx_bookings_pickup ON bookings(pickup_at_utc);
CREATE INDEX IF NOT EXISTS idx_bookings_dropoff ON bookings(dropoff_at_utc);
CREATE INDEX IF NOT EXISTS idx_bookings_customer ON bookings(customer_id);

-- 5. booking_events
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

-- 6. sync_jobs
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

-- 7. sync_job_items
CREATE TABLE IF NOT EXISTS sync_job_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_job_id UUID NOT NULL REFERENCES sync_jobs(id) ON DELETE CASCADE,
  booking_number TEXT NOT NULL,
  outcome TEXT NOT NULL,
  error_message TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. sync_checkpoints
CREATE TABLE IF NOT EXISTS sync_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_key TEXT NOT NULL UNIQUE,
  cursor_value TEXT NOT NULL,
  records_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. api_integrations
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

-- 10. api_credentials (Encrypted at rest with AES-256-GCM; master key kept exclusively in env vars)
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

-- 11. notifications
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

-- 12. notification_deliveries
CREATE TABLE IF NOT EXISTS notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. notification_preferences
CREATE TABLE IF NOT EXISTS notification_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  desktop_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  web_push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  push_subscription JSONB
);

-- 14. reminder_schedules
CREATE TABLE IF NOT EXISTS reminder_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  reminder_type TEXT NOT NULL,
  fire_at_utc TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  unique_key TEXT NOT NULL UNIQUE
);

-- 15. system_settings
CREATE TABLE IF NOT EXISTS system_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  setting_key TEXT NOT NULL UNIQUE,
  setting_value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. saved_filters
CREATE TABLE IF NOT EXISTS saved_filters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  shared BOOLEAN NOT NULL DEFAULT FALSE,
  query_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 17. saved_views
CREATE TABLE IF NOT EXISTS saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  visible_columns JSONB NOT NULL,
  density TEXT NOT NULL DEFAULT 'comfortable'
);

-- 18. audit_logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 19. system_health_checks
CREATE TABLE IF NOT EXISTS system_health_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service TEXT NOT NULL,
  status TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  failure_reason TEXT,
  technical_details TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 20. webhook_events
CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  signature_valid BOOLEAN NOT NULL,
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 21. background_job_locks
CREATE TABLE IF NOT EXISTS background_job_locks (
  lock_key TEXT PRIMARY KEY,
  locked_by TEXT NOT NULL,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- =============================================================================
-- Safe Additive Migrations (Preserves all existing production tables & records)
-- =============================================================================
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS raw_status TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pickup_location TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS return_location TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS discounts_json JSONB;
CREATE INDEX IF NOT EXISTS idx_bookings_source_updated ON bookings(source_updated_at_utc DESC);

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
CREATE INDEX IF NOT EXISTS idx_booking_extensions_booking ON booking_extensions(booking_id);
CREATE INDEX IF NOT EXISTS idx_booking_extensions_status ON booking_extensions(status);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
ALTER TABLE sync_jobs ADD COLUMN IF NOT EXISTS payload_json JSONB;
ALTER TABLE api_integrations ADD COLUMN IF NOT EXISTS state_json JSONB;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS payload_json JSONB;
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

CREATE TABLE IF NOT EXISTS customer_merges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id TEXT NOT NULL UNIQUE,
  payload_json JSONB NOT NULL,
  merged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Additive columns for verified Rental Gate fields & faster indexing
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS company_name TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS actual_pickup_at_utc TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS actual_dropoff_at_utc TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancellation_json JSONB;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS rejection_json JSONB;
CREATE INDEX IF NOT EXISTS idx_bookings_raw_status ON bookings(raw_status);
CREATE INDEX IF NOT EXISTS idx_bookings_company_name ON bookings(company_name);
CREATE INDEX IF NOT EXISTS idx_bookings_missing_source ON bookings(missing_from_source_at) WHERE missing_from_source_at IS NOT NULL;

