import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { postgresAuth } from './postgresAuth.js';

const url = process.env.ARENA_TEST_POSTGRES_URL;

test('PostgreSQL authentication: single-use claims, rollback and independent sessions', { skip: !url && 'set ARENA_TEST_POSTGRES_URL to an isolated test database' }, async () => {
  // A unique schema keeps this test isolated from application tables.
  const schema = 'arena_auth_test_' + randomUUID().replaceAll('-', '');
  const admin = postgres(url, { max: 1 });
  let sql;
  try {
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    sql = postgres(url, { max: 5, connection: { search_path: schema } });
    await sql`CREATE TABLE challenges (id text PRIMARY KEY, address text, origin text, message text, expiry bigint)`;
    await sql`CREATE TABLE users (id text PRIMARY KEY, address text UNIQUE, name text DEFAULT '', bio text DEFAULT '', public integer DEFAULT 0, revision integer DEFAULT 1)`;
    await sql`CREATE TABLE sessions (token text PRIMARY KEY, owner text, origin text, expiry bigint, chain_id text NOT NULL)`;
    const auth = postgresAuth(sql);
    const now = 1_800_000_000_000;
    const challenge = { id: 'challenge', address: '0xabc', origin: 'https://arena.test', message: 'signed message', expiry: now + 1000, now };
    assert.equal(await auth.createChallenge(challenge), true);
    assert.equal((await auth.findChallenge(challenge.id, challenge.origin, now)).expiry, now + 1000);
    const claim = { challenge, now, userId: 'user', previousToken: '', sessionExpiry: now + 5000, chainId: '0x89' };
    const results = await Promise.all([
      auth.consumeChallenge({ ...claim, sessionToken: 'first' }),
      auth.consumeChallenge({ ...claim, sessionToken: 'second' }),
    ]);
    assert.deepEqual(results.sort(), [false, true]);
    const active = (await sql`SELECT token FROM sessions`)[0].token;
    assert.equal((await auth.userForSession(active, challenge.origin, now)).chainId, '0x89');
    assert.equal(await auth.userForSession(active, 'https://wrong.test', now), null);
    assert.equal(await auth.isSessionActive(active, 'user', now + 5000), false);

    const another = { ...challenge, id: 'another' };
    await auth.createChallenge(another);
    // A session uniqueness failure must roll back the challenge deletion.
    await assert.rejects(auth.consumeChallenge({ ...claim, challenge: another, sessionToken: active }));
    assert.ok(await auth.findChallenge('another', another.origin, now));
    await auth.deleteSession(active);
    assert.equal(await auth.isSessionActive(active, 'user', now), false);
    await assert.rejects(auth.findChallenge('x', 'https://arena.test', Number.MAX_SAFE_INTEGER + 1), /Invalid timestamp/);
  } finally {
    if (sql) await sql.end();
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

test('rejects a missing PostgreSQL client', () => {
  assert.throws(() => postgresAuth(null), /PostgreSQL client required/);
});

test('invalid or expired timestamps are rejected before SQL is executed', async () => {
  const sql = () => { throw new Error('unexpected database query'); };
  sql.begin = () => { throw new Error('unexpected transaction'); };
  const auth = postgresAuth(sql);
  await assert.rejects(auth.findChallenge('id', 'https://arena.test', Number.MAX_SAFE_INTEGER + 1), /Invalid timestamp/);
  await assert.rejects(auth.createChallenge({ now: 10, expiry: 10 }), /expire in the future/);
  await assert.rejects(auth.consumeChallenge({ now: 10, sessionExpiry: 10 }), /expire in the future/);
});

test('session values preserve SQLite number shapes for PostgreSQL bigint columns', async () => {
  const sql = () => Promise.resolve([{ id: 'user', public: '1', revision: '3', chainId: '0x89' }]);
  sql.begin = () => { throw new Error('unexpected transaction'); };
  const auth = postgresAuth(sql);
  assert.deepEqual(await auth.userForSession('token', 'https://arena.test', 100), {
    id: 'user', public: 1, revision: 3, chainId: '0x89',
  });
});
