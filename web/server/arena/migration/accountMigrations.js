import { EVENT_STORIES_SCHEMA_SQL } from './eventStoriesSchema.js';
import { createHash } from 'node:crypto';
import { ACCOUNT_SCHEMA_SQL } from './accountSchema.js';
import { MARKETPLACE_CREDITS_SCHEMA_SQL } from './marketplaceCreditsSchema.js';

// Separate advisory lock from feed projections and authentication transactions.
const LOCK_ID = 1907761453;
export const migrations = Object.freeze([
  Object.freeze({ version: 1, name: 'account', sql: ACCOUNT_SCHEMA_SQL }),
  Object.freeze({
    version: 2,
    name: 'marketplace_credits',
    sql: MARKETPLACE_CREDITS_SCHEMA_SQL,
  }),
  Object.freeze({
    version: 3,
    name: 'event_stories',
    sql: EVENT_STORIES_SCHEMA_SQL,
  }),
]);
const checksum = (sql) => createHash('sha256').update(sql).digest('hex');
const quote = (value) => '"' + value.replaceAll('"', '""') + '"';

/** Apply immutable, versioned account migrations in the selected schema.
 * The caller owns the client and lifecycle. No account or provider data is
 * touched outside this schema; failures roll back both DDL and ledger writes.
 */
function validateSchema(schema) {
  if (
    typeof schema !== 'string' ||
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw new TypeError('Invalid account schema');
}

/** Apply within an existing transaction, including an offline import. */
export async function applyAccountMigrations(tx, { schema = 'public' } = {}) {
  validateSchema(schema);
  if (typeof tx !== 'function' || typeof tx.unsafe !== 'function')
    throw new TypeError('PostgreSQL transaction required');
  await tx`SELECT pg_advisory_xact_lock(${LOCK_ID})`;
  const exists = await tx`SELECT 1 FROM pg_namespace WHERE nspname = ${schema}`;
  if (!exists.length) throw Error('Account schema does not exist');
  // Local search_path applies only to this transaction; it cannot leak to
  // another caller of the pool and cannot be influenced by the schema name.
  await tx`SELECT set_config('search_path', ${schema}, true)`;
  await tx.unsafe(`CREATE TABLE IF NOT EXISTS ${quote(schema)}.arena_schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const applied = await tx.unsafe(
    `SELECT version, name, checksum FROM ${quote(schema)}.arena_schema_migrations ORDER BY version`,
  );
  for (const row of applied) {
    const match = migrations.find(
      (migration) => migration.version === row.version,
    );
    if (
      !match ||
      row.name !== match.name ||
      row.checksum !== checksum(match.sql)
    )
      throw Error('Account migration ledger is incompatible');
  }
  // Missing earlier versions imply a corrupted or manually modified ledger.
  for (let i = 0; i < applied.length; i++)
    if (applied[i].version !== migrations[i].version)
      throw Error('Account migration ledger is incomplete');
  const installed = new Set(applied.map((row) => row.version));
  const added = [];
  for (const migration of migrations) {
    if (installed.has(migration.version)) continue;
    await tx.unsafe(migration.sql);
    await tx`INSERT INTO arena_schema_migrations (version, name, checksum)
      VALUES (${migration.version}, ${migration.name}, ${checksum(migration.sql)})`;
    added.push(migration.version);
  }
  return added;
}

/** Apply immutable migrations and commit the ledger atomically. */
export async function migrateAccounts(sql, { schema = 'public' } = {}) {
  if (!sql || typeof sql.begin !== 'function')
    throw new TypeError('PostgreSQL client required');
  validateSchema(schema);
  return sql.begin((tx) => applyAccountMigrations(tx, { schema }));
}
