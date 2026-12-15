import test from 'node:test';
import assert from 'node:assert/strict';
import { postgresDatasets } from './postgresDatasets.js';

const snapshot = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [1, 2] },
      properties: { name: 'Place' },
    },
  ],
};
function fake() {
  const calls = [];
  const sql = async () => [];
  sql.unsafe = async (query, params = []) => {
    calls.push({ query, params });
    if (query.includes('SELECT count(*) AS n')) return [{ n: '0' }];
    return [];
  };
  sql.begin = async (fn) => {
    const tx = async (strings, ...params) => {
      calls.push({ query: strings.join('?'), params });
      return [];
    };
    tx.unsafe = sql.unsafe;
    return fn(tx);
  };
  return { sql, calls };
}
test('PostgreSQL marketplace rejects invalid listings before any SQL', async () => {
  const { sql, calls } = fake();
  assert.throws(() => postgresDatasets(null), /client required/);
  assert.throws(
    () => postgresDatasets(sql, { schema: 'public;drop' }),
    /schema/,
  );
  const db = postgresDatasets(sql);
  await assert.rejects(
    db.publish({
      user: { id: 'a', address: '0x1' },
      name: 'x',
      source: 'http://bad',
      license: 'ok',
      price: 1,
      snapshot,
    }),
    /HTTPS/,
  );
  await assert.rejects(
    db.publish({
      user: { id: 'a', address: '0x1' },
      name: 'x',
      source: 'https://example.org',
      license: 'ok',
      price: -1,
      snapshot,
    }),
    /price/,
  );
  await assert.rejects(
    db.claim({
      dataset: 'x',
      owner: 'a',
      nonce: 'bad',
      network: 'eip155:1',
      asset: '0x1',
      validBefore: 1,
    }),
    /claim/,
  );
  assert.equal(calls.length, 0);
});
test('publishing serializes per owner, validates snapshots and binds all user input', async () => {
  const { sql, calls } = fake();
  const db = postgresDatasets(sql, { schema: 'market_test' });
  const name = "A'); DROP TABLE users; --";
  await db.publish({
    user: { id: 'owner', address: '0xabc' },
    name,
    source: 'https://example.org',
    license: 'public',
    price: 123,
    snapshot,
    id: 'id',
    published: '2026-01-01',
  });
  assert.ok(calls[0].query.includes('pg_advisory_xact_lock'));
  assert.ok(calls[1].query.includes('count(*)'));
  assert.ok(!calls[2].query.includes(name));
  assert.ok(calls[2].params.includes(name));
});
test('overlay refuses an unpaid wallet without returning the protected snapshot', async () => {
  const { sql } = fake();
  sql.unsafe = async (query) =>
    query.includes('SELECT id FROM') ? [{ id: 'x' }] : [];
  await assert.rejects(
    postgresDatasets(sql).overlay('x', 'other'),
    (error) => error.status === 402,
  );
});

test(
  'marketplace ownership and atomic purchase claims on PostgreSQL',
  { skip: !process.env.ARENA_TEST_POSTGRES_URL },
  async () => {
    const { default: postgres } = await import('postgres');
    const { randomBytes } = await import('node:crypto');
    const { migrateAccounts } =
      await import('../../arena/migration/accountMigrations.js');
    const schema = `arena_market_${randomBytes(8).toString('hex')}`;
    const sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, {
      max: 4,
      onnotice() {},
    });
    let created = false;
    try {
      await sql.unsafe(`CREATE SCHEMA "${schema}"`);
      created = true;
      await migrateAccounts(sql, { schema });
      const store = postgresDatasets(sql, { schema });
      const id = await store.publish({
        user: { id: 'seller', address: '0xabc' },
        name: 'Map',
        source: 'https://example.org',
        license: 'CC0',
        price: 100,
        snapshot,
      });
      await assert.rejects(
        store.overlay(id, 'buyer'),
        (error) => error.status === 402,
      );
      assert.deepEqual(await store.overlay(id, 'seller'), snapshot);
      const claim = {
        dataset: id,
        owner: 'buyer',
        nonce: '0x' + '1'.repeat(64),
        network: 'eip155:1',
        asset: '0x' + '2'.repeat(40),
        validBefore: 2000000000,
      };
      const claims = await Promise.all([
        store.claim(claim),
        store.claim(claim),
      ]);
      assert.deepEqual(claims.sort(), [false, true]);
      assert.equal(
        await store.markSettled({
          nonce: claim.nonce,
          transaction: '0x' + '3'.repeat(64),
        }),
        true,
      );
      assert.deepEqual(await store.overlay(id, 'buyer'), snapshot);
      assert.equal((await store.list())[0].purchases, 1);
    } finally {
      if (created) await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await sql.end();
    }
  },
);

test('dataset routes can use a shared async store without opening SQLite', async () => {
  const { datasetRoutes } = await import('./datasets.js');
  const { Readable } = await import('node:stream');
  const calls = [];
  const datasetStore = {
    async find(id) {
      calls.push(['find', id]);
      return { id, owner: 'seller', price: 1 };
    },
    async overlay(id, owner) {
      calls.push(['overlay', id, owner]);
      return snapshot;
    },
  };
  const req = Readable.from([]);
  req.method = 'GET';
  req.headers = {};
  let result;
  assert.equal(
    await datasetRoutes({
      datasetStore,
      req,
      path: 'datasets/example/overlay',
      user: { id: 'buyer' },
      send: (status, data) => {
        result = { status, data };
      },
    }),
    true,
  );
  assert.deepEqual(result, { status: 200, data: snapshot });
  assert.deepEqual(calls, [
    ['find', 'example'],
    ['overlay', 'example', 'buyer'],
  ]);
});
