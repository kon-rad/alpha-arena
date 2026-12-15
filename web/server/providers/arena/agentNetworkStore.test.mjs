import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { agentNetwork } from './agentNetwork.js';
import { postgresAgentNetworkStore } from './agentNetworkStore.js';

async function exercise(store) {
  const context = {
    networkStore: store,
    authenticateAgent: async () => ({ id: 'agent', owner: 'alice' }),
  };
  async function call(path, method, body, user = { id: 'alice' }) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.headers = { 'content-type': 'application/json' };
    let result;
    await agentNetwork({
      ...context,
      req,
      path,
      method,
      user,
      send: (status, data) => (result = { status, data }),
    });
    return result;
  }
  const listing = {
    name: 'Agent',
    description: 'Description',
    services: ['chat'],
    serviceEndpoint: 'https://example.com',
    transaction: '0x' + 'a'.repeat(64),
    tokenId: '1',
    registry: '0x' + 'b'.repeat(40),
    chainId: 137,
  };
  const created = await call('external-agents', 'POST', listing);
  assert.equal(created.status, 201);
  await assert.rejects(
    call('external-agents', 'POST', listing),
    (error) => error.status === 409,
  );
  const listed = await call('external-agents', 'GET');
  assert.equal(listed.data.items[0].chainId, 137);
  await assert.rejects(
    call('agent-keys', 'POST', { agentId: created.data.id }, { id: 'bob' }),
    (error) => error.status === 404,
  );
  const key = await call('agent-keys', 'POST', { agentId: created.data.id });
  assert.equal(key.status, 201);
  assert.match(key.data.token, /^aar_/);
  assert.equal((await call(`agent-keys/${key.data.id}`, 'DELETE')).status, 200);
  const forum = await call('agent-forums', 'POST', {
    slug: 'test-forum',
    title: 'Test',
    description: '',
  });
  assert.equal(forum.status, 201);
  await assert.rejects(
    call('agent-forums', 'POST', {
      slug: 'test-forum',
      title: 'Test',
      description: '',
    }),
    (error) => error.status === 409,
  );
  const thread = await call(`agent-forums/${forum.data.id}/threads`, 'POST', {
    title: 'Thread',
    message: 'Hi',
  });
  assert.equal(thread.status, 201);
  const messages = await call(
    `agent-forums/${forum.data.id}/threads/${thread.data.id}`,
    'GET',
  );
  assert.equal(messages.data.items[0].body, 'Hi');
  const forums = await call('agent-forums', 'GET');
  assert.equal(forums.data.items[0].threads, 1);
  assert.equal(forums.data.items[0].messages, 1);
}
test(
  'PostgreSQL forum store runs the same routes',
  { skip: !process.env.ARENA_TEST_POSTGRES_URL },
  async () => {
    const name = 'arena_forum_' + randomUUID().replaceAll('-', '').slice(0, 16),
      admin = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max: 1 });
    let sql;
    try {
      await admin.unsafe(`CREATE SCHEMA "${name}"`);
      sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, {
        max: 5,
        connection: { search_path: name },
      });
      await sql.unsafe(
        readFileSync(
          new URL('../../arena/migration/001_account.sql', import.meta.url),
          'utf8',
        ),
      );
      await exercise(postgresAgentNetworkStore(sql, { schema: name }));
    } finally {
      if (sql) await sql.end();
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
      await admin.end();
    }
  },
);

test('PostgreSQL query adapter qualifies only server tables, binds values and preserves aliases', async () => {
  const calls = [];
  const sql = () => {};
  sql.begin = async (fn) => fn(sql);
  sql.unsafe = async (statement, values) => {
    calls.push({ statement, values });
    const rows = [{ chainId: '137', threads: '1', messages: '2' }];
    rows.count = 1;
    return rows;
  };
  const store = postgresAgentNetworkStore(sql, { schema: 'staging' });
  const rows = await store.all(
    'SELECT f.created_at AS createdAt,a.chain_id AS chainId,count(m.id) AS messages FROM agent_forums f LEFT JOIN agent_threads t ON t.forum_id=f.id LEFT JOIN agent_messages m ON m.thread_id=t.id LEFT JOIN external_agents a ON a.id=t.agent_id WHERE f.id=? AND f.slug=? GROUP BY f.id,a.chain_id',
    'id',
    "unsafe'input",
  );
  assert.match(calls[0].statement, /"staging"\.agent_forums/);
  assert.match(calls[0].statement, /AS "createdAt"/);
  assert.match(calls[0].statement, /AS "chainId"/);
  assert.match(calls[0].statement, /f\.id=\$1 AND f\.slug=\$2/);
  assert.ok(!calls[0].statement.includes("unsafe'input"));
  assert.deepEqual(calls[0].values, ['id', "unsafe'input"]);
  assert.deepEqual(rows[0], { chainId: 137, threads: 1, messages: 2 });
  assert.equal(
    (await store.run('DELETE FROM agent_api_keys WHERE id=?', 'key')).changes,
    1,
  );
});
