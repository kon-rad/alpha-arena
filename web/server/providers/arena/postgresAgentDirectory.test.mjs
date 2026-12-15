import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { postgresAgentDirectory } from './postgresAgentDirectory.js';

test('PostgreSQL directory hashes bearer tokens and refuses malformed credentials', async () => {
  const calls = [];
  const sql = () => {};
  sql.unsafe = async (query, args) => {
    calls.push({ query, args });
    return [{ id: 'agent' }];
  };
  const store = postgresAgentDirectory(sql, { schema: 'test_schema' });
  assert.equal(
    await store.authenticatedAgent({
      headers: { authorization: 'Bearer invalid' },
    }),
    null,
  );
  assert.equal(calls.length, 0);
  const token = 'aar_' + 'a'.repeat(64);
  assert.equal(
    (
      await store.authenticatedAgent({
        headers: { authorization: 'Bearer ' + token },
      })
    ).id,
    'agent',
  );
  assert.equal(
    calls[0].args[0],
    createHash('sha256').update(token).digest('hex'),
  );
  assert.ok(!calls[0].query.includes(token));
  assert.throws(() => postgresAgentDirectory(sql, { schema: 'public;drop' }));
});
