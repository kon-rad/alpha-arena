import test from 'node:test';
import assert from 'node:assert/strict';
import { postgresNewsEntitlements } from './postgresNewsEntitlements.js';

test('rejects invalid time and duration before any query', async () => {
  const sql = () => { throw Error('unexpected SQL'); };
  sql.begin = () => { throw Error('unexpected transaction'); };
  const store = postgresNewsEntitlements(sql);
  for (const value of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, '']) {
    await assert.rejects(store.settle('payment', value, 100));
  }
  await assert.rejects(store.settle('payment', 1, 0));
});

test('settlement serializes payment and entitlement updates and is idempotent', async () => {
  const queries = [];
  let state = 'pending';
  let expires = null;
  const tx = async (parts, ...args) => {
    const query = parts.join('?').replace(/\s+/g, ' ').trim();
    queries.push(query);
    if (query.includes('FROM news_demo_payments')) return [{ owner: 'alice', source: 'news', network: 'hedera:testnet', state, transaction_id: 'tx' }];
    if (query.includes('FROM news_demo_entitlements')) return expires === null ? [] : [{ expires_at: String(expires) }];
    if (query.startsWith('UPDATE news_demo_payments')) { state = 'settled'; return []; }
    if (query.startsWith('INSERT INTO news_demo_entitlements')) { expires = args[2]; return []; }
    return [];
  };
  tx.begin = async (fn) => fn(tx);
  const store = postgresNewsEntitlements(tx);
  assert.equal(await store.settle('p', 1000, 5000), true);
  assert.equal(expires, 6000);
  assert.equal(await store.settle('p', 2000, 5000), false);
  assert.ok(queries[0].includes('pg_advisory_xact_lock'));
  assert.ok(queries.some((q) => q.includes('FOR UPDATE')));
});

test('PostgreSQL settlement persists only once and rolls back invalid payments', { skip: !process.env.ARENA_TEST_POSTGRES_URL && 'set ARENA_TEST_POSTGRES_URL to an isolated test database' }, async () => {
  const { default: postgres } = await import('postgres');
  const { randomUUID } = await import('node:crypto');
  const schema = 'arena_news_' + randomUUID().replaceAll('-', '');
  const admin = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max: 1 });
  let sql;
  try {
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max: 4, connection: { search_path: schema } });
    await sql`CREATE TABLE news_demo_payments (id text PRIMARY KEY, owner text NOT NULL, source text NOT NULL, network text NOT NULL, state text NOT NULL, transaction_id text, settled_at bigint)`;
    await sql`CREATE TABLE news_demo_entitlements (owner text NOT NULL, source text NOT NULL, expires_at bigint NOT NULL, payment_id text NOT NULL, updated_at bigint NOT NULL, PRIMARY KEY(owner,source))`;
    await sql`INSERT INTO news_demo_payments VALUES ('p','alice','news','hedera:testnet','pending','tx',NULL)`;
    const store = postgresNewsEntitlements(sql);
    const now = 1800000000000;
    assert.deepEqual((await Promise.all([store.settle('p', now, 5000), store.settle('p', now, 5000)])).sort(), [false, true]);
    assert.deepEqual(await store.entitlement('alice', 'news', now), { active: true, expiresAt: now + 5000, paymentId: 'p' });
    assert.equal((await store.entitlement('bob', 'news', now)).active, false);
    await assert.rejects(store.settle('missing', now, 5000), /Invalid payment/);
  } finally {
    if (sql) await sql.end();
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
