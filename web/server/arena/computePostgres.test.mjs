import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcilePostgresCompute } from './computePostgres.js';

test('PostgreSQL reconciliation requires explicit destination and never falls back to SQLite', async () => {
  let connected = false;
  const connect = () => { connected = true; throw Error('unexpected connection'); };
  for (const env of [{}, { ARENA_COMPUTE_POSTGRES_SCHEMA: 'public' }, { ARENA_COMPUTE_POSTGRES_SCHEMA: 'bad-name', DATABASE_URL: 'postgres://example' }])
    await assert.rejects(reconcilePostgresCompute('call', { env, connect }));
  assert.equal(connected, false);
});

test('PostgreSQL reconciliation binds the requested schema and closes the pool', async () => {
  let closed = 0;
  const sql = () => {};
  sql.begin = () => {};
  sql.unsafe = () => {};
  sql.end = async () => { closed++; };
  const env = { ARENA_COMPUTE_POSTGRES_SCHEMA: 'arena_staging', DATABASE_URL: 'postgres://example' };
  const result = await reconcilePostgresCompute('call-1', {
    env,
    connect: () => sql,
    reconcile: async (db, id, receivedEnv, _fetch, store) => {
      assert.equal(db, null);
      assert.equal(id, 'call-1');
      assert.equal(receivedEnv, env);
      assert.equal(typeof store.receipts, 'function');
      return [{ requestId: 'request-1' }];
    },
  });
  assert.deepEqual(result, [{ requestId: 'request-1' }]);
  assert.equal(closed, 1);
  await assert.rejects(reconcilePostgresCompute('call-1', { env, connect: () => sql, reconcile: async () => { throw Error('unavailable'); } }));
  assert.equal(closed, 2);
});
