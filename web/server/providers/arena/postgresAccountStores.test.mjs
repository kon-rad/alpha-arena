import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { postgresAccountStores } from './postgresAccountStores.js';
import { ACCOUNT_SCHEMA_SQL } from '../../arena/migration/accountSchema.js';

test('constructs one schema-bound pool and rejects mismatched migration metadata', async () => {
  const digest = createHash('sha256').update(ACCOUNT_SCHEMA_SQL).digest('hex');
  let options, ended = 0, version = 1;
  const sql = async (strings) => strings.join('?').includes('current_schema')
    ? [{ schema: 'arena_stage' }]
    : [{ version, name: 'account', checksum: digest }];
  sql.unsafe = () => {};
  sql.begin = () => {};
  sql.end = async () => { ended++; };
  const stores = postgresAccountStores({ url: 'postgres://example', schema: 'arena_stage', connect: (_, opts) => { options = opts; return sql; } });
  assert.equal(options.connection.search_path, 'arena_stage');
  assert.ok(stores.auth && stores.profiles && stores.datasets && stores.billing && stores.calls && stores.memory && stores.compute && stores.newsEntitlements);
  await stores.ready();
  version = 2;
  await assert.rejects(stores.ready(), /not compatible/);
  await stores.close();
  await stores.close();
  assert.equal(ended, 1);
  await assert.rejects(stores.ready(), /closed/);
});

test('rejects unsafe schema and missing connection before connecting', () => {
  let connected = false;
  const connect = () => { connected = true; };
  for (const schema of ['', 'pg_catalog', 'Bad', 'x;drop'])
    assert.throws(() => postgresAccountStores({ url: 'postgres://example', schema, connect }), /Invalid account schema/);
  assert.throws(() => postgresAccountStores({ schema: 'public', connect }), /URL required/);
  assert.equal(connected, false);
});
