import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { postgresRegistry } from './registryStore.js';
import { migrateAccounts } from '../../arena/migration/accountMigrations.js';

async function exercise(store, insert) {
  await insert();
  assert.equal((await store.draft('draft', 'owner')).revision, 1);
  assert.equal(await store.draft('draft', 'intruder'), undefined);
  await store.prepareLaunch('draft', 'owner', 1, '{}', 'dep', null);
  await store.pendingLaunch('tx', 'draft', 1, 'dep');
  await store.prepareLaunch('draft', 'owner', 2, 'new', 'dep', null);
  assert.equal((await store.launch('draft', 'owner')).revision, 1);
  await store.failedLaunch('draft', 'tx');
  await store.prepareLaunch('draft', 'owner', 2, 'new', 'dep', null);
  assert.equal((await store.launch('draft', 'owner')).revision, 2);
  await store.publish('draft', 'owner', '0x123', '{}', '{}', 'hash');
  assert.equal((await store.published('draft')).registry, '{}');
  assert.equal(await store.reviewCall('call', 'intruder'), undefined);
  await store.prepareReview('call', 'draft', 'nonce', 4, 'dep');
  await store.pendingReview('tx', 'call');
  await store.finalizeReview('2026', 0, 'tx', '1', 'call', 4, 'dep');
  const review = await store.review('call');
  assert.equal(review.stars, 4);
  assert.equal(review.verified_at, '2026');
}
test('PostgreSQL registry rejects unsafe schema names', () => {
  const sql = () => {};
  sql.unsafe = () => {};
  assert.throws(
    () => postgresRegistry(sql, { schema: 'public;drop' }),
    /schema/,
  );
});
test(
  'PostgreSQL registry preserves ownership and confirmed reviews',
  {
    skip:
      !process.env.ARENA_TEST_POSTGRES_URL &&
      'set ARENA_TEST_POSTGRES_URL to an isolated test database',
  },
  async () => {
    const schema = 'registry_' + randomUUID().replaceAll('-', '').slice(0, 16);
    const sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max: 4 });
    try {
      await sql.unsafe(`CREATE SCHEMA "${schema}"`);
      await migrateAccounts(sql, { schema });
      await exercise(postgresRegistry(sql, { schema }), async () => {
        await sql.unsafe(
          `INSERT INTO "${schema}".drafts(id,owner,body,revision) VALUES('draft','owner','{}',1)`,
        );
        await sql.unsafe(
          `INSERT INTO "${schema}".analyst_calls(id,owner,persona,request_id,status,started_at) VALUES('call','owner','draft','r','completed','2026')`,
        );
      });
    } finally {
      await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await sql.end();
    }
  },
);
