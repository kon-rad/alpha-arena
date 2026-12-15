import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { latLngToCell } from 'h3-js';
import {
  DEFAULT_STREAMS_SCHEMA,
  migrateStreams,
  quoteIdent,
  validateStreamsSchema,
} from '../migration/streamMigrations.js';
import {
  STREAM_REGISTRY_BY_ID,
  STREAM_REGISTRY_SEED,
} from './registrySeed.js';

const PARTITION_LOCK_ID = 1907761458;
const CHUNK_SIZE = 500;

function sha256(value) {
  return createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest();
}

function validCoord(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function computeH3Res5(lat, lon) {
  if (!validCoord(lat, lon)) return null;
  try {
    return latLngToCell(lat, lon, 5);
  } catch {
    return null;
  }
}

export function monthPartitionBounds(date) {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0-based
  const start = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
  const suffix = `${year}_${String(month + 1).padStart(2, '0')}`;
  return { suffix, start: start.toISOString(), end: end.toISOString() };
}

function normalizeIsoTimestamp(value, fallbackMs = Date.now()) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

/**
 * Permanent PostgreSQL 17 archive store for all eligible AlphaArena data streams.
 *
 * Uses a dedicated schema (default `arena_streams`) with monthly declarative
 * range partitions on `stream_observations` and `stream_change_outbox`.
 * Refuses writes to any stream marked `ephemeral_blocked` in `stream_registry`.
 */
export function createStreamStore({
  url = process.env.DATABASE_URL,
  schema = process.env.ARENA_STREAMS_SCHEMA || DEFAULT_STREAMS_SCHEMA,
  sql: externalSql = null,
  maxConnections = 6,
} = {}) {
  validateStreamsSchema(schema);
  if (!externalSql && !url) throw new Error('DATABASE_URL is required');

  const ownsClient = !externalSql;
  const sql =
    externalSql ||
    postgres(url, {
      max: maxConnections,
      connect_timeout: 5,
      onnotice() {},
      connection: { search_path: `${schema},public` },
    });

  const qSchema = quoteIdent(schema);
  const createdMonths = new Set();
  const registryCache = new Map();
  let preparedPromise = null;

  async function ensureMonthPartitionsTx(tx, dateValues) {
    const months = new Map();
    for (const raw of dateValues) {
      const bounds = monthPartitionBounds(raw);
      if (!createdMonths.has(bounds.suffix)) {
        months.set(bounds.suffix, bounds);
      }
    }
    if (!months.size) return;

    await tx`SELECT pg_advisory_xact_lock(${PARTITION_LOCK_ID})`;
    for (const { suffix, start, end } of months.values()) {
      await tx.unsafe(
        `CREATE TABLE IF NOT EXISTS ${qSchema}.stream_observations_${suffix} ` +
          `PARTITION OF ${qSchema}.stream_observations ` +
          `FOR VALUES FROM ('${start}') TO ('${end}')`,
      );
      await tx.unsafe(
        `CREATE TABLE IF NOT EXISTS ${qSchema}.stream_change_outbox_${suffix} ` +
          `PARTITION OF ${qSchema}.stream_change_outbox ` +
          `FOR VALUES FROM ('${start}') TO ('${end}')`,
      );
      createdMonths.add(suffix);
    }
  }

  async function seedRegistryTx(tx) {
    await tx`SELECT set_config('search_path', ${schema}, true)`;
    for (const entry of STREAM_REGISTRY_SEED) {
      await tx`
        INSERT INTO stream_registry (
          stream_id, tier, provider, attribution, license_class,
          commercial_ok, ai_training_ok, persistence_mode,
          retention_days, poll_interval_sec, stale_after_sec, enabled
        ) VALUES (
          ${entry.stream_id},
          ${entry.tier},
          ${entry.provider},
          ${entry.attribution},
          ${entry.license_class},
          ${entry.commercial_ok},
          ${entry.ai_training_ok},
          ${entry.persistence_mode},
          ${entry.retention_days ?? 0},
          ${entry.poll_interval_sec ?? null},
          ${entry.stale_after_sec ?? 600},
          ${entry.enabled ?? true}
        )
        ON CONFLICT (stream_id) DO UPDATE SET
          tier = EXCLUDED.tier,
          provider = EXCLUDED.provider,
          attribution = EXCLUDED.attribution,
          license_class = EXCLUDED.license_class,
          commercial_ok = EXCLUDED.commercial_ok,
          ai_training_ok = EXCLUDED.ai_training_ok,
          persistence_mode = EXCLUDED.persistence_mode,
          stale_after_sec = EXCLUDED.stale_after_sec,
          updated_at = now()
      `;
    }
    const rows = await tx`SELECT * FROM stream_registry`;
    registryCache.clear();
    for (const row of rows) registryCache.set(row.stream_id, row);
  }

  async function doPrepare() {
    await migrateStreams(sql, { schema });
    const now = new Date();
    const initialMonths = [-1, 0, 1, 2].map(
      (offset) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)),
    );
    await sql.begin(async (tx) => {
      await seedRegistryTx(tx);
      await ensureMonthPartitionsTx(tx, initialMonths);
    });
  }

  function prepare() {
    preparedPromise ??= doPrepare().catch((err) => {
      preparedPromise = null;
      throw err;
    });
    return preparedPromise;
  }

  async function assertWritableStream(streamId) {
    await prepare();
    const reg = registryCache.get(streamId) || STREAM_REGISTRY_BY_ID.get(streamId);
    if (!reg) {
      throw Object.assign(new Error(`Unknown stream: ${streamId}`), {
        code: 'UNKNOWN_STREAM',
      });
    }
    if (reg.persistence_mode === 'ephemeral_blocked') {
      throw Object.assign(
        new Error(`Stream "${streamId}" is blocked from persistence by license/ToS policy`),
        { code: 'STREAM_PERSISTENCE_BLOCKED' },
      );
    }
    return reg;
  }

  function normalizeEntityRow(streamId, raw, fallbackIso) {
    const entityId = String(raw.entityId ?? raw.id ?? '').trim();
    if (!entityId) return null;
    const lat = Number.isFinite(raw.lat ?? raw.latitude) ? Number(raw.lat ?? raw.latitude) : null;
    const lon = Number.isFinite(raw.lon ?? raw.longitude) ? Number(raw.lon ?? raw.longitude) : null;
    const hasCoords = validCoord(lat, lon);
    const observedAt = normalizeIsoTimestamp(
      raw.observedAt ?? raw.observed_at ?? raw.date ?? raw.updatedAt ?? fallbackIso,
    );
    const attributes = raw.attributes ?? raw;
    return {
      stream_id: streamId,
      entity_id: entityId,
      observed_at: observedAt,
      lat: hasCoords ? lat : null,
      lon: hasCoords ? lon : null,
      h3_r5: hasCoords ? computeH3Res5(lat, lon) : null,
      altitude_m: Number.isFinite(raw.altitudeM ?? raw.altitude_m)
        ? Number(raw.altitudeM ?? raw.altitude_m)
        : null,
      title: raw.title != null ? String(raw.title).slice(0, 500) : raw.name != null ? String(raw.name).slice(0, 500) : null,
      category: raw.category != null ? String(raw.category).slice(0, 120) : raw.type != null ? String(raw.type).slice(0, 120) : null,
      severity: raw.severity != null ? String(raw.severity).slice(0, 64) : null,
      source_url: raw.sourceUrl ?? raw.source_url ?? raw.url ?? null,
      attributes: sql.json(attributes),
      content_hash: sha256(attributes),
    };
  }

  /**
   * Persist a full snapshot + normalized entities + changed observations in one transaction.
   * Used by scheduled collectors (Tier A & B) and projections.js bridge.
   */
  async function writeSnapshot(
    streamId,
    result,
    {
      snapshotKey = 'default',
      entities = null,
      recordObservations = true,
      expiresAt = null,
    } = {},
  ) {
    const reg = await assertWritableStream(streamId);
    const fetchedAt = normalizeIsoTimestamp(result?.fetchedAt);
    const serialized = JSON.stringify(result);
    const payloadBytes = Buffer.byteLength(serialized, 'utf8');
    const snapshotHash = sha256(serialized);

    const sourceEntities = Array.isArray(entities)
      ? entities
      : Array.isArray(result?.items)
        ? result.items
        : [];
    const normalizedEntities = [];
    const seenIds = new Set();
    for (const raw of sourceEntities) {
      const row = normalizeEntityRow(streamId, raw, fetchedAt);
      if (!row || seenIds.has(row.entity_id)) continue;
      seenIds.add(row.entity_id);
      normalizedEntities.push(row);
    }

    const partitionDates = [new Date(), fetchedAt];
    for (const e of normalizedEntities) partitionDates.push(e.observed_at);

    return sql.begin(async (tx) => {
      await tx`SELECT set_config('search_path', ${schema}, true)`;
      await tx`SELECT pg_advisory_xact_lock(hashtext(${streamId + ':' + snapshotKey}))`;
      await ensureMonthPartitionsTx(tx, partitionDates);

      const [previous] = await tx`
        SELECT fetched_at FROM stream_snapshots
        WHERE stream_id = ${streamId} AND snapshot_key = ${snapshotKey}
      `;
      if (previous?.fetched_at && previous.fetched_at >= new Date(fetchedAt)) {
        return { skipped: true, changedEntities: 0 };
      }

      let changedCount = 0;
      const shouldArchiveObs =
        recordObservations &&
        reg.persistence_mode !== 'latest_only' &&
        reg.persistence_mode !== 'metadata_only';

      for (let i = 0; i < normalizedEntities.length; i += CHUNK_SIZE) {
        const chunk = normalizedEntities.slice(i, i + CHUNK_SIZE);
        const changed = await tx`
          INSERT INTO stream_entities ${tx(
            chunk,
            'stream_id',
            'entity_id',
            'observed_at',
            'lat',
            'lon',
            'h3_r5',
            'altitude_m',
            'title',
            'category',
            'severity',
            'source_url',
            'attributes',
            'content_hash',
          )}
          ON CONFLICT (stream_id, entity_id) DO UPDATE SET
            observed_at = EXCLUDED.observed_at,
            updated_at = now(),
            lat = COALESCE(EXCLUDED.lat, stream_entities.lat),
            lon = COALESCE(EXCLUDED.lon, stream_entities.lon),
            h3_r5 = COALESCE(EXCLUDED.h3_r5, stream_entities.h3_r5),
            altitude_m = COALESCE(EXCLUDED.altitude_m, stream_entities.altitude_m),
            title = COALESCE(EXCLUDED.title, stream_entities.title),
            category = COALESCE(EXCLUDED.category, stream_entities.category),
            severity = COALESCE(EXCLUDED.severity, stream_entities.severity),
            source_url = COALESCE(EXCLUDED.source_url, stream_entities.source_url),
            attributes = EXCLUDED.attributes,
            content_hash = EXCLUDED.content_hash
          WHERE stream_entities.content_hash IS DISTINCT FROM EXCLUDED.content_hash
          RETURNING stream_id, entity_id, observed_at, lat, lon, h3_r5, altitude_m, attributes, (xmax = 0) AS is_insert
        `;
        changedCount += changed.length;

        if (changed.length) {
          const outboxRows = changed.map((c) => ({
            stream_id: c.stream_id,
            entity_id: c.entity_id,
            change_type: c.is_insert ? 'insert' : 'update',
            observed_at: c.observed_at,
          }));
          await tx`
            INSERT INTO stream_change_outbox ${tx(
              outboxRows,
              'stream_id',
              'entity_id',
              'change_type',
              'observed_at',
            )}
          `;

          if (shouldArchiveObs) {
            const obsRows = changed.map((c) => ({
              observed_at: c.observed_at,
              stream_id: c.stream_id,
              entity_id: c.entity_id,
              lat: c.lat,
              lon: c.lon,
              h3_r5: c.h3_r5,
              altitude_m: c.altitude_m,
              metrics: tx.json({}),
              payload: tx.json(c.attributes),
            }));
            await tx`
              INSERT INTO stream_observations ${tx(
                obsRows,
                'observed_at',
                'stream_id',
                'entity_id',
                'lat',
                'lon',
                'h3_r5',
                'altitude_m',
                'metrics',
                'payload',
              )}
            `;
          }
        }
      }

      await tx`
        INSERT INTO stream_snapshots (
          stream_id, snapshot_key, watermark, fetched_at, expires_at,
          payload, payload_bytes, content_hash
        ) VALUES (
          ${streamId},
          ${snapshotKey},
          ${result?.watermark ?? null},
          ${fetchedAt},
          ${expiresAt ? normalizeIsoTimestamp(expiresAt) : null},
          ${tx.json(result)},
          ${payloadBytes},
          ${snapshotHash}
        )
        ON CONFLICT (stream_id, snapshot_key) DO UPDATE SET
          watermark = EXCLUDED.watermark,
          fetched_at = EXCLUDED.fetched_at,
          expires_at = EXCLUDED.expires_at,
          payload = EXCLUDED.payload,
          payload_bytes = EXCLUDED.payload_bytes,
          content_hash = EXCLUDED.content_hash
      `;

      await tx`
        UPDATE stream_registry SET
          last_success_at = ${fetchedAt},
          last_attempt_at = now(),
          last_error = NULL,
          consecutive_failures = 0,
          entity_count = GREATEST(entity_count, ${normalizedEntities.length}),
          updated_at = now()
        WHERE stream_id = ${streamId}
      `;

      return { skipped: false, changedEntities: changedCount, totalEntities: normalizedEntities.length };
    });
  }

  /**
   * High-throughput batched write for telemetry streams (AIS vessels, OpenSky, GNSS, OpenAQ).
   */
  async function writeTelemetryBatch(streamId, { entities = [], observations = [] } = {}) {
    await assertWritableStream(streamId);
    if (!entities.length && !observations.length) {
      return { entities: 0, observations: 0 };
    }

    const nowIso = new Date().toISOString();
    const entityRows = [];
    const seen = new Set();
    for (const raw of entities) {
      const row = normalizeEntityRow(streamId, raw, nowIso);
      if (!row || seen.has(row.entity_id)) continue;
      seen.add(row.entity_id);
      entityRows.push(row);
    }

    const obsRows = observations.map((o) => {
      const hasCoords = validCoord(o.lat, o.lon);
      return {
        observed_at: normalizeIsoTimestamp(o.observedAt ?? nowIso),
        stream_id: streamId,
        entity_id: String(o.entityId),
        lat: hasCoords ? Number(o.lat) : null,
        lon: hasCoords ? Number(o.lon) : null,
        h3_r5: hasCoords ? computeH3Res5(Number(o.lat), Number(o.lon)) : null,
        altitude_m: Number.isFinite(o.altitudeM) ? Number(o.altitudeM) : null,
        metrics: sql.json(o.metrics || {}),
        payload: o.payload != null ? sql.json(o.payload) : null,
      };
    });

    const partitionDates = [nowIso, ...obsRows.map((o) => o.observed_at)];

    await sql.begin(async (tx) => {
      await tx`SELECT set_config('search_path', ${schema}, true)`;
      await ensureMonthPartitionsTx(tx, partitionDates);

      for (let i = 0; i < entityRows.length; i += CHUNK_SIZE) {
        const chunk = entityRows.slice(i, i + CHUNK_SIZE);
        await tx`
          INSERT INTO stream_entities ${tx(
            chunk,
            'stream_id',
            'entity_id',
            'observed_at',
            'lat',
            'lon',
            'h3_r5',
            'altitude_m',
            'title',
            'category',
            'severity',
            'source_url',
            'attributes',
            'content_hash',
          )}
          ON CONFLICT (stream_id, entity_id) DO UPDATE SET
            observed_at = GREATEST(stream_entities.observed_at, EXCLUDED.observed_at),
            updated_at = now(),
            lat = COALESCE(EXCLUDED.lat, stream_entities.lat),
            lon = COALESCE(EXCLUDED.lon, stream_entities.lon),
            h3_r5 = COALESCE(EXCLUDED.h3_r5, stream_entities.h3_r5),
            altitude_m = COALESCE(EXCLUDED.altitude_m, stream_entities.altitude_m),
            title = COALESCE(EXCLUDED.title, stream_entities.title),
            category = COALESCE(EXCLUDED.category, stream_entities.category),
            severity = COALESCE(EXCLUDED.severity, stream_entities.severity),
            source_url = COALESCE(EXCLUDED.source_url, stream_entities.source_url),
            attributes = EXCLUDED.attributes,
            content_hash = EXCLUDED.content_hash
        `;
      }

      for (let i = 0; i < obsRows.length; i += CHUNK_SIZE) {
        const chunk = obsRows.slice(i, i + CHUNK_SIZE);
        await tx`
          INSERT INTO stream_observations ${tx(
            chunk,
            'observed_at',
            'stream_id',
            'entity_id',
            'lat',
            'lon',
            'h3_r5',
            'altitude_m',
            'metrics',
            'payload',
          )}
        `;
      }

      await tx`
        UPDATE stream_registry SET
          last_success_at = now(),
          last_attempt_at = now(),
          last_error = NULL,
          consecutive_failures = 0,
          updated_at = now()
        WHERE stream_id = ${streamId}
      `;
    });

    return { entities: entityRows.length, observations: obsRows.length };
  }

  async function recordFailure(streamId, errorMessage = 'Feed unavailable') {
    await prepare();
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('search_path', ${schema}, true)`;
      await tx`
        UPDATE stream_registry SET
          last_attempt_at = now(),
          last_error = ${String(errorMessage).slice(0, 500)},
          consecutive_failures = consecutive_failures + 1,
          updated_at = now()
        WHERE stream_id = ${streamId}
      `;
    });
  }

  async function readSnapshot(streamId, snapshotKey = 'default') {
    await prepare();
    const [row] = await sql`
      SELECT s.payload, s.fetched_at, r.consecutive_failures, r.stale_after_sec
      FROM ${sql(schema)}.stream_snapshots s
      JOIN ${sql(schema)}.stream_registry r ON r.stream_id = s.stream_id
      WHERE s.stream_id = ${streamId} AND s.snapshot_key = ${snapshotKey}
    `;
    if (!row?.payload) return null;
    const ageMs = Date.now() - new Date(row.fetched_at).getTime();
    const stale =
      row.consecutive_failures > 0 || ageMs > (row.stale_after_sec || 600) * 1000;
    return {
      ...row.payload,
      fetchedAt: new Date(row.fetched_at).toISOString(),
      stale,
    };
  }

  async function readEntity(streamId, entityId) {
    await prepare();
    const [row] = await sql`
      SELECT attributes, observed_at, updated_at
      FROM ${sql(schema)}.stream_entities
      WHERE stream_id = ${streamId} AND entity_id = ${String(entityId)}
    `;
    if (!row) return null;
    return {
      item: row.attributes,
      observedAt: new Date(row.observed_at).toISOString(),
      fetchedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async function rehydrateRecentEntities(
    streamId,
    { maxAgeMs = 30 * 60_000, limit = 50_000 } = {},
  ) {
    await prepare();
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    const rows = await sql`
      SELECT entity_id, observed_at, lat, lon, altitude_m, title, category, attributes
      FROM ${sql(schema)}.stream_entities
      WHERE stream_id = ${streamId} AND observed_at >= ${cutoff}
      ORDER BY observed_at DESC
      LIMIT ${Math.max(1, Math.min(Number(limit) || 50_000, 100_000))}
    `;
    return rows.map((r) => ({
      entityId: r.entity_id,
      observedAt: new Date(r.observed_at).toISOString(),
      lat: r.lat,
      lon: r.lon,
      altitudeM: r.altitude_m,
      title: r.title,
      category: r.category,
      attributes: r.attributes,
    }));
  }

  async function queryEntities({
    streamId,
    bbox = null,
    h3 = null,
    since = null,
    limit = 100,
    aiTrainingOnly = false,
    commercialOnly = false,
  } = {}) {
    await prepare();
    const capped = Math.max(1, Math.min(Number(limit) || 100, 1000));
    const conditions = [sql`e.stream_id = ${streamId}`];
    if (aiTrainingOnly) conditions.push(sql`r.ai_training_ok = true`);
    if (commercialOnly) conditions.push(sql`r.commercial_ok = true`);
    if (since) conditions.push(sql`e.observed_at >= ${normalizeIsoTimestamp(since)}`);
    if (h3) conditions.push(sql`e.h3_r5 = ${String(h3)}`);
    if (Array.isArray(bbox) && bbox.length === 4) {
      const [west, south, east, north] = bbox.map(Number);
      conditions.push(sql`e.lat >= ${south} AND e.lat <= ${north}`);
      if (west <= east) {
        conditions.push(sql`e.lon >= ${west} AND e.lon <= ${east}`);
      } else {
        conditions.push(sql`(e.lon >= ${west} OR e.lon <= ${east})`);
      }
    }
    const whereClause = conditions.reduce(
      (acc, cond, idx) => (idx === 0 ? cond : sql`${acc} AND ${cond}`),
      sql`TRUE`,
    );
    const rows = await sql`
      SELECT e.entity_id, e.observed_at, e.first_seen_at, e.updated_at,
             e.lat, e.lon, e.h3_r5, e.altitude_m, e.title, e.category,
             e.severity, e.source_url, e.attributes
      FROM ${sql(schema)}.stream_entities e
      JOIN ${sql(schema)}.stream_registry r ON r.stream_id = e.stream_id
      WHERE ${whereClause}
      ORDER BY e.observed_at DESC
      LIMIT ${capped}
    `;
    return rows.map((r) => ({
      entityId: r.entity_id,
      observedAt: new Date(r.observed_at).toISOString(),
      firstSeenAt: new Date(r.first_seen_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      lat: r.lat,
      lon: r.lon,
      h3: r.h3_r5,
      altitudeM: r.altitude_m,
      title: r.title,
      category: r.category,
      severity: r.severity,
      sourceUrl: r.source_url,
      attributes: r.attributes,
    }));
  }

  async function queryHistory({
    streamId,
    entityId = null,
    since = null,
    until = null,
    limit = 200,
    aiTrainingOnly = false,
    commercialOnly = false,
  } = {}) {
    await prepare();
    const capped = Math.max(1, Math.min(Number(limit) || 200, 2000));
    const reg = registryCache.get(streamId);
    if (!reg) return [];
    if (aiTrainingOnly && !reg.ai_training_ok) return [];
    if (commercialOnly && !reg.commercial_ok) return [];

    const conditions = [sql`stream_id = ${streamId}`];
    if (entityId != null) conditions.push(sql`entity_id = ${String(entityId)}`);
    if (since) conditions.push(sql`observed_at >= ${normalizeIsoTimestamp(since)}`);
    if (until) conditions.push(sql`observed_at <= ${normalizeIsoTimestamp(until)}`);

    const whereClause = conditions.reduce(
      (acc, cond, idx) => (idx === 0 ? cond : sql`${acc} AND ${cond}`),
      sql`TRUE`,
    );
    const rows = await sql`
      SELECT observed_at, entity_id, lat, lon, h3_r5, altitude_m, metrics, payload
      FROM ${sql(schema)}.stream_observations
      WHERE ${whereClause}
      ORDER BY observed_at DESC
      LIMIT ${capped}
    `;
    return rows.map((r) => ({
      observedAt: new Date(r.observed_at).toISOString(),
      entityId: r.entity_id,
      lat: r.lat,
      lon: r.lon,
      h3: r.h3_r5,
      altitudeM: r.altitude_m,
      metrics: r.metrics,
      payload: r.payload,
    }));
  }

  async function health({ streamIds = null } = {}) {
    await prepare();
    const rows = await sql`
      SELECT stream_id, tier, provider, license_class, commercial_ok,
             ai_training_ok, persistence_mode, retention_days,
             poll_interval_sec, stale_after_sec, enabled,
             last_success_at, last_attempt_at, last_error,
             consecutive_failures, entity_count
      FROM ${sql(schema)}.stream_registry
      ORDER BY tier, stream_id
    `;
    const filtered = streamIds
      ? rows.filter((r) => streamIds.includes(r.stream_id))
      : rows;
    return filtered.map((row) => {
      const lastSuccess = row.last_success_at
        ? new Date(row.last_success_at)
        : null;
      const staleAfterMs = (row.stale_after_sec || 600) * 1000;
      const status =
        row.persistence_mode === 'ephemeral_blocked'
          ? 'blocked'
          : !lastSuccess
            ? 'unavailable'
            : row.consecutive_failures > 0 ||
                Date.now() - lastSuccess.getTime() > staleAfterMs
              ? 'stale'
              : 'healthy';
      return {
        source: row.stream_id,
        streamId: row.stream_id,
        tier: row.tier,
        provider: row.provider,
        licenseClass: row.license_class,
        commercialOk: row.commercial_ok,
        aiTrainingOk: row.ai_training_ok,
        persistenceMode: row.persistence_mode,
        retentionDays: row.retention_days,
        pollIntervalSec: row.poll_interval_sec,
        enabled: row.enabled,
        lastSuccess: lastSuccess ? lastSuccess.toISOString() : null,
        lastAttempt: row.last_attempt_at
          ? new Date(row.last_attempt_at).toISOString()
          : null,
        lastError: row.last_error,
        consecutiveFailures: row.consecutive_failures,
        entityCount: row.entity_count,
        status,
      };
    });
  }

  async function storageStats() {
    await prepare();
    const partitions = await sql`
      SELECT c.relname AS table_name,
             pg_total_relation_size(c.oid)::bigint AS total_bytes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schema}
        AND c.relkind IN ('r', 'p')
      ORDER BY c.relname
    `;
    let totalBytes = 0;
    let observationPartitions = 0;
    for (const p of partitions) {
      totalBytes += Number(p.total_bytes || 0);
      if (p.table_name.startsWith('stream_observations_')) {
        observationPartitions++;
      }
    }
    return {
      schema,
      totalBytes,
      observationPartitions,
      tables: partitions.map((p) => ({
        name: p.table_name,
        bytes: Number(p.total_bytes || 0),
      })),
    };
  }

  async function ensureUpcomingPartitions(monthsAhead = 2) {
    await prepare();
    const now = new Date();
    const dates = [];
    for (let offset = 0; offset <= monthsAhead; offset++) {
      dates.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)));
    }
    await sql.begin((tx) => ensureMonthPartitionsTx(tx, dates));
  }

  return {
    schema,
    sql,
    prepare,
    ensureUpcomingPartitions,
    writeSnapshot,
    writeTelemetryBatch,
    recordFailure,
    readSnapshot,
    readEntity,
    rehydrateRecentEntities,
    queryEntities,
    queryHistory,
    health,
    storageStats,
    ready: async () => {
      await prepare();
      await sql`SELECT stream_id FROM ${sql(schema)}.stream_registry LIMIT 1`;
    },
    close: () => (ownsClient ? sql.end() : Promise.resolve()),
  };
}
