import type {
  AuditLogEntry,
  Booking,
  BookingEvent,
  Customer,
  CustomerMergeRecord,
  HealthCheckItem,
  IncidentRecord,
  IntegrationCredentialState,
  ReconciliationRecord,
  SavedFilter,
  SavedView,
  SyncJob,
  SystemNotification,
  SystemSettings,
} from '../src/types';
import { type EncryptedPayload, hashPassword } from './crypto';
import { ensureSchemaInitialized, getPool, hashSessionToken, toStableUuid } from './db';
import { getAdminPasscode, isDatabaseConfigured, isServerless } from './env';
import { logger } from './logger';
import { store } from './store';

const ADMIN_USER_EMAIL = 'admin@topgun.local';
const ADMIN_USER_UUID = toStableUuid('user:admin@topgun.local');
const INTEGRATION_PROVIDER = 'rental_gate';
const INTEGRATION_UUID = toStableUuid('integration:rental_gate');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let hydratedOnce = false;
let lastHydratedAtMs = 0;
let hydrateInFlight: Promise<void> | null = null;

// In serverless environments, refresh shared DB state periodically if warm container is reused
const SERVERLESS_REHYDRATE_INTERVAL_MS = 10_000;

export function getDatabaseMode(): 'postgresql' | 'memory' {
  return isDatabaseConfigured() ? 'postgresql' : 'memory';
}

async function seedDatabaseFromMemoryStore(): Promise<void> {
  const pool = getPool();
  if (!pool) return;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    for (const c of store.customers) {
      await client.query(
        `INSERT INTO customers (id, full_name, phone_raw, phone_normalized, national_id, email, merged_from_ids, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          toStableUuid(c.id),
          c.fullName,
          c.phoneRaw,
          c.phoneNormalized,
          c.nationalId ?? null,
          c.email ?? null,
          JSON.stringify(c.mergedFromIds ?? []),
          c.createdAt,
          c.updatedAt,
        ],
      );
    }

    for (const b of store.bookings) {
      await client.query(
        `INSERT INTO bookings (
           id, booking_number, source_id, customer_id, booking_status, raw_status,
           pickup_execution_status, dropoff_execution_status, extension_status,
           created_at_utc, pickup_at_utc, dropoff_at_utc, original_dropoff_at_utc,
           source_updated_at_utc, data_fingerprint, pickup_location, return_location,
           vehicle_json, payment_json, discounts_json, raw_payload,
           data_integrity_issue, missing_from_source_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9,
           $10, $11, $12, $13,
           $14, $15, $16, $17,
           $18::jsonb, $19::jsonb, $20::jsonb, $21::jsonb,
           $22, $23
         ) ON CONFLICT (booking_number) DO NOTHING`,
        [
          toStableUuid(b.id),
          b.bookingNumber,
          b.sourceId,
          toStableUuid(b.customerId),
          b.bookingStatus,
          b.rawStatus ?? b.bookingStatus,
          b.pickupExecutionStatus,
          b.dropoffExecutionStatus,
          b.extensionStatus,
          b.createdAt,
          b.pickupAt,
          b.dropoffAt,
          b.originalDropoffAt ?? null,
          b.sourceUpdatedAt,
          b.dataFingerprint,
          b.pickupLocation ?? null,
          b.returnLocation ?? null,
          b.vehicle ? JSON.stringify(b.vehicle) : null,
          b.payment ? JSON.stringify(b.payment) : null,
          b.discounts ? JSON.stringify(b.discounts) : null,
          JSON.stringify(b),
          b.dataIntegrityIssue ?? null,
          b.missingFromSourceAt ?? null,
        ],
      );
    }

    for (const ev of store.bookingEvents) {
      await client.query(
        `INSERT INTO booking_events (id, booking_id, event_type, summary, actor, previous_value, new_value, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING`,
        [
          toStableUuid(ev.id),
          toStableUuid(ev.bookingId),
          ev.eventType,
          ev.summary,
          ev.actor,
          ev.previousValue ?? null,
          ev.newValue ?? null,
          ev.createdAt,
        ],
      );
    }

    for (const j of store.syncJobs) {
      await client.query(
        `INSERT INTO sync_jobs (
           id, job_type, status, target_param, started_at, finished_at,
           duration_ms, total_discovered, processed_count, added_count,
           updated_count, unchanged_count, failed_count, failure_reasons,
           checkpoint_cursor, payload_json
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, $12, $13, $14::jsonb,
           $15, $16::jsonb
         ) ON CONFLICT (id) DO NOTHING`,
        [
          toStableUuid(j.id),
          j.type,
          j.status,
          j.targetParam ?? null,
          j.startedAt,
          j.finishedAt ?? null,
          j.durationMs,
          j.totalDiscovered,
          j.processedCount,
          j.addedCount,
          j.updatedCount,
          j.unchangedCount,
          j.failedCount,
          JSON.stringify(j.failureReasons ?? []),
          j.checkpointCursor ?? null,
          JSON.stringify(j),
        ],
      );
    }

    for (const [scopeKey, cp] of Object.entries(store.syncCheckpoints)) {
      await client.query(
        `INSERT INTO sync_checkpoints (scope_key, cursor_value, records_count, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (scope_key) DO NOTHING`,
        [scopeKey, cp.cursor, cp.recordsCount, cp.updatedAt],
      );
    }

    for (const n of store.notifications) {
      await client.query(
        `INSERT INTO notifications (
           id, unique_key, event_type, severity, title, message,
           booking_id, scheduled_for, read_at, acknowledged_at, cancelled_at, created_at, payload_json
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12, $13::jsonb
         ) ON CONFLICT (unique_key) DO NOTHING`,
        [
          toStableUuid(n.id),
          n.uniqueKey,
          n.eventType,
          n.severity,
          n.title,
          n.message,
          n.bookingId ? toStableUuid(n.bookingId) : null,
          n.scheduledFor ?? null,
          n.readAt ?? null,
          n.acknowledgedAt ?? null,
          n.cancelledAt ?? null,
          n.createdAt,
          JSON.stringify(n),
        ],
      );
    }

    await client.query(
      `INSERT INTO system_settings (setting_key, setting_value, updated_at)
       VALUES ('default', $1::jsonb, NOW())
       ON CONFLICT (setting_key) DO NOTHING`,
      [JSON.stringify(store.settings)],
    );

    await client.query(
      `INSERT INTO api_integrations (
         id, provider, base_url, auth_scheme, supports_refresh_token,
         last_tested_at, last_successful_connection_at, state_json, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
       ON CONFLICT (provider) DO NOTHING`,
      [
        INTEGRATION_UUID,
        INTEGRATION_PROVIDER,
        store.integration.baseUrl,
        store.integration.authScheme,
        store.integration.supportsRefreshToken,
        store.integration.lastTestedAt ?? null,
        store.integration.lastSuccessfulConnectionAt ?? null,
        JSON.stringify(store.integration),
      ],
    );

    if (store.encryptedCredential) {
      await client.query(
        `INSERT INTO api_credentials (
           id, integration_id, ciphertext, iv, auth_tag, masked_token, status, expires_at, is_active
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
         ON CONFLICT (id) DO NOTHING`,
        [
          toStableUuid('credential:rental_gate:active'),
          INTEGRATION_UUID,
          store.encryptedCredential.ciphertext,
          store.encryptedCredential.iv,
          store.encryptedCredential.authTag,
          store.integration.maskedToken ?? '••••••',
          store.integration.tokenStatus,
          store.integration.tokenExpiresAt ?? null,
        ],
      );
    }

    for (const f of store.savedFilters) {
      await client.query(
        `INSERT INTO saved_filters (id, name, shared, query_json, created_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [toStableUuid(f.id), f.name, f.shared, JSON.stringify(f.query), f.createdAt, f.updatedAt],
      );
    }

    for (const v of store.savedViews) {
      await client.query(
        `INSERT INTO saved_views (id, name, visible_columns, density)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (id) DO NOTHING`,
        [toStableUuid(v.id), v.name, JSON.stringify(v.visibleColumns), v.density],
      );
    }

    for (const hc of store.healthChecks) {
      await client.query(
        `INSERT INTO system_health_checks (id, service, status, latency_ms, failure_reason, technical_details, checked_at, payload_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          toStableUuid(hc.id),
          hc.service,
          hc.status,
          hc.latencyMs,
          hc.failureReason ?? null,
          hc.technicalDetails ?? null,
          hc.checkedAt,
          JSON.stringify(hc),
        ],
      );
    }

    for (const inc of store.incidents) {
      await client.query(
        `INSERT INTO incidents (external_id, payload_json, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (external_id) DO NOTHING`,
        [inc.id, JSON.stringify(inc)],
      );
    }

    for (const rec of store.reconciliations) {
      await client.query(
        `INSERT INTO reconciliations (external_id, date_key, payload_json, checked_at)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (external_id) DO NOTHING`,
        [rec.id, rec.dateKey, JSON.stringify(rec), rec.checkedAt],
      );
    }

    for (const log of store.auditLogs) {
      await client.query(
        `INSERT INTO audit_logs (id, action, actor, target_type, target_id, summary, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [
          toStableUuid(log.id),
          log.action,
          log.actor,
          log.targetType,
          log.targetId ?? null,
          log.summary,
          log.createdAt,
        ],
      );
    }

    await client.query('COMMIT');
    logger.info('db_initial_seed_completed', {
      bookings: store.bookings.length,
      customers: store.customers.length,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error('db_initial_seed_failed', { error: err });
    throw err;
  } finally {
    client.release();
  }
}

async function hydrateStoreFromDatabase(): Promise<void> {
  const pool = getPool();
  if (!pool) return;

  await ensureSchemaInitialized();

  // Check if DB has already been initialized by inspecting settings & customers
  const settingsCheck = await pool.query<{ setting_value: SystemSettings }>(
    `SELECT setting_value FROM system_settings WHERE setting_key = 'default' LIMIT 1`,
  );

  if (settingsCheck.rowCount === 0) {
    await seedDatabaseFromMemoryStore();
  }

  const [
    customersRes,
    bookingsRes,
    eventsRes,
    syncJobsRes,
    checkpointsRes,
    notifRes,
    settingsRes,
    integrationRes,
    credentialRes,
    filtersRes,
    viewsRes,
    healthRes,
    incidentsRes,
    reconcileRes,
    mergesRes,
    auditRes,
    adminUserRes,
  ] = await Promise.all([
    pool.query(`SELECT id, full_name, phone_raw, phone_normalized, national_id, email, merged_from_ids, created_at, updated_at FROM customers ORDER BY created_at DESC`),
    pool.query(`SELECT raw_payload FROM bookings ORDER BY pickup_at_utc ASC`),
    pool.query(`SELECT id, booking_id, event_type, summary, actor, previous_value, new_value, created_at FROM booking_events ORDER BY created_at DESC LIMIT 300`),
    pool.query(`SELECT payload_json FROM sync_jobs ORDER BY started_at DESC LIMIT 40`),
    pool.query(`SELECT scope_key, cursor_value, records_count, updated_at FROM sync_checkpoints`),
    pool.query(`SELECT payload_json FROM notifications ORDER BY created_at DESC LIMIT 120`),
    pool.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'default' LIMIT 1`),
    pool.query(`SELECT state_json FROM api_integrations WHERE provider = $1 LIMIT 1`, [INTEGRATION_PROVIDER]),
    pool.query(`SELECT ciphertext, iv, auth_tag FROM api_credentials WHERE integration_id = $1 AND is_active = TRUE ORDER BY created_at DESC LIMIT 1`, [INTEGRATION_UUID]),
    pool.query(`SELECT id, name, shared, query_json, created_at, updated_at FROM saved_filters ORDER BY updated_at DESC`),
    pool.query(`SELECT id, name, visible_columns, density FROM saved_views`),
    pool.query(`SELECT payload_json FROM system_health_checks ORDER BY service ASC`),
    pool.query(`SELECT payload_json FROM incidents ORDER BY updated_at DESC`),
    pool.query(`SELECT payload_json FROM reconciliations ORDER BY checked_at DESC LIMIT 25`),
    pool.query(`SELECT payload_json FROM customer_merges ORDER BY merged_at DESC LIMIT 50`),
    pool.query(`SELECT id, action, actor, target_type, target_id, summary, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 200`),
    pool.query(`SELECT password_hash FROM users WHERE email = $1 LIMIT 1`, [ADMIN_USER_EMAIL]),
  ]);

  if (customersRes.rows.length > 0) {
    store.customers = customersRes.rows.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      phoneRaw: r.phone_raw,
      phoneNormalized: r.phone_normalized,
      nationalId: r.national_id ?? undefined,
      email: r.email ?? undefined,
      mergedFromIds: Array.isArray(r.merged_from_ids) ? r.merged_from_ids : undefined,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  if (bookingsRes.rows.length > 0) {
    store.bookings = bookingsRes.rows
      .map((r) => r.raw_payload as Booking)
      .filter((b) => Boolean(b && b.id && b.bookingNumber));
  }

  if (eventsRes.rows.length > 0) {
    store.bookingEvents = eventsRes.rows.map((r) => ({
      id: r.id,
      bookingId: r.booking_id,
      eventType: r.event_type as BookingEvent['eventType'],
      summary: r.summary,
      actor: r.actor,
      previousValue: r.previous_value ?? undefined,
      newValue: r.new_value ?? undefined,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  if (syncJobsRes.rows.length > 0) {
    store.syncJobs = syncJobsRes.rows
      .map((r) => r.payload_json as SyncJob)
      .filter((j) => Boolean(j && j.id));
  }

  if (checkpointsRes.rows.length > 0) {
    const nextCp: Record<string, { cursor: string; updatedAt: string; recordsCount: number }> = {};
    for (const r of checkpointsRes.rows) {
      nextCp[r.scope_key] = {
        cursor: r.cursor_value,
        updatedAt: new Date(r.updated_at).toISOString(),
        recordsCount: Number(r.records_count || 0),
      };
    }
    store.syncCheckpoints = nextCp;
  }

  if (notifRes.rows.length > 0) {
    store.notifications = notifRes.rows
      .map((r) => r.payload_json as SystemNotification)
      .filter((n) => Boolean(n && n.id));
  }

  if (settingsRes.rows[0]?.setting_value) {
    store.settings = settingsRes.rows[0].setting_value as SystemSettings;
  }

  if (integrationRes.rows[0]?.state_json) {
    store.integration = integrationRes.rows[0].state_json as IntegrationCredentialState;
  }

  if (credentialRes.rows[0]) {
    const row = credentialRes.rows[0];
    store.encryptedCredential = {
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.auth_tag,
      algorithm: 'aes-256-gcm',
    } as EncryptedPayload;
  }

  if (filtersRes.rows.length > 0) {
    store.savedFilters = filtersRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      shared: Boolean(r.shared),
      query: r.query_json as SavedFilter['query'],
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  if (viewsRes.rows.length > 0) {
    store.savedViews = viewsRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      visibleColumns: r.visible_columns as SavedView['visibleColumns'],
      density: (r.density === 'compact' ? 'compact' : 'comfortable') as SavedView['density'],
    }));
  }

  if (healthRes.rows.length > 0) {
    const loadedChecks = healthRes.rows
      .map((r) => r.payload_json as HealthCheckItem)
      .filter((h) => Boolean(h && h.service));
    if (loadedChecks.length > 0) store.healthChecks = loadedChecks;
  }

  if (incidentsRes.rows.length > 0) {
    store.incidents = incidentsRes.rows
      .map((r) => r.payload_json as IncidentRecord)
      .filter((i) => Boolean(i && i.id));
  }

  if (reconcileRes.rows.length > 0) {
    store.reconciliations = reconcileRes.rows
      .map((r) => r.payload_json as ReconciliationRecord)
      .filter((rc) => Boolean(rc && rc.id));
  }

  if (mergesRes.rows.length > 0) {
    store.customerMerges = mergesRes.rows
      .map((r) => r.payload_json as CustomerMergeRecord)
      .filter((m) => Boolean(m && m.id));
  }

  if (auditRes.rows.length > 0) {
    store.auditLogs = auditRes.rows.map((r) => ({
      id: r.id,
      action: r.action,
      actor: r.actor,
      targetType: r.target_type,
      targetId: r.target_id ?? undefined,
      summary: r.summary,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  // Env ADMIN_PASSCODE always overrides any claimed fallback hash
  const envPass = getAdminPasscode();
  if (envPass) {
    store.auth.claimedAdminHash = hashPassword(envPass);
    store.auth.lockEnforced = true;
  } else if (adminUserRes.rows[0]?.password_hash) {
    store.auth.claimedAdminHash = adminUserRes.rows[0].password_hash;
    store.auth.lockEnforced = true;
  }

  hydratedOnce = true;
  lastHydratedAtMs = Date.now();
}

export async function ensureStoreHydrated(force = false): Promise<void> {
  if (!isDatabaseConfigured()) return;

  const isStale = isServerless() && Date.now() - lastHydratedAtMs > SERVERLESS_REHYDRATE_INTERVAL_MS;
  if (hydratedOnce && !force && !isStale) return;

  if (!hydrateInFlight) {
    hydrateInFlight = hydrateStoreFromDatabase().finally(() => {
      hydrateInFlight = null;
    });
  }
  await hydrateInFlight;
}

// ============================================================
// TARGETED PERSISTENCE HELPERS (Fire-safe & Parameterized)
// ============================================================
async function runPersist(label: string, fn: () => Promise<void>): Promise<void> {
  if (!isDatabaseConfigured()) return;
  try {
    await ensureSchemaInitialized();
    await fn();
  } catch (err) {
    logger.error('db_persist_failed', { operation: label, error: err });
  }
}

export async function persistBooking(b: Booking): Promise<void> {
  await runPersist('persistBooking', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO bookings (
         id, booking_number, source_id, customer_id, booking_status, raw_status,
         pickup_execution_status, dropoff_execution_status, extension_status,
         created_at_utc, pickup_at_utc, dropoff_at_utc, original_dropoff_at_utc,
         source_updated_at_utc, data_fingerprint, pickup_location, return_location,
         vehicle_json, payment_json, discounts_json, raw_payload,
         data_integrity_issue, missing_from_source_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9,
         $10, $11, $12, $13,
         $14, $15, $16, $17,
         $18::jsonb, $19::jsonb, $20::jsonb, $21::jsonb,
         $22, $23, NOW()
       ) ON CONFLICT (booking_number) DO UPDATE SET
         customer_id = EXCLUDED.customer_id,
         booking_status = EXCLUDED.booking_status,
         raw_status = EXCLUDED.raw_status,
         pickup_execution_status = EXCLUDED.pickup_execution_status,
         dropoff_execution_status = EXCLUDED.dropoff_execution_status,
         extension_status = EXCLUDED.extension_status,
         pickup_at_utc = EXCLUDED.pickup_at_utc,
         dropoff_at_utc = EXCLUDED.dropoff_at_utc,
         original_dropoff_at_utc = EXCLUDED.original_dropoff_at_utc,
         source_updated_at_utc = EXCLUDED.source_updated_at_utc,
         data_fingerprint = EXCLUDED.data_fingerprint,
         pickup_location = EXCLUDED.pickup_location,
         return_location = EXCLUDED.return_location,
         vehicle_json = EXCLUDED.vehicle_json,
         payment_json = EXCLUDED.payment_json,
         discounts_json = EXCLUDED.discounts_json,
         raw_payload = EXCLUDED.raw_payload,
         data_integrity_issue = EXCLUDED.data_integrity_issue,
         missing_from_source_at = EXCLUDED.missing_from_source_at,
         updated_at = NOW()`,
      [
        toStableUuid(b.id),
        b.bookingNumber,
        b.sourceId,
        toStableUuid(b.customerId),
        b.bookingStatus,
        b.rawStatus ?? b.bookingStatus,
        b.pickupExecutionStatus,
        b.dropoffExecutionStatus,
        b.extensionStatus,
        b.createdAt,
        b.pickupAt,
        b.dropoffAt,
        b.originalDropoffAt ?? null,
        b.sourceUpdatedAt,
        b.dataFingerprint,
        b.pickupLocation ?? null,
        b.returnLocation ?? null,
        b.vehicle ? JSON.stringify(b.vehicle) : null,
        b.payment ? JSON.stringify(b.payment) : null,
        b.discounts ? JSON.stringify(b.discounts) : null,
        JSON.stringify(b),
        b.dataIntegrityIssue ?? null,
        b.missingFromSourceAt ?? null,
      ],
    );
  });
}

export async function persistCustomer(c: Customer): Promise<void> {
  await runPersist('persistCustomer', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO customers (id, full_name, phone_raw, phone_normalized, national_id, email, merged_from_ids, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
       ON CONFLICT (id) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         phone_raw = EXCLUDED.phone_raw,
         phone_normalized = EXCLUDED.phone_normalized,
         national_id = EXCLUDED.national_id,
         email = EXCLUDED.email,
         merged_from_ids = EXCLUDED.merged_from_ids,
         updated_at = NOW()`,
      [
        toStableUuid(c.id),
        c.fullName,
        c.phoneRaw,
        c.phoneNormalized,
        c.nationalId ?? null,
        c.email ?? null,
        JSON.stringify(c.mergedFromIds ?? []),
        c.createdAt,
        c.updatedAt,
      ],
    );
  });
}

export async function deleteCustomerById(id: string): Promise<void> {
  await runPersist('deleteCustomerById', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(`DELETE FROM customers WHERE id = $1`, [toStableUuid(id)]);
  });
}

export async function persistCustomerMerge(rec: CustomerMergeRecord): Promise<void> {
  await runPersist('persistCustomerMerge', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO customer_merges (external_id, payload_json, merged_at)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (external_id) DO NOTHING`,
      [rec.id, JSON.stringify(rec), rec.mergedAt],
    );
  });
}

export async function persistSettings(settings: SystemSettings): Promise<void> {
  await runPersist('persistSettings', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO system_settings (setting_key, setting_value, updated_at)
       VALUES ('default', $1::jsonb, NOW())
       ON CONFLICT (setting_key) DO UPDATE SET
         setting_value = EXCLUDED.setting_value,
         updated_at = NOW()`,
      [JSON.stringify(settings)],
    );
  });
}

export async function persistIntegration(
  state: IntegrationCredentialState,
  encryptedCredential: EncryptedPayload | null,
): Promise<void> {
  await runPersist('persistIntegration', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO api_integrations (
         id, provider, base_url, auth_scheme, supports_refresh_token,
         last_tested_at, last_successful_connection_at, state_json, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
       ON CONFLICT (provider) DO UPDATE SET
         base_url = EXCLUDED.base_url,
         auth_scheme = EXCLUDED.auth_scheme,
         supports_refresh_token = EXCLUDED.supports_refresh_token,
         last_tested_at = EXCLUDED.last_tested_at,
         last_successful_connection_at = EXCLUDED.last_successful_connection_at,
         state_json = EXCLUDED.state_json,
         updated_at = NOW()`,
      [
        INTEGRATION_UUID,
        INTEGRATION_PROVIDER,
        state.baseUrl,
        state.authScheme,
        state.supportsRefreshToken,
        state.lastTestedAt ?? null,
        state.lastSuccessfulConnectionAt ?? null,
        JSON.stringify(state),
      ],
    );
    if (encryptedCredential) {
      await pool.query(
        `UPDATE api_credentials SET is_active = FALSE WHERE integration_id = $1`,
        [INTEGRATION_UUID],
      );
      await pool.query(
        `INSERT INTO api_credentials (
           id, integration_id, ciphertext, iv, auth_tag, masked_token, status, expires_at, is_active
         ) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, TRUE)`,
        [
          INTEGRATION_UUID,
          encryptedCredential.ciphertext,
          encryptedCredential.iv,
          encryptedCredential.authTag,
          state.maskedToken ?? '••••••',
          state.tokenStatus,
          state.tokenExpiresAt ?? null,
        ],
      );
    }
  });
}

export async function persistNotification(n: SystemNotification): Promise<void> {
  await runPersist('persistNotification', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO notifications (
         id, unique_key, event_type, severity, title, message,
         booking_id, scheduled_for, read_at, acknowledged_at, cancelled_at, created_at, payload_json
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11, $12, $13::jsonb
       ) ON CONFLICT (unique_key) DO UPDATE SET
         severity = EXCLUDED.severity,
         title = EXCLUDED.title,
         message = EXCLUDED.message,
         scheduled_for = EXCLUDED.scheduled_for,
         read_at = EXCLUDED.read_at,
         acknowledged_at = EXCLUDED.acknowledged_at,
         cancelled_at = EXCLUDED.cancelled_at,
         payload_json = EXCLUDED.payload_json`,
      [
        toStableUuid(n.id),
        n.uniqueKey,
        n.eventType,
        n.severity,
        n.title,
        n.message,
        n.bookingId ? toStableUuid(n.bookingId) : null,
        n.scheduledFor ?? null,
        n.readAt ?? null,
        n.acknowledgedAt ?? null,
        n.cancelledAt ?? null,
        n.createdAt,
        JSON.stringify(n),
      ],
    );
  });
}

export async function syncNotificationsSnapshot(notifications: SystemNotification[]): Promise<void> {
  await runPersist('syncNotificationsSnapshot', async () => {
    const pool = getPool();
    if (!pool) return;
    const keys = notifications.map((n) => n.uniqueKey);
    if (keys.length === 0) {
      await pool.query(`DELETE FROM notifications`);
      return;
    }
    await pool.query(`DELETE FROM notifications WHERE NOT (unique_key = ANY($1::text[]))`, [keys]);
    for (const n of notifications) {
      await persistNotification(n);
    }
  });
}

export async function persistSavedFilter(f: SavedFilter): Promise<void> {
  await runPersist('persistSavedFilter', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO saved_filters (id, name, shared, query_json, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         shared = EXCLUDED.shared,
         query_json = EXCLUDED.query_json,
         updated_at = NOW()`,
      [toStableUuid(f.id), f.name, f.shared, JSON.stringify(f.query), f.createdAt, f.updatedAt],
    );
  });
}

export async function deleteSavedFilter(id: string): Promise<void> {
  await runPersist('deleteSavedFilter', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(`DELETE FROM saved_filters WHERE id = $1`, [toStableUuid(id)]);
  });
}

export async function persistSyncJob(j: SyncJob): Promise<void> {
  await runPersist('persistSyncJob', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO sync_jobs (
         id, job_type, status, target_param, started_at, finished_at,
         duration_ms, total_discovered, processed_count, added_count,
         updated_count, unchanged_count, failed_count, failure_reasons,
         checkpoint_cursor, payload_json
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10,
         $11, $12, $13, $14::jsonb,
         $15, $16::jsonb
       ) ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         finished_at = EXCLUDED.finished_at,
         duration_ms = EXCLUDED.duration_ms,
         processed_count = EXCLUDED.processed_count,
         added_count = EXCLUDED.added_count,
         updated_count = EXCLUDED.updated_count,
         unchanged_count = EXCLUDED.unchanged_count,
         failed_count = EXCLUDED.failed_count,
         failure_reasons = EXCLUDED.failure_reasons,
         checkpoint_cursor = EXCLUDED.checkpoint_cursor,
         payload_json = EXCLUDED.payload_json`,
      [
        toStableUuid(j.id),
        j.type,
        j.status,
        j.targetParam ?? null,
        j.startedAt,
        j.finishedAt ?? null,
        j.durationMs,
        j.totalDiscovered,
        j.processedCount,
        j.addedCount,
        j.updatedCount,
        j.unchangedCount,
        j.failedCount,
        JSON.stringify(j.failureReasons ?? []),
        j.checkpointCursor ?? null,
        JSON.stringify(j),
      ],
    );
  });
}

export async function persistSyncCheckpoints(): Promise<void> {
  await runPersist('persistSyncCheckpoints', async () => {
    const pool = getPool();
    if (!pool) return;
    for (const [scopeKey, cp] of Object.entries(store.syncCheckpoints)) {
      await pool.query(
        `INSERT INTO sync_checkpoints (scope_key, cursor_value, records_count, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (scope_key) DO UPDATE SET
           cursor_value = EXCLUDED.cursor_value,
           records_count = EXCLUDED.records_count,
           updated_at = EXCLUDED.updated_at`,
        [scopeKey, cp.cursor, cp.recordsCount, cp.updatedAt],
      );
    }
  });
}

export async function persistReconciliation(rec: ReconciliationRecord): Promise<void> {
  await runPersist('persistReconciliation', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO reconciliations (external_id, date_key, payload_json, checked_at)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (external_id) DO UPDATE SET
         payload_json = EXCLUDED.payload_json,
         checked_at = EXCLUDED.checked_at`,
      [rec.id, rec.dateKey, JSON.stringify(rec), rec.checkedAt],
    );
  });
}

export async function persistIncident(inc: IncidentRecord): Promise<void> {
  await runPersist('persistIncident', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO incidents (external_id, payload_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (external_id) DO UPDATE SET
         payload_json = EXCLUDED.payload_json,
         updated_at = NOW()`,
      [inc.id, JSON.stringify(inc)],
    );
  });
}

export async function persistHealthChecks(checks: HealthCheckItem[]): Promise<void> {
  await runPersist('persistHealthChecks', async () => {
    const pool = getPool();
    if (!pool) return;
    for (const hc of checks) {
      await pool.query(
        `INSERT INTO system_health_checks (id, service, status, latency_ms, failure_reason, technical_details, checked_at, payload_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           latency_ms = EXCLUDED.latency_ms,
           failure_reason = EXCLUDED.failure_reason,
           technical_details = EXCLUDED.technical_details,
           checked_at = EXCLUDED.checked_at,
           payload_json = EXCLUDED.payload_json`,
        [
          toStableUuid(hc.id),
          hc.service,
          hc.status,
          hc.latencyMs,
          hc.failureReason ?? null,
          hc.technicalDetails ?? null,
          hc.checkedAt,
          JSON.stringify(hc),
        ],
      );
    }
  });
}

export async function persistLatestAuditLog(log: AuditLogEntry | undefined): Promise<void> {
  if (!log) return;
  await runPersist('persistLatestAuditLog', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO audit_logs (id, action, actor, target_type, target_id, summary, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO NOTHING`,
      [
        toStableUuid(log.id),
        log.action,
        log.actor,
        log.targetType,
        log.targetId ?? null,
        log.summary,
        log.createdAt,
      ],
    );
  });
}

export async function persistLatestBookingEvent(ev: BookingEvent | undefined): Promise<void> {
  if (!ev) return;
  await runPersist('persistLatestBookingEvent', async () => {
    const pool = getPool();
    if (!pool) return;
    await pool.query(
      `INSERT INTO booking_events (id, booking_id, event_type, summary, actor, previous_value, new_value, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [
        toStableUuid(ev.id),
        toStableUuid(ev.bookingId),
        ev.eventType,
        ev.summary,
        ev.actor,
        ev.previousValue ?? null,
        ev.newValue ?? null,
        ev.createdAt,
      ],
    );
  });
}

export async function persistRestoreBackup(
  customers: Customer[],
  bookings: Booking[],
): Promise<void> {
  await runPersist('persistRestoreBackup', async () => {
    const pool = getPool();
    if (!pool) return;
    for (const c of customers) {
      await persistCustomer(c);
    }
    for (const b of bookings) {
      await persistBooking(b);
    }
  });
}

// ============================================================
// PERSISTENT AUTH & SERVERLESS-SAFE SESSIONS
// ============================================================
export async function persistClaimedAdminHash(passwordHash: string): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  await ensureSchemaInitialized();
  await pool.query(
    `INSERT INTO users (id, email, full_name, password_hash, role, updated_at)
     VALUES ($1, $2, 'مدير العمليات', $3, 'admin', NOW())
     ON CONFLICT (email) DO UPDATE SET
       password_hash = EXCLUDED.password_hash,
       updated_at = NOW()`,
    [ADMIN_USER_UUID, ADMIN_USER_EMAIL, passwordHash],
  );
}

export async function createPersistentSession(
  rawToken: string,
  user: string,
  role: 'admin' | 'operator',
): Promise<void> {
  const createdAt = new Date().toISOString();
  store.auth.sessions.set(rawToken, { user, role, createdAt });

  const pool = getPool();
  if (!pool) return;
  await ensureSchemaInitialized();

  // Ensure admin user record exists for FK integrity (even when authenticated via env ADMIN_PASSCODE)
  const fallbackHash = store.auth.claimedAdminHash ?? '';
  await pool.query(
    `INSERT INTO users (id, email, full_name, password_hash, role, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (email) DO NOTHING`,
    [ADMIN_USER_UUID, ADMIN_USER_EMAIL, user, fallbackHash, role],
  );

  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await pool.query(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at)
     VALUES (gen_random_uuid(), $1, $2, $3)
     ON CONFLICT (token_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
    [ADMIN_USER_UUID, tokenHash, expiresAt],
  );
}

export async function validatePersistentSession(
  rawToken: string | null,
): Promise<{ user: string; role: 'admin' | 'operator'; createdAt: string } | null> {
  if (!rawToken) return null;

  const mem = store.auth.sessions.get(rawToken);
  if (mem) return mem;

  const pool = getPool();
  if (!pool) return null;

  try {
    await ensureSchemaInitialized();
    const tokenHash = hashSessionToken(rawToken);
    const res = await pool.query<{ full_name: string; role: string; created_at: Date }>(
      `SELECT u.full_name, u.role, s.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash],
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    const session = {
      user: row.full_name || 'مدير العمليات',
      role: (row.role === 'operator' ? 'operator' : 'admin') as 'admin' | 'operator',
      createdAt: new Date(row.created_at).toISOString(),
    };
    store.auth.sessions.set(rawToken, session);
    return session;
  } catch (err) {
    logger.error('session_validation_failed', { error: err });
    return null;
  }
}

export async function deletePersistentSession(rawToken: string | null): Promise<void> {
  if (!rawToken) return;
  store.auth.sessions.delete(rawToken);

  const pool = getPool();
  if (!pool) return;
  try {
    await ensureSchemaInitialized();
    await pool.query(`DELETE FROM sessions WHERE token_hash = $1`, [hashSessionToken(rawToken)]);
  } catch (err) {
    logger.error('session_delete_failed', { error: err });
  }
}
