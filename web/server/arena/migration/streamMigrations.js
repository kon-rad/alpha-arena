import { createHash } from 'node:crypto';
import { STREAMS_SCHEMA_SQL } from './streamSchema.js';

// Distinct advisory lock from account migrations (1907761453) and legacy projections (1907761451).
const LOCK_ID = 1907761457;
export const DEFAULT_STREAMS_SCHEMA = 'arena_streams';

const migrations = Object.freeze([
  Object.freeze({ version: 1, name: 'streams', sql: STREAMS_SCHEMA_SQL }),
]);

const checksum = (sql) => createHash('sha256').update(sql).digest('hex');
export const quoteIdent = (value) => '"' + value.replaceAll('"', '""') + '"';

export function validateStreamsSchema(schema) {
  if (
    typeof schema !== 'string' ||
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  ) {
    throw new TypeError('Invalid streams schema');
  }
  return schema;
}

/**
 * Apply immutable, versioned stream-archive migrations in the selected schema.
 * Creates the schema if it does not already exist.
 */
export async function applyStreamMigrations(
  tx,
  { schema = DEFAULT_STREAMS_SCHEMA } = {},
) {
  validateStreamsSchema(schema);
  if (typeof tx !== 'function' || typeof tx.unsafe !== 'function') {
    throw new TypeError('PostgreSQL transaction required');
  }
  await tx`SELECT pg_advisory_xact_lock(${LOCK_ID})`;
  await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`);
  await tx`SELECT set_config('search_path', ${schema}, true)`;
  await tx.unsafe(`CREATE TABLE IF NOT EXISTS ${quoteIdent(schema)}.arena_streams_schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const applied = await tx.unsafe(
    `SELECT version, name, checksum FROM ${quoteIdent(schema)}.arena_streams_schema_migrations ORDER BY version`,
  );
  for (const row of applied) {
    const match = migrations.find((m) => m.version === row.version);
    if (
      !match ||
      row.name !== match.name ||
      row.checksum !== checksum(match.sql)
    ) {
      throw Error('Streams migration ledger is incompatible');
    }
  }
  for (let i = 0; i < applied.length; i++) {
    if (applied[i].version !== migrations[i].version) {
      throw Error('Streams migration ledger is incomplete');
    }
  }
  const installed = new Set(applied.map((row) => row.version));
  const added = [];
  for (const migration of migrations) {
    if (installed.has(migration.version)) continue;
    await tx.unsafe(migration.sql);
    await tx`INSERT INTO arena_streams_schema_migrations (version, name, checksum)
      VALUES (${migration.version}, ${migration.name}, ${checksum(migration.sql)})`;
    added.push(migration.version);
  }
  return added;
}

/** Apply immutable stream migrations and commit atomically. */
export async function migrateStreams(
  sql,
  { schema = DEFAULT_STREAMS_SCHEMA } = {},
) {
  if (!sql || typeof sql.begin !== 'function') {
    throw new TypeError('PostgreSQL client required');
  }
  validateStreamsSchema(schema);
  return sql.begin((tx) => applyStreamMigrations(tx, { schema }));
}
