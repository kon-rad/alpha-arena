// Keep in sync with 001_streams.sql; the release bundles this SQL.
export const STREAMS_SCHEMA_SQL = `-- Permanent data stream archive schema (\`arena_streams\`).
-- Run in an explicitly selected PostgreSQL schema via streamMigrations.js.
-- retention_days = 0 means permanent archiving (no automatic partition drops).

CREATE TABLE IF NOT EXISTS stream_registry (
  stream_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('arena_feed', 'ticker', 'spatial_catalog', 'telemetry', 'metadata')),
  provider TEXT NOT NULL,
  attribution TEXT NOT NULL DEFAULT '',
  license_class TEXT NOT NULL DEFAULT 'unknown',
  commercial_ok BOOLEAN NOT NULL DEFAULT false,
  ai_training_ok BOOLEAN NOT NULL DEFAULT false,
  persistence_mode TEXT NOT NULL CHECK (persistence_mode IN ('archive', 'latest_only', 'telemetry', 'metadata_only', 'ephemeral_blocked')),
  retention_days INTEGER NOT NULL DEFAULT 0 CHECK (retention_days >= 0),
  poll_interval_sec INTEGER CHECK (poll_interval_sec IS NULL OR poll_interval_sec > 0),
  stale_after_sec INTEGER NOT NULL DEFAULT 600 CHECK (stale_after_sec > 0),
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_success_at TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  entity_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stream_snapshots (
  stream_id TEXT NOT NULL REFERENCES stream_registry(stream_id) ON DELETE RESTRICT,
  snapshot_key TEXT NOT NULL DEFAULT 'default',
  watermark TEXT,
  fetched_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  payload JSONB NOT NULL,
  payload_bytes INTEGER NOT NULL DEFAULT 0,
  content_hash BYTEA NOT NULL,
  PRIMARY KEY (stream_id, snapshot_key)
);

CREATE INDEX IF NOT EXISTS stream_snapshots_fetched_idx
  ON stream_snapshots (stream_id, fetched_at DESC);

CREATE TABLE IF NOT EXISTS stream_entities (
  stream_id TEXT NOT NULL REFERENCES stream_registry(stream_id) ON DELETE RESTRICT,
  entity_id TEXT NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lat DOUBLE PRECISION,
  lon DOUBLE PRECISION,
  h3_r5 TEXT,
  altitude_m DOUBLE PRECISION,
  title TEXT,
  category TEXT,
  severity TEXT,
  source_url TEXT,
  attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
  content_hash BYTEA NOT NULL,
  PRIMARY KEY (stream_id, entity_id)
);

CREATE INDEX IF NOT EXISTS stream_entities_observed_idx
  ON stream_entities (stream_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS stream_entities_h3_idx
  ON stream_entities (stream_id, h3_r5)
  WHERE h3_r5 IS NOT NULL;

CREATE INDEX IF NOT EXISTS stream_entities_lat_lon_idx
  ON stream_entities (stream_id, lat, lon)
  WHERE lat IS NOT NULL AND lon IS NOT NULL;

CREATE TABLE IF NOT EXISTS stream_observations (
  observed_at TIMESTAMPTZ NOT NULL,
  stream_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  lat DOUBLE PRECISION,
  lon DOUBLE PRECISION,
  h3_r5 TEXT,
  altitude_m DOUBLE PRECISION,
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload JSONB
) PARTITION BY RANGE (observed_at);

CREATE INDEX IF NOT EXISTS stream_observations_observed_brin_idx
  ON stream_observations USING BRIN (observed_at);

CREATE INDEX IF NOT EXISTS stream_observations_entity_idx
  ON stream_observations (stream_id, entity_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS stream_observations_h3_idx
  ON stream_observations (stream_id, h3_r5, observed_at DESC)
  WHERE h3_r5 IS NOT NULL;

CREATE TABLE IF NOT EXISTS stream_change_outbox (
  sequence BIGINT GENERATED ALWAYS AS IDENTITY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stream_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('insert', 'update', 'snapshot')),
  observed_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (created_at, sequence)
) PARTITION BY RANGE (created_at);

CREATE INDEX IF NOT EXISTS stream_change_outbox_stream_idx
  ON stream_change_outbox (stream_id, created_at DESC);
`;
