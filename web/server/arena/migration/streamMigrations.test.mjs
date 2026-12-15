import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STREAMS_SCHEMA_SQL } from './streamSchema.js';
import {
  migrateStreams,
  validateStreamsSchema,
} from './streamMigrations.js';

test('release-bundled streams schema matches 001_streams.sql', () => {
  assert.equal(
    STREAMS_SCHEMA_SQL,
    readFileSync(new URL('./001_streams.sql', import.meta.url), 'utf8'),
  );
});

test('validateStreamsSchema rejects unsafe or reserved schema names', () => {
  for (const bad of [
    'pg_catalog',
    'information_schema',
    'arena;DROP TABLE users',
    '',
    'UpperCase',
    '123numeric',
  ]) {
    assert.throws(() => validateStreamsSchema(bad), /Invalid streams schema/);
  }
  assert.equal(validateStreamsSchema('arena_streams'), 'arena_streams');
});

test('migrateStreams validates client and schema before touching DB', async () => {
  await assert.rejects(migrateStreams(null), /client required/);
  let called = false;
  await assert.rejects(
    migrateStreams({ begin: () => { called = true; } }, { schema: 'pg_temp' }),
    /Invalid streams schema/,
  );
  assert.equal(called, false);
});

test('migrateStreams is idempotent and detects ledger tampering', async () => {
  const ledger = [];
  let ddlCalls = 0;
  const tx = async (strings, ...params) => {
    const query = strings.join('?');
    if (query.includes('INSERT INTO arena_streams_schema_migrations')) {
      ledger.push({ version: params[0], name: params[1], checksum: params[2] });
    }
    return [];
  };
  tx.unsafe = async (query) => {
    if (query.startsWith('SELECT version')) return [...ledger];
    if (query === STREAMS_SCHEMA_SQL) ddlCalls++;
    return [];
  };
  const db = { begin: (fn) => fn(tx) };

  const first = await migrateStreams(db, { schema: 'arena_streams' });
  const second = await migrateStreams(db, { schema: 'arena_streams' });
  assert.deepEqual(first, [1]);
  assert.deepEqual(second, []);
  assert.equal(ddlCalls, 1);

  ledger[0].checksum = 'tampered';
  await assert.rejects(
    migrateStreams(db, { schema: 'arena_streams' }),
    /incompatible/,
  );
});
