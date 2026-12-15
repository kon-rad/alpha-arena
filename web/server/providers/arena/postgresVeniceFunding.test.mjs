import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { postgresVeniceFunding } from './postgresVeniceFunding.js';

test('Venice funding validates PostgreSQL configuration', () => {
  assert.throws(() => postgresVeniceFunding(null), /PostgreSQL/);
  const sql = () => {}; sql.begin = () => {}; sql.unsafe = () => {};
  assert.throws(() => postgresVeniceFunding(sql, { schema: 'pg_catalog' }), /schema/);
});

test('Venice funding serializes open intents, budget and idempotency', { skip: !process.env.ARENA_TEST_POSTGRES_URL && 'set ARENA_TEST_POSTGRES_URL to an isolated test database' }, async () => {
  const schema = 'arena_venice_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const admin = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max:1 });
  let sql;
  try {
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max:4 });
    await sql.unsafe(`CREATE TABLE "${schema}".compute_funding(id text PRIMARY KEY,wallet text NOT NULL,persona text,amount bigint NOT NULL,header text NOT NULL,created text NOT NULL,receipt text,tx text UNIQUE)`);
    await sql.unsafe(`CREATE UNIQUE INDEX compute_funding_open ON "${schema}".compute_funding(wallet) WHERE receipt IS NULL`);
    const store = postgresVeniceFunding(sql, { schema });
    const claim = (id) => store.claim({ id, wallet: { address:'wallet', payment:()=>'signed' }, persona:null, amount:60, daily:100, rail:{}, now:'2026-01-01T00:00:00.000Z' });
    const results = await Promise.allSettled([claim('a'), claim('b')]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter((r) => r.status === 'rejected')[0].reason.status, 409);
    const id = results[0].status === 'fulfilled' ? 'a' : 'b';
    assert.equal((await claim(id)).header, 'signed');
    await store.finish({ id, receipt:'receipt', transaction:'tx' });
    await store.finish({ id, receipt:'receipt', transaction:'tx' });
    await assert.rejects(claim(id === 'a' ? 'b' : 'a'), /daily limit/);
  } finally {
    if (sql) await sql.end();
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
