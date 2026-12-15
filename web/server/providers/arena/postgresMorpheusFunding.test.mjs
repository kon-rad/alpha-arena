import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { postgresMorpheusFunding } from './postgresMorpheusFunding.js';

test('Morpheus funding validates its PostgreSQL store configuration', () => {
  assert.throws(() => postgresMorpheusFunding(null), /PostgreSQL/);
  const sql = () => {}; sql.begin = () => {}; sql.unsafe = () => {};
  assert.throws(() => postgresMorpheusFunding(sql, { schema: 'bad-name' }), /schema/);
});

test('Morpheus funding serializes daily budget and preserves recovery state', { skip: !process.env.ARENA_TEST_POSTGRES_URL && 'set ARENA_TEST_POSTGRES_URL to an isolated test database' }, async () => {
  const schema = 'arena_funding_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const admin = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max: 1 });
  let sql;
  try {
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max: 4 });
    await sql.unsafe(`CREATE TABLE "${schema}".morpheus_funding(id text PRIMARY KEY,amount bigint NOT NULL,link_id text UNIQUE,status text NOT NULL,checkout text,created text NOT NULL)`);
    const store = postgresMorpheusFunding(sql, { schema });
    const make = (id) => store.begin({ id, amount: 60, cap: 100, dailyCap: 100, now: '2026-01-01T00:00:00.000Z' });
    const results = await Promise.allSettled([make('a'), make('b')]);
    assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(results.filter((x) => x.status === 'rejected')[0].reason.status, 402);
    const id = results[0].status === 'fulfilled' ? 'a' : 'b';
    await store.finish({ id, linkId:'link', status:'ACTIVE', checkout:'https://coinbase.com/' });
    assert.equal((await make(id)).link_id, 'link');
  } finally {
    if (sql) await sql.end();
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
