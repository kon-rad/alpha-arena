import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { postgresCallBilling } from './postgresCallBilling.js';

const url = process.env.ARENA_TEST_POSTGRES_URL;
test('PostgreSQL call billing serializes claims and grants settled time once', { skip: !url && 'set ARENA_TEST_POSTGRES_URL to an isolated test database' }, async () => {
  const schema = 'arena_billing_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const admin = postgres(url, { max: 1 });
  let sql;
  try {
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    sql = postgres(url, { max: 5, connection: { search_path: schema } });
    await sql`CREATE TABLE analyst_calls (id text PRIMARY KEY, status text NOT NULL)`;
    await sql`CREATE TABLE analyst_call_access (call_id text PRIMARY KEY, mode text NOT NULL, network text, paid_until bigint NOT NULL DEFAULT 0)`;
    await sql`CREATE TABLE analyst_call_payments (id text PRIMARY KEY, call_id text NOT NULL, request_id text NOT NULL, amount bigint NOT NULL, seconds bigint NOT NULL, network text NOT NULL, buyer text NOT NULL, resource text NOT NULL, requirements text NOT NULL, node text NOT NULL, state text NOT NULL, tx text, proof_digest text, valid_until bigint, retry_after bigint, created bigint NOT NULL, settled bigint, UNIQUE(call_id, request_id), UNIQUE(network,tx))`;
    await sql`INSERT INTO analyst_calls VALUES('call','active')`;
    const store = postgresCallBilling(sql, { schema });
    await store.initialize('call', 'x402', 'hedera:testnet');
    for (const id of ['a', 'b']) await store.offer({ id, callId: 'call', requestId: id, amount: 100, seconds: 30, network: 'hedera:testnet', buyer: 'buyer', resource: '{}', requirements: '{}', node: 'node', created: 1 });
    const claim = (id) => store.claim({ callId:'call', id, transaction:`tx-${id}`, proofDigest:'digest', validUntil:5000, retryAfter:2000 });
    const outcome = await Promise.all([claim('a'), claim('b')]);
    assert.deepEqual([...outcome].sort(), [false,true]);
    const id = outcome[0] ? 'a' : 'b';
    assert.deepEqual((await Promise.all([store.settle({ callId:'call', id, seconds:30, now:1000 }),store.settle({ callId:'call', id, seconds:30, now:1000 })])).sort(), [false,true]);
    assert.equal((await store.access('call')).paid_until,31000);
    assert.equal((await store.view('call')).total,100);
    assert.equal(await store.claim({ callId:'call', id: id === 'a' ? 'b' : 'a', transaction:`tx-${id}`, proofDigest:'digest', validUntil:5000, retryAfter:2000 }),false);
  } finally {
    if (sql) await sql.end();
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

test('rejects invalid database clients and schema names', () => {
  assert.throws(() => postgresCallBilling(null), /PostgreSQL client/);
  const sql = () => {}; sql.begin = () => {}; sql.unsafe = () => {};
  assert.throws(() => postgresCallBilling(sql, { schema: 'pg_catalog' }), /schema/);
});
