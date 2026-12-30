import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCOUNT_SCHEMA_SQL } from './accountSchema.js';
import { MARKETPLACE_CREDITS_SCHEMA_SQL } from './marketplaceCreditsSchema.js';
import { migrateAccounts, migrations } from './accountMigrations.js';

test('release-bundled account schema matches the reviewed SQL migration', () => {
  assert.equal(
    migrations[2].sql,
    readFileSync(new URL('./003_event_stories.sql', import.meta.url), 'utf8'),
  );
  assert.equal(
    ACCOUNT_SCHEMA_SQL,
    readFileSync(new URL('./001_account.sql', import.meta.url), 'utf8'),
  );
  assert.equal(
    MARKETPLACE_CREDITS_SCHEMA_SQL,
    readFileSync(
      new URL('./002_marketplace_credits.sql', import.meta.url),
      'utf8',
    ),
  );
});

test('account migration validates client and schema before starting', async () => {
  await assert.rejects(migrateAccounts(null), /client required/);
  let called = false;
  const db = {
    begin() {
      called = true;
    },
  };
  for (const schema of [
    'pg_catalog',
    'information_schema',
    'public;DROP TABLE users',
    '',
    'Mixed',
  ])
    await assert.rejects(
      migrateAccounts(db, { schema }),
      /Invalid account schema/,
    );
  assert.equal(called, false);
});

test('a missing destination schema fails before any schema modification', async () => {
  const executed = [];
  const tx = async (strings) => {
    const query = strings.join('?');
    executed.push(query);
    return [];
  };
  tx.unsafe = async (query) => {
    executed.push(query);
    return [];
  };
  const db = { begin: (fn) => fn(tx) };
  await assert.rejects(
    migrateAccounts(db, { schema: 'absent' }),
    /does not exist/,
  );
  assert.equal(executed.length, 2);
  assert.ok(executed[0].includes('pg_advisory_xact_lock'));
});

test('migration ledger rejects unknown and changed migrations before DDL', async () => {
  for (const bad of [
    { version: 1, name: 'account', checksum: 'incorrect' },
    { version: 3, name: 'future', checksum: 'unknown' },
  ]) {
    const statements = [];
    const tx = async (strings) =>
      strings.join('?').includes('pg_namespace') ? [1] : [];
    tx.unsafe = async (query) => {
      statements.push(query);
      return query.startsWith('SELECT version') ? [bad] : [];
    };
    await assert.rejects(
      migrateAccounts({ begin: (fn) => fn(tx) }),
      /incompatible/,
    );
    assert.equal(statements.length, 2);
  }
});

test('a recorded matching migration is not applied twice', async () => {
  const ledger = [];
  let schemaCalls = 0;
  const tx = async (strings, ...params) => {
    const query = strings.join('?');
    if (query.includes('pg_namespace')) return [{}];
    if (query.includes('INSERT INTO arena_schema_migrations')) {
      ledger.push({ version: params[0], name: params[1], checksum: params[2] });
    }
    return [];
  };
  tx.unsafe = async (query) => {
    if (query.startsWith('SELECT version')) return [...ledger];
    if (query === ACCOUNT_SCHEMA_SQL) schemaCalls++;
    return [];
  };
  const sql = { begin: (fn) => fn(tx) };
  assert.deepEqual(await migrateAccounts(sql), [1, 2, 3]);
  assert.deepEqual(await migrateAccounts(sql), []);
  assert.equal(schemaCalls, 1);
});

test(
  'real PostgreSQL runs migrations once under concurrent callers',
  { skip: !process.env.ARENA_TEST_POSTGRES_URL },
  async () => {
    const { randomBytes } = await import('node:crypto');
    const { default: postgres } = await import('postgres');
    const schema = `arena_migration_${randomBytes(8).toString('hex')}`;
    const sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, {
      max: 3,
      onnotice() {},
    });
    let created = false;
    try {
      await sql.unsafe(`CREATE SCHEMA "${schema}"`);
      created = true;
      const results = await Promise.all([
        migrateAccounts(sql, { schema }),
        migrateAccounts(sql, { schema }),
      ]);
      assert.deepEqual(results.map((x) => x.length).sort(), [
        0,
        migrations.length,
      ]);
      const rows = await sql.unsafe(
        `SELECT count(*)::integer AS count FROM "${schema}".arena_schema_migrations`,
      );
      assert.equal(rows[0].count, migrations.length);
      assert.deepEqual(await migrateAccounts(sql, { schema }), []);
    } finally {
      if (created) await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await sql.end();
    }
  },
);
