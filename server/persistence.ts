import type {
  AuditLogEntry,
  Booking,
  BookingEvent,
  BookingExtensionRecord,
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
} from '../src/types.ts';
import { isDriverDeliveredStatus, mergeExtensionRecords } from '../src/lib/bookingRules.ts';
import { isStrictlyCreatedReservation } from '../src/lib/createdReservations.ts';
import { compareOfficialReservationOrder } from '../src/lib/reservationOrder.ts';
import { toValidIsoOrNull } from '../src/lib/time.ts';
import { type EncryptedPayload, hashPassword } from './crypto.ts';
import { ensureSchemaInitialized, getPool, hashSessionToken, toStableUuid, trackedQuery } from './db.ts';
import { getAdminPasscode, isDatabaseConfigured, isServerless } from './env.ts';
import { logger } from './logger.ts';
import { store } from './store.ts';

const EPOCH_ISO = new Date(0).toISOString();

function safeTs(value: unknown, fallback = EPOCH_ISO): string {
  return toValidIsoOrNull(value) ?? fallback;
}

function safeTsOrNull(value: unknown): string | null {
  return toValidIsoOrNull(value);
}

const ADMIN_USER_EMAIL = 'admin@topgun.local';
const ADMIN_USER_UUID = toStableUuid('user:admin@topgun.local');
const INTEGRATION_PROVIDER = 'rental_gate';
const INTEGRATION_UUID = toStableUuid('integration:rental_gate');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let hydratedOnce = false;
let lastHydratedAtMs = 0;
let hydrateInFlight: Promise<void> | null = null;

let lastDbWatermark: string | null = null;

// In serverless environments, verify DB freshness cheaply before reloading shared state
const SERVERLESS_REHYDRATE_INTERVAL_MS = 30_000;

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
          safeTs(c.createdAt),
          safeTs(c.updatedAt),
        ],
      );
    }

    for (const b of store.bookings) {
      if (!b || !b.id || !b.bookingNumber) continue;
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
          b.sourceId ?? '',
          toStableUuid(b.customerId),
          b.bookingStatus,
          b.rawStatus ?? b.bookingStatus,
          b.pickupExecutionStatus,
          b.dropoffExecutionStatus,
          b.extensionStatus,
          safeTs(b.createdAt),
          safeTs(b.pickupAt),
          safeTs(b.dropoffAt),
          safeTsOrNull(b.originalDropoffAt),
          safeTs(b.sourceUpdatedAt),
          b.dataFingerprint ?? '',
          b.pickupLocation ?? null,
          b.returnLocation ?? null,
          b.vehicle ? JSON.stringify(b.vehicle) : null,
          b.payment ? JSON.stringify(b.payment) : null,
          b.discounts ? JSON.stringify(b.discounts) : null,
          JSON.stringify(b),
          b.dataIntegrityIssue ?? null,
          safeTsOrNull(b.missingFromSourceAt),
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
          safeTs(ev.createdAt),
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
          safeTs(j.startedAt),
          safeTsOrNull(j.finishedAt),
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
        [scopeKey, cp.cursor, cp.recordsCount, safeTs(cp.updatedAt)],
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
          safeTsOrNull(n.scheduledFor),
          safeTsOrNull(n.readAt),
          safeTsOrNull(n.acknowledgedAt),
          safeTsOrNull(n.cancelledAt),
          safeTs(n.createdAt),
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
  const settingsCheck = await trackedQuery<{ setting_value: SystemSettings }>(
    pool,
    `SELECT setting_value FROM system_settings WHERE setting_key = 'default' LIMIT 1`,
  );

  if (settingsCheck.rowCount === 0) {
    await seedDatabaseFromMemoryStore();
  }

  // Batch queries into pool-friendly waves (max 4 concurrent per wave) so serverless pool (max=5) never starves
  const [customersRes, bookingsRes, eventsRes, syncJobsRes] = await Promise.all([
    trackedQuery(pool, `SELECT id, full_name, phone_raw, phone_normalized, national_id, email, merged_from_ids, created_at, updated_at FROM customers ORDER BY created_at DESC`),
    trackedQuery(pool, `SELECT raw_payload FROM bookings ORDER BY created_at_utc DESC, source_id DESC`),
    trackedQuery(pool, `SELECT id, booking_id, event_type, summary, actor, previous_value, new_value, created_at FROM booking_events ORDER BY created_at DESC LIMIT 300`),
    trackedQuery(pool, `SELECT payload_json FROM sync_jobs ORDER BY started_at DESC LIMIT 40`),
  ]);

  const [checkpointsRes, notifRes, settingsRes, integrationRes] = await Promise.all([
    trackedQuery(pool, `SELECT scope_key, cursor_value, records_count, updated_at FROM sync_checkpoints`),
    trackedQuery(pool, `SELECT payload_json FROM notifications ORDER BY created_at DESC LIMIT 120`),
    trackedQuery(pool, `SELECT setting_value FROM system_settings WHERE setting_key = 'default' LIMIT 1`),
    trackedQuery(pool, `SELECT state_json FROM api_integrations WHERE provider = $1 LIMIT 1`, [INTEGRATION_PROVIDER]),
  ]);

  const [credentialRes, filtersRes, viewsRes, healthRes] = await Promise.all([
    trackedQuery(pool, `SELECT ciphertext, iv, auth_tag FROM api_credentials WHERE integration_id = $1 AND is_active = TRUE ORDER BY created_at DESC LIMIT 1`, [INTEGRATION_UUID]),
    trackedQuery(pool, `SELECT id, name, shared, query_json, created_at, updated_at FROM saved_filters ORDER BY updated_at DESC`),
    trackedQuery(pool, `SELECT id, name, visible_columns, density FROM saved_views`),
    trackedQuery(pool, `SELECT payload_json FROM system_health_checks ORDER BY service ASC`),
  ]);

  const [incidentsRes, reconcileRes, mergesRes, auditRes] = await Promise.all([
    trackedQuery(pool, `SELECT payload_json FROM incidents ORDER BY updated_at DESC`),
    trackedQuery(pool, `SELECT payload_json FROM reconciliations ORDER BY checked_at DESC LIMIT 25`),
    trackedQuery(pool, `SELECT payload_json FROM customer_merges ORDER BY merged_at DESC LIMIT 50`),
    trackedQuery(pool, `SELECT id, action, actor, target_type, target_id, summary, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 200`),
  ]);

  const adminUserRes = await trackedQuery(
    pool,
    `SELECT password_hash FROM users WHERE email = $1 LIMIT 1`,
    [ADMIN_USER_EMAIL],
  );

  store.customers = customersRes.rows.map((r) => ({
    id: r.id,
    fullName: r.full_name,
    phoneRaw: r.phone_raw,
    phoneNormalized: r.phone_normalized,
    nationalId: r.national_id ?? undefined,
    email: r.email ?? undefined,
    mergedFromIds: Array.isArray(r.merged_from_ids) ? r.merged_from_ids : undefined,
    createdAt: safeTs(r.created_at),
    updatedAt: safeTs(r.updated_at),
  }));

  store.bookings = bookingsRes.rows
    .map((r) => {
      const b = r.raw_payload as Booking;
      if (!b || !b.id || !b.bookingNumber) return null;
      const rawStatus = b.rawStatus ?? b.bookingStatus;
      if (isDriverDeliveredStatus(rawStatus) && b.bookingStatus !== 'completed') {
        return {
          ...b,
          rawStatus,
          officialStatus: rawStatus,
          bookingStatus: 'completed' as const,
          pickupExecutionStatus: 'completed' as const,
          dropoffExecutionStatus: 'completed' as const,
          isDriverDeliveredCompleted: true,
        };
      }
      return b;
    })
    .filter((b): b is Booking => Boolean(b))
    .sort(compareOfficialReservationOrder);

  // Merge relational booking_extensions history so it never drifts from raw_payload
  try {
    const extRes = await trackedQuery(
      pool,
      `SELECT id, booking_id, extended_at_utc, previous_dropoff_at_utc, new_dropoff_at_utc,
              requested_new_dropoff_at_utc, confirmed_official_date_utc, duration_hours,
              amount, currency, status, source, confirmed_at_utc, api_reference,
              recorded_at_utc, note, actor, target_field, idempotency_key, sync_state, api_response_summary
       FROM booking_extensions
       ORDER BY recorded_at_utc ASC`,
    );
    if (extRes.rows.length > 0) {
      const byBookingUuid = new Map<string, BookingExtensionRecord[]>();
      for (const r of extRes.rows) {
        const rec: BookingExtensionRecord = {
          id: r.id,
          extendedAt: safeTs(r.extended_at_utc),
          previousDropoffAt: safeTs(r.previous_dropoff_at_utc),
          newDropoffAt: safeTs(r.new_dropoff_at_utc),
          requestedNewDropoffAt: safeTsOrNull(r.requested_new_dropoff_at_utc) ?? undefined,
          confirmedOfficialDate: safeTsOrNull(r.confirmed_official_date_utc) ?? undefined,
          durationHours: Number(r.duration_hours || 0),
          amount: r.amount !== null && r.amount !== undefined ? Number(r.amount) : undefined,
          currency: r.currency ?? undefined,
          status: r.status as BookingExtensionRecord['status'],
          source: r.source as BookingExtensionRecord['source'],
          confirmedAt: safeTsOrNull(r.confirmed_at_utc) ?? undefined,
          apiReference: r.api_reference ?? undefined,
          recordedAt: safeTs(r.recorded_at_utc),
          note: r.note ?? undefined,
          actor: r.actor ?? undefined,
          targetField: (r.target_field === 'pickupAt' ? 'pickupAt' : 'dropoffAt') as BookingExtensionRecord['targetField'],
          idempotencyKey: r.idempotency_key ?? undefined,
          syncState: r.sync_state ?? undefined,
          apiResponseSummary: r.api_response_summary ?? undefined,
        };
        const arr = byBookingUuid.get(r.booking_id) ?? [];
        arr.push(rec);
        byBookingUuid.set(r.booking_id, arr);
      }
      store.bookings = store.bookings.map((b) => {
        const dbExts = byBookingUuid.get(toStableUuid(b.id));
        if (!dbExts || dbExts.length === 0) return b;
        return {
          ...b,
          extensions: mergeExtensionRecords(b.extensions, dbExts),
        };
      });
    }
  } catch (err) {
    logger.warn('booking_extensions_hydrate_skipped', { error: err instanceof Error ? err.message : String(err) });
  }

  store.bookingEvents = eventsRes.rows.map((r) => ({
    id: r.id,
    bookingId: r.booking_id,
    eventType: r.event_type as BookingEvent['eventType'],
    summary: r.summary,
    actor: r.actor,
    previousValue: r.previous_value ?? undefined,
    newValue: r.new_value ?? undefined,
    createdAt: safeTs(r.created_at),
  }));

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
        updatedAt: safeTs(r.updated_at),
        recordsCount: Number(r.records_count || 0),
      };
    }
    store.syncCheckpoints = nextCp;
  }

  const createdBookingIds = new Set(
    store.bookings.filter(isStrictlyCreatedReservation).map((b) => b.id),
  );
  store.notifications = notifRes.rows
    .map((r) => r.payload_json as SystemNotification)
    .filter((n) => Boolean(n && n.id) && !(n.bookingId && createdBookingIds.has(n.bookingId)));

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
  } else if (integrationRes.rows[0]?.state_json && !store.integration.hasToken) {
    store.encryptedCredential = null;
  }

  if (filtersRes.rows.length > 0) {
    store.savedFilters = filtersRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      shared: Boolean(r.shared),
      query: r.query_json as SavedFilter['query'],
      createdAt: safeTs(r.created_at),
      updatedAt: safeTs(r.updated_at),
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

  store.reconciliations = reconcileRes.rows
    .map((r) => r.payload_json as ReconciliationRecord)
    .filter((rc) => Boolean(rc && rc.id));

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
      createdAt: safeTs(r.created_at),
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
  try {
    const wmRes = await trackedQuery<{ wm: string | null }>(
      pool,
      `SELECT CONCAT(
         COALESCE((SELECT MAX(updated_at)::text FROM bookings), ''), '|',
         (SELECT COUNT(*)::text FROM bookings), '|',
         COALESCE((SELECT MAX(updated_at)::text FROM system_settings), ''), '|',
         COALESCE((SELECT MAX(started_at)::text FROM sync_jobs), '')
       ) AS wm`,
    );
    lastDbWatermark = wmRes.rows[0]?.wm ?? null;
  } catch {
    lastDbWatermark = null;
  }
}

export async function ensureStoreHydrated(force = false): Promise<void> {
  if (!isDatabaseConfigured()) return;

  const isStale = isServerless() && Date.now() - lastHydratedAtMs > SERVERLESS_REHYDRATE_INTERVAL_MS;
  if (hydratedOnce && !force && !isStale) return;

  // On warm serverless reuse, check the cheap watermark before doing a full reload
  if (hydratedOnce && !force && isStale && lastDbWatermark !== null) {
    const pool = getPool();
    if (pool) {
      try {
        const wmRes = await trackedQuery<{ wm: string | null }>(
          pool,
          `SELECT CONCAT(
             COALESCE((SELECT MAX(updated_at)::text FROM bookings), ''), '|',
             (SELECT COUNT(*)::text FROM bookings), '|',
             COALESCE((SELECT MAX(updated_at)::text FROM system_settings), ''), '|',
             COALESCE((SELECT MAX(started_at)::text FROM sync_jobs), '')
           ) AS wm`,
        );
        const currentWm = wmRes.rows[0]?.wm ?? null;
        if (currentWm === lastDbWatermark) {
          lastHydratedAtMs = Date.now();
          return;
        }
      } catch {
        // Fall through to full rehydration attempt
      }
    }
  }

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
         actual_pickup_at_utc, actual_dropoff_at_utc,
         source_updated_at_utc, data_fingerprint, pickup_location, return_location,
         company_name, vehicle_json, payment_json, discounts_json,
         cancellation_json, rejection_json, raw_payload,
         data_integrity_issue, missing_from_source_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9,
         $10, $11, $12, $13,
         $14, $15,
         $16, $17, $18, $19,
         $20, $21::jsonb, $22::jsonb, $23::jsonb,
         $24::jsonb, $25::jsonb, $26::jsonb,
         $27, $28, NOW()
       ) ON CONFLICT (booking_number) DO UPDATE SET
         customer_id = EXCLUDED.customer_id,
         booking_status = EXCLUDED.booking_status,
         raw_status = EXCLUDED.raw_status,
         pickup_execution_status = EXCLUDED.pickup_execution_status,
         dropoff_execution_status = EXCLUDED.dropoff_execution_status,
         extension_status = EXCLUDED.extension_status,
         created_at_utc = EXCLUDED.created_at_utc,
         pickup_at_utc = EXCLUDED.pickup_at_utc,
         dropoff_at_utc = EXCLUDED.dropoff_at_utc,
         original_dropoff_at_utc = EXCLUDED.original_dropoff_at_utc,
         actual_pickup_at_utc = COALESCE(EXCLUDED.actual_pickup_at_utc, bookings.actual_pickup_at_utc),
         actual_dropoff_at_utc = COALESCE(EXCLUDED.actual_dropoff_at_utc, bookings.actual_dropoff_at_utc),
         source_updated_at_utc = EXCLUDED.source_updated_at_utc,
         data_fingerprint = EXCLUDED.data_fingerprint,
         pickup_location = EXCLUDED.pickup_location,
         return_location = EXCLUDED.return_location,
         company_name = COALESCE(EXCLUDED.company_name, bookings.company_name),
         vehicle_json = EXCLUDED.vehicle_json,
         payment_json = EXCLUDED.payment_json,
         discounts_json = EXCLUDED.discounts_json,
         cancellation_json = COALESCE(EXCLUDED.cancellation_json, bookings.cancellation_json),
         rejection_json = COALESCE(EXCLUDED.rejection_json, bookings.rejection_json),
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
        b.rawStatus ?? null,
        b.pickupExecutionStatus,
        b.dropoffExecutionStatus,
        b.extensionStatus,
        safeTs(b.createdAt),
        safeTs(b.pickupAt),
        safeTs(b.dropoffAt),
        safeTsOrNull(b.originalDropoffAt),
        safeTsOrNull(b.actualPickupAt),
        safeTsOrNull(b.actualDropoffAt),
        safeTs(b.sourceUpdatedAt),
        b.dataFingerprint,
        b.pickupLocation ?? null,
        b.returnLocation ?? null,
        b.vehicle?.companyName ?? null,
        b.vehicle ? JSON.stringify(b.vehicle) : null,
        b.payment ? JSON.stringify(b.payment) : null,
        b.discounts ? JSON.stringify(b.discounts) : null,
        b.cancellation ? JSON.stringify(b.cancellation) : null,
        b.rejection ? JSON.stringify(b.rejection) : null,
        JSON.stringify(b),
        b.dataIntegrityIssue ?? null,
        safeTsOrNull(b.missingFromSourceAt),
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

export async function persistCustomersBatch(customers: Customer[]): Promise<void> {
  if (customers.length === 0) return;
  await runPersist('persistCustomersBatch', async () => {
    const pool = getPool();
    if (!pool) return;
    const dedup = new Map<string, Customer>();
    for (const c of customers) dedup.set(toStableUuid(c.id), c);
    const uniqueList = Array.from(dedup.entries());
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const chunkSize = 100;
      for (let i = 0; i < uniqueList.length; i += chunkSize) {
        const chunk = uniqueList.slice(i, i + chunkSize);
        const values: unknown[] = [];
        const placeholders = chunk.map(([uuid, c], idx) => {
          const base = idx * 9;
          values.push(
            uuid,
            c.fullName,
            c.phoneRaw,
            c.phoneNormalized,
            c.nationalId ?? null,
            c.email ?? null,
            JSON.stringify(c.mergedFromIds ?? []),
            c.createdAt,
            c.updatedAt,
          );
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::jsonb, $${base + 8}, $${base + 9})`;
        });
        await client.query(
          `INSERT INTO customers (id, full_name, phone_raw, phone_normalized, national_id, email, merged_from_ids, created_at, updated_at)
           VALUES ${placeholders.join(', ')}
           ON CONFLICT (id) DO UPDATE SET
             full_name = EXCLUDED.full_name,
             phone_raw = EXCLUDED.phone_raw,
             phone_normalized = EXCLUDED.phone_normalized,
             national_id = EXCLUDED.national_id,
             email = EXCLUDED.email,
             merged_from_ids = EXCLUDED.merged_from_ids,
             updated_at = NOW()`,
          values,
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
}

export async function persistBookingsBatch(bookings: Booking[]): Promise<void> {
  if (bookings.length === 0) return;
  await runPersist('persistBookingsBatch', async () => {
    const pool = getPool();
    if (!pool) return;
    const dedup = new Map<string, Booking>();
    const seenUuids = new Set<string>();
    for (const b of bookings) {
      if (!b || !b.id || typeof b.bookingNumber !== 'string' || !b.bookingNumber.trim()) continue;
      const uuid = toStableUuid(b.id);
      if (seenUuids.has(uuid)) continue;
      dedup.set(b.bookingNumber.trim().toLowerCase(), b);
      seenUuids.add(uuid);
    }
    const uniqueList = Array.from(dedup.values()).map((b) => [toStableUuid(b.id), b] as const);
    if (uniqueList.length === 0) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Non-destructively reconcile booking_number collisions without EVER deleting existing reservations
      const incomingUuids = uniqueList.map(([uuid]) => uuid);
      const existingByUuid = await client.query<{ id: string; booking_number: string }>(
        `SELECT id, booking_number FROM bookings WHERE id = ANY($1::uuid[])`,
        [incomingUuids],
      );
      const targetList: Array<readonly [string, Booking]> = [...uniqueList];
      if (existingByUuid.rows.length > 0) {
        const targetByUuid = new Map(uniqueList.map(([uuid, b]) => [uuid, b]));
        const conflictingNumbers = new Set<string>();
        const candidateNumbers = existingByUuid.rows
          .map((row) => targetByUuid.get(row.id)?.bookingNumber?.trim())
          .filter((n): n is string => Boolean(n));
        if (candidateNumbers.length > 0) {
          const holdersRes = await client.query<{ id: string; booking_number: string }>(
            `SELECT id, booking_number FROM bookings WHERE LOWER(booking_number) = ANY($1::text[])`,
            [candidateNumbers.map((n) => n.toLowerCase())],
          );
          const holderByLower = new Map(
            holdersRes.rows.map((r) => [r.booking_number.toLowerCase(), r.id]),
          );
          for (const row of existingByUuid.rows) {
            const incoming = targetByUuid.get(row.id);
            const nextNum = incoming?.bookingNumber?.trim();
            if (!nextNum || row.booking_number.toLowerCase() === nextNum.toLowerCase()) continue;
            const holderId = holderByLower.get(nextNum.toLowerCase());
            if (holderId && holderId !== row.id) {
              // Preserve both reservations intact; update existing row via ON CONFLICT (booking_number) on the target record
              logger.warn('booking_number_conflict_preserved', {
                existingId: row.id,
                holderId,
                previousNumber: row.booking_number,
                incomingNumber: nextNum,
              });
              conflictingNumbers.add(row.id);
            } else {
              await client.query(
                `UPDATE bookings SET booking_number = $1, updated_at = NOW() WHERE id = $2::uuid`,
                [nextNum, row.id],
              );
              holderByLower.set(nextNum.toLowerCase(), row.id);
            }
          }
        }
        if (conflictingNumbers.size > 0) {
          for (let i = 0; i < targetList.length; i++) {
            const [uuid, b] = targetList[i];
            if (conflictingNumbers.has(uuid)) {
              targetList[i] = [toStableUuid(`${b.id}:${b.bookingNumber}`), b] as const;
            }
          }
        }
      }
      const chunkSize = 70;
      for (let i = 0; i < targetList.length; i += chunkSize) {
        const chunk = targetList.slice(i, i + chunkSize);
        const values: unknown[] = [];
        const placeholders = chunk.map(([uuid, b], idx) => {
          const base = idx * 28;
          values.push(
            uuid,
            b.bookingNumber.trim(),
            b.sourceId ?? '',
            toStableUuid(b.customerId),
            b.bookingStatus,
            b.rawStatus ?? null,
            b.pickupExecutionStatus,
            b.dropoffExecutionStatus,
            b.extensionStatus,
            safeTs(b.createdAt),
            safeTs(b.pickupAt),
            safeTs(b.dropoffAt),
            safeTsOrNull(b.originalDropoffAt),
            safeTsOrNull(b.actualPickupAt),
            safeTsOrNull(b.actualDropoffAt),
            safeTs(b.sourceUpdatedAt),
            b.dataFingerprint ?? '',
            b.pickupLocation ?? null,
            b.returnLocation ?? null,
            b.vehicle?.companyName ?? null,
            b.vehicle ? JSON.stringify(b.vehicle) : null,
            b.payment ? JSON.stringify(b.payment) : null,
            b.discounts ? JSON.stringify(b.discounts) : null,
            b.cancellation ? JSON.stringify(b.cancellation) : null,
            b.rejection ? JSON.stringify(b.rejection) : null,
            JSON.stringify(b),
            b.dataIntegrityIssue ?? null,
            safeTsOrNull(b.missingFromSourceAt),
          );
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, $${base + 15}, $${base + 16}, $${base + 17}, $${base + 18}, $${base + 19}, $${base + 20}, $${base + 21}::jsonb, $${base + 22}::jsonb, $${base + 23}::jsonb, $${base + 24}::jsonb, $${base + 25}::jsonb, $${base + 26}::jsonb, $${base + 27}, $${base + 28})`;
        });
        await client.query(
          `INSERT INTO bookings (
             id, booking_number, source_id, customer_id,
             booking_status, raw_status, pickup_execution_status, dropoff_execution_status,
             extension_status, created_at_utc, pickup_at_utc, dropoff_at_utc,
             original_dropoff_at_utc, actual_pickup_at_utc, actual_dropoff_at_utc,
             source_updated_at_utc, data_fingerprint,
             pickup_location, return_location, company_name,
             vehicle_json, payment_json, discounts_json,
             cancellation_json, rejection_json, raw_payload,
             data_integrity_issue, missing_from_source_at
           ) VALUES ${placeholders.join(', ')}
           ON CONFLICT (booking_number) DO UPDATE SET
             source_id = EXCLUDED.source_id,
             customer_id = EXCLUDED.customer_id,
             booking_status = EXCLUDED.booking_status,
             raw_status = EXCLUDED.raw_status,
             pickup_execution_status = EXCLUDED.pickup_execution_status,
             dropoff_execution_status = EXCLUDED.dropoff_execution_status,
             extension_status = EXCLUDED.extension_status,
             created_at_utc = EXCLUDED.created_at_utc,
             pickup_at_utc = EXCLUDED.pickup_at_utc,
             dropoff_at_utc = EXCLUDED.dropoff_at_utc,
             original_dropoff_at_utc = EXCLUDED.original_dropoff_at_utc,
             actual_pickup_at_utc = COALESCE(EXCLUDED.actual_pickup_at_utc, bookings.actual_pickup_at_utc),
             actual_dropoff_at_utc = COALESCE(EXCLUDED.actual_dropoff_at_utc, bookings.actual_dropoff_at_utc),
             source_updated_at_utc = EXCLUDED.source_updated_at_utc,
             data_fingerprint = EXCLUDED.data_fingerprint,
             pickup_location = EXCLUDED.pickup_location,
             return_location = EXCLUDED.return_location,
             company_name = COALESCE(EXCLUDED.company_name, bookings.company_name),
             vehicle_json = EXCLUDED.vehicle_json,
             payment_json = EXCLUDED.payment_json,
             discounts_json = EXCLUDED.discounts_json,
             cancellation_json = COALESCE(EXCLUDED.cancellation_json, bookings.cancellation_json),
             rejection_json = COALESCE(EXCLUDED.rejection_json, bookings.rejection_json),
             raw_payload = EXCLUDED.raw_payload,
             data_integrity_issue = EXCLUDED.data_integrity_issue,
             missing_from_source_at = EXCLUDED.missing_from_source_at,
             updated_at = NOW()`,
          values,
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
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
    } else if (!state.hasToken) {
      await pool.query(
        `UPDATE api_credentials SET is_active = FALSE WHERE integration_id = $1`,
        [INTEGRATION_UUID],
      );
    }
  });
}

export async function clearAllBookingsInDb(): Promise<void> {
  await runPersist('clearAllBookingsInDb', async () => {
    const pool = getPool();
    if (!pool) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM booking_events`);
      await client.query(`DELETE FROM booking_extensions`);
      await client.query(`DELETE FROM bookings`);
      await client.query(`DELETE FROM reconciliations`);
      await client.query(
        `DELETE FROM notifications
         WHERE booking_id IS NOT NULL
            OR event_type = ANY($1::text[])`,
        [[
          'pickup_overdue',
          'dropoff_overdue',
          'pickup_upcoming',
          'dropoff_upcoming',
          'pickup_in_5m',
          'dropoff_in_5m',
          'pickup_due',
          'dropoff_due',
          'new_booking',
          'pending_booking',
          'reconciliation_mismatch',
        ]],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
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
    const dedup = new Map<string, SystemNotification>();
    for (const n of notifications) {
      if (n && n.uniqueKey) dedup.set(n.uniqueKey, n);
    }
    const list = Array.from(dedup.values());
    const keys = list.map((n) => n.uniqueKey);
    if (keys.length === 0) {
      await pool.query(`DELETE FROM notifications`);
      return;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM notifications WHERE NOT (unique_key = ANY($1::text[]))`, [keys]);
      const chunkSize = 100;
      for (let i = 0; i < list.length; i += chunkSize) {
        const chunk = list.slice(i, i + chunkSize);
        const values: unknown[] = [];
        const placeholders = chunk.map((n, idx) => {
          const base = idx * 13;
          values.push(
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
          );
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}::jsonb)`;
        });
        await client.query(
          `INSERT INTO notifications (
             id, unique_key, event_type, severity, title, message,
             booking_id, scheduled_for, read_at, acknowledged_at, cancelled_at, created_at, payload_json
           ) VALUES ${placeholders.join(', ')}
           ON CONFLICT (unique_key) DO UPDATE SET
             severity = EXCLUDED.severity,
             title = EXCLUDED.title,
             message = EXCLUDED.message,
             scheduled_for = EXCLUDED.scheduled_for,
             read_at = EXCLUDED.read_at,
             acknowledged_at = EXCLUDED.acknowledged_at,
             cancelled_at = EXCLUDED.cancelled_at,
             payload_json = EXCLUDED.payload_json`,
          values,
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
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
    const entries = Object.entries(store.syncCheckpoints);
    if (entries.length === 0) return;
    const values: unknown[] = [];
    const placeholders = entries.map(([scopeKey, cp], idx) => {
      const base = idx * 4;
      values.push(scopeKey, cp.cursor, cp.recordsCount, cp.updatedAt);
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`;
    });
    await pool.query(
      `INSERT INTO sync_checkpoints (scope_key, cursor_value, records_count, updated_at)
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (scope_key) DO UPDATE SET
         cursor_value = EXCLUDED.cursor_value,
         records_count = EXCLUDED.records_count,
         updated_at = EXCLUDED.updated_at`,
      values,
    );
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
  if (checks.length === 0) return;
  await runPersist('persistHealthChecks', async () => {
    const pool = getPool();
    if (!pool) return;
    const values: unknown[] = [];
    const placeholders = checks.map((hc, idx) => {
      const base = idx * 8;
      values.push(
        toStableUuid(hc.id),
        hc.service,
        hc.status,
        hc.latencyMs,
        hc.failureReason ?? null,
        hc.technicalDetails ?? null,
        hc.checkedAt,
        JSON.stringify(hc),
      );
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}::jsonb)`;
    });
    await pool.query(
      `INSERT INTO system_health_checks (id, service, status, latency_ms, failure_reason, technical_details, checked_at, payload_json)
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         latency_ms = EXCLUDED.latency_ms,
         failure_reason = EXCLUDED.failure_reason,
         technical_details = EXCLUDED.technical_details,
         checked_at = EXCLUDED.checked_at,
         payload_json = EXCLUDED.payload_json`,
      values,
    );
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

/**
 * Atomic cross-instance distributed lock backed by PostgreSQL `background_job_locks`.
 * Returns true if the caller acquired the lock, false if another active job holds it.
 * Falls back to `true` when running without PostgreSQL (in-memory lock guards single-process mode).
 */
export async function acquireDistributedSyncLock(
  lockKey: string,
  lockedBy: string,
  ttlMs = 120_000,
): Promise<boolean> {
  const pool = getPool();
  if (!pool) return true;
  try {
    const expiresAt = new Date(Date.now() + Math.max(10_000, ttlMs)).toISOString();
    const res = await pool.query(
      `INSERT INTO background_job_locks (lock_key, locked_by, locked_at, expires_at)
       VALUES ($1, $2, NOW(), $3::timestamptz)
       ON CONFLICT (lock_key) DO UPDATE SET
         locked_by = EXCLUDED.locked_by,
         locked_at = NOW(),
         expires_at = EXCLUDED.expires_at
       WHERE background_job_locks.expires_at < NOW()
          OR background_job_locks.locked_by = EXCLUDED.locked_by
       RETURNING lock_key`,
      [lockKey, lockedBy, expiresAt],
    );
    return (res.rowCount ?? 0) > 0;
  } catch (err) {
    logger.warn('distributed_lock_acquire_failed', { lockKey, error: err });
    return true;
  }
}

export async function releaseDistributedSyncLock(
  lockKey: string,
  lockedBy: string,
): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  try {
    await pool.query(
      `DELETE FROM background_job_locks WHERE lock_key = $1 AND locked_by = $2`,
      [lockKey, lockedBy],
    );
  } catch (err) {
    logger.warn('distributed_lock_release_failed', { lockKey, error: err });
  }
}

export async function auditDatabaseDuplicates(): Promise<{
  duplicateBookingNumbers: Array<{ key: string; count: number }>;
  duplicateSourceIds: Array<{ key: string; count: number }>;
  duplicateCustomerPhones: Array<{ key: string; count: number }>;
  totalBookingsInDb: number;
  totalCustomersInDb: number;
  degraded?: boolean;
  error?: string;
}> {
  const pool = getPool();
  if (!pool) {
    return {
      duplicateBookingNumbers: [],
      duplicateSourceIds: [],
      duplicateCustomerPhones: [],
      totalBookingsInDb: 0,
      totalCustomersInDb: 0,
    };
  }
  try {
    await ensureSchemaInitialized();
    const [dupNumbers, dupSources, dupPhones, counts] = await Promise.all([
      trackedQuery<{ key: string; count: string }>(
        pool,
        `SELECT LOWER(booking_number) AS key, COUNT(*)::text AS count
         FROM bookings
         GROUP BY LOWER(booking_number)
         HAVING COUNT(*) > 1
         LIMIT 100`,
      ),
      trackedQuery<{ key: string; count: string }>(
        pool,
        `SELECT LOWER(source_id) AS key, COUNT(*)::text AS count
         FROM bookings
         WHERE source_id IS NOT NULL AND source_id <> ''
         GROUP BY LOWER(source_id)
         HAVING COUNT(*) > 1
         LIMIT 100`,
      ),
      trackedQuery<{ key: string; count: string }>(
        pool,
        `SELECT phone_normalized AS key, COUNT(*)::text AS count
         FROM customers
         WHERE phone_normalized IS NOT NULL AND phone_normalized <> ''
         GROUP BY phone_normalized
         HAVING COUNT(*) > 1
         LIMIT 100`,
      ),
      trackedQuery<{ bookings: string; customers: string }>(
        pool,
        `SELECT
           (SELECT COUNT(*)::text FROM bookings) AS bookings,
           (SELECT COUNT(*)::text FROM customers) AS customers`,
      ),
    ]);
    return {
      duplicateBookingNumbers: dupNumbers.rows.map((r) => ({ key: r.key, count: Number(r.count) })),
      duplicateSourceIds: dupSources.rows.map((r) => ({ key: r.key, count: Number(r.count) })),
      duplicateCustomerPhones: dupPhones.rows.map((r) => ({ key: r.key, count: Number(r.count) })),
      totalBookingsInDb: Number(counts.rows[0]?.bookings ?? 0),
      totalCustomersInDb: Number(counts.rows[0]?.customers ?? 0),
    };
  } catch (err) {
    logger.error('audit_database_duplicates_failed', { error: err });
    return {
      duplicateBookingNumbers: [],
      duplicateSourceIds: [],
      duplicateCustomerPhones: [],
      totalBookingsInDb: 0,
      totalCustomersInDb: 0,
      degraded: true,
      error: 'تعذّر فحص التكرارات في قاعدة البيانات مؤقتاً.',
    };
  }
}

export async function persistBookingEventsBatch(events: BookingEvent[]): Promise<void> {
  if (events.length === 0) return;
  await runPersist('persistBookingEventsBatch', async () => {
    const pool = getPool();
    if (!pool) return;
    const chunkSize = 100;
    for (let i = 0; i < events.length; i += chunkSize) {
      const chunk = events.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const placeholders = chunk.map((ev, idx) => {
        const base = idx * 8;
        values.push(
          toStableUuid(ev.id),
          toStableUuid(ev.bookingId),
          ev.eventType,
          ev.summary,
          ev.actor,
          ev.previousValue ?? null,
          ev.newValue ?? null,
          ev.createdAt,
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`;
      });
      await pool.query(
        `INSERT INTO booking_events (id, booking_id, event_type, summary, actor, previous_value, new_value, created_at)
         VALUES ${placeholders.join(', ')}
         ON CONFLICT (id) DO NOTHING`,
        values,
      );
    }
  });
}

export async function persistLatestBookingEvent(ev: BookingEvent | undefined): Promise<void> {
  if (!ev) return;
  await persistBookingEventsBatch([ev]);
}

export async function persistBookingExtension(
  bookingId: string,
  ext: BookingExtensionRecord,
): Promise<void> {
  await runPersist('persistBookingExtension', async () => {
    const pool = getPool();
    if (!pool) return;
    const bookingUuid = toStableUuid(bookingId);
    const extUuid = toStableUuid(ext.id);
    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM booking_extensions
       WHERE id = $1
          OR (booking_id = $2 AND $3::text IS NOT NULL AND api_reference = $3)
          OR (booking_id = $2 AND $4::text IS NOT NULL AND idempotency_key = $4)
       LIMIT 1`,
      [extUuid, bookingUuid, ext.apiReference ?? null, ext.idempotencyKey ?? null],
    );
    const targetId = existing.rows[0]?.id ?? extUuid;
    await pool.query(
      `INSERT INTO booking_extensions (
         id, booking_id, extended_at_utc, previous_dropoff_at_utc, new_dropoff_at_utc,
         requested_new_dropoff_at_utc, confirmed_official_date_utc, duration_hours,
         amount, currency, status, source, confirmed_at_utc, api_reference,
         recorded_at_utc, note, actor, target_field, idempotency_key, sync_state, api_response_summary
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8,
         $9, $10, $11, $12, $13, $14,
         $15, $16, $17, $18, $19, $20, $21
       )
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         new_dropoff_at_utc = EXCLUDED.new_dropoff_at_utc,
         confirmed_official_date_utc = COALESCE(EXCLUDED.confirmed_official_date_utc, booking_extensions.confirmed_official_date_utc),
         confirmed_at_utc = COALESCE(EXCLUDED.confirmed_at_utc, booking_extensions.confirmed_at_utc),
         api_reference = COALESCE(EXCLUDED.api_reference, booking_extensions.api_reference),
         idempotency_key = COALESCE(EXCLUDED.idempotency_key, booking_extensions.idempotency_key),
         sync_state = COALESCE(EXCLUDED.sync_state, booking_extensions.sync_state),
         api_response_summary = COALESCE(EXCLUDED.api_response_summary, booking_extensions.api_response_summary)`,
      [
        targetId,
        bookingUuid,
        safeTs(ext.extendedAt),
        safeTs(ext.previousDropoffAt),
        safeTs(ext.newDropoffAt),
        safeTsOrNull(ext.requestedNewDropoffAt),
        safeTsOrNull(ext.confirmedOfficialDate),
        Math.round(Number.isFinite(ext.durationHours) ? ext.durationHours : 0),
        typeof ext.amount === 'number' && Number.isFinite(ext.amount) ? ext.amount : null,
        ext.currency ?? null,
        ext.status,
        ext.source,
        safeTsOrNull(ext.confirmedAt),
        ext.apiReference ?? null,
        safeTs(ext.recordedAt),
        ext.note ?? null,
        ext.actor ?? null,
        ext.targetField ?? 'dropoffAt',
        ext.idempotencyKey ?? null,
        ext.syncState ?? null,
        ext.apiResponseSummary ?? null,
      ],
    );
  });
}

export async function persistRestoreBackup(
  customers: Customer[],
  bookings: Booking[],
): Promise<void> {
  if (!isDatabaseConfigured()) return;
  await persistCustomersBatch(customers);
  await persistBookingsBatch(bookings);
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

const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const SESSION_MEMORY_CACHE_TTL_MS = 30_000;

export async function createPersistentSession(
  rawToken: string,
  user: string,
  role: 'admin' | 'operator',
): Promise<{ user: string; role: 'admin' | 'operator'; createdAt: string; persistedToDb: boolean }> {
  const token = rawToken.trim();
  if (!token) {
    throw new Error('Cannot create session with an empty token.');
  }

  const pool = getPool();
  if (!pool) {
    const createdAt = new Date().toISOString();
    store.auth.sessions.set(token, { user, role, createdAt });
    return { user, role, createdAt, persistedToDb: false };
  }

  await ensureSchemaInitialized();

  // Atomically ensure the admin user exists and insert the session using PostgreSQL's own clock
  // (avoids sessions_user_id_fkey mismatches and app-vs-DB clock skew).
  const fallbackHash = store.auth.claimedAdminHash ?? '';
  const tokenHash = hashSessionToken(token);
  const insertRes = await trackedQuery<{ id: string; created_at: Date; expires_at: Date }>(
    pool,
    `WITH admin_user AS (
       INSERT INTO users (id, email, full_name, password_hash, role, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (email) DO UPDATE SET updated_at = NOW()
       RETURNING id
     )
     INSERT INTO sessions (id, user_id, token_hash, expires_at)
     SELECT gen_random_uuid(), admin_user.id, $6, NOW() + make_interval(secs => $7)
     FROM admin_user
     ON CONFLICT (token_hash) DO UPDATE SET
       expires_at = EXCLUDED.expires_at,
       user_id = EXCLUDED.user_id
     RETURNING id, created_at, expires_at`,
    [ADMIN_USER_UUID, ADMIN_USER_EMAIL, user, fallbackHash, role, tokenHash, SESSION_TTL_SECONDS],
  );

  if (insertRes.rows.length === 0) {
    throw new Error('Session row was not persisted in PostgreSQL.');
  }

  const createdAt = safeTs(insertRes.rows[0].created_at, new Date().toISOString());
  // Populate in-memory cache ONLY after PostgreSQL confirms the row exists
  store.auth.sessions.set(token, { user, role, createdAt });
  return { user, role, createdAt, persistedToDb: true };
}

export async function validatePersistentSession(
  rawToken: string | null,
  options?: { bypassCache?: boolean },
): Promise<{ user: string; role: 'admin' | 'operator'; createdAt: string } | null> {
  const token = rawToken?.trim() ?? '';
  if (!token) return null;

  const pool = getPool();
  const bypassCache = Boolean(options?.bypassCache && pool);

  if (!bypassCache) {
    const mem = store.auth.sessions.get(token);
    if (mem) {
      const createdMs = Date.parse(mem.createdAt);
      const ageMs = Number.isFinite(createdMs) ? Date.now() - createdMs : 0;
      if (Number.isFinite(createdMs) && ageMs > SESSION_TTL_MS) {
        store.auth.sessions.delete(token);
      } else if (!pool || !isServerless() || ageMs < SESSION_MEMORY_CACHE_TTL_MS) {
        return mem;
      }
    }
  }

  if (!pool) return null;

  await ensureSchemaInitialized();
  const tokenHash = hashSessionToken(token);
  const res = await trackedQuery<{ full_name: string; role: string; created_at: Date }>(
    pool,
    `SELECT u.full_name, u.role, s.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()
     LIMIT 1`,
    [tokenHash],
  );
  if (res.rows.length === 0) {
    store.auth.sessions.delete(token);
    return null;
  }
  const row = res.rows[0];
  const session = {
    user: row.full_name || 'مدير العمليات',
    role: (row.role === 'operator' ? 'operator' : 'admin') as 'admin' | 'operator',
    createdAt: safeTs(row.created_at),
  };
  store.auth.sessions.set(token, session);
  return session;
}

export async function deletePersistentSession(rawToken: string | null): Promise<void> {
  const token = rawToken?.trim() ?? '';
  if (!token) return;
  store.auth.sessions.delete(token);

  const pool = getPool();
  if (!pool) return;
  try {
    await ensureSchemaInitialized();
    await trackedQuery(pool, `DELETE FROM sessions WHERE token_hash = $1`, [hashSessionToken(token)]);
  } catch (err) {
    logger.error('session_delete_failed', { error: err });
  }
}
