import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { postgresExternalAgentSessions } from './externalAgentSessionStore.js';

async function exercise(store) {
  const row = {
    id: 'session',
    owner: 'alice',
    agent_id: 'agent',
    request_id: 'request',
    request_hash: 'hash',
    context: '{}',
    created_at: 'now',
    updated_at: 'now',
  };
  assert.equal((await store.create(row)).owner, 'alice');
  assert.equal(await store.byOwner('session', 'bob'), undefined);
  assert.equal(await store.byAgent('session', 'other'), undefined);
  const args = {
    id: 'session',
    actor: 'alice',
    sender: 'user',
    requestId: 'm1',
    encoded: '{"text":"hello"}',
    now: 'now',
  };
  const first = await store.append(args);
  assert.equal(first.replayed, false);
  assert.deepEqual(await store.append(args), {
    replayed: true,
    sequence: first.sequence,
  });
  await assert.rejects(
    store.append({ ...args, requestId: 'm2' }),
    /agent_response_pending/,
  );
  await assert.rejects(
    store.append({ ...args, encoded: '{"text":"changed"}' }),
    /request_id_already_used/,
  );
  await store.append({
    ...args,
    actor: 'agent',
    sender: 'agent',
    requestId: 'response',
  });
  const rows = await store.events('session', 0);
  assert.deepEqual(
    rows.map((row) => row.sender),
    ['user', 'agent'],
  );
  assert.ok(rows[1].sequence > rows[0].sequence);
  await store.end('session', 'bob', 'later');
  assert.equal((await store.byOwner('session', 'alice')).status, 'active');
  await store.end('session', 'alice', 'later');
  await assert.rejects(
    store.append({ ...args, requestId: 'm3' }),
    /session_ended/,
  );
}

test(
  'PostgreSQL session store preserves behavior and serializes conflicting turns',
  { skip: !process.env.ARENA_TEST_POSTGRES_URL },
  async () => {
    const schema = 'arena_session_' + randomUUID().replaceAll('-', '').slice(0, 16);
    const admin = postgres(process.env.ARENA_TEST_POSTGRES_URL, { max: 1 });
    let sql;
    try {
      await admin.unsafe(`CREATE SCHEMA "${schema}"`);
      sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, {
        max: 5,
        connection: { search_path: schema },
      });
      await sql.unsafe(
        readFileSync(
          new URL('../../arena/migration/001_account.sql', import.meta.url),
          'utf8',
        ),
      );
      const store = postgresExternalAgentSessions(sql, { schema });
      await exercise(store);
      await store.create({
        id: 'race',
        owner: 'alice',
        agent_id: 'agent',
        request_id: 'race',
        request_hash: 'hash',
        context: '{}',
        created_at: 'now',
        updated_at: 'now',
      });
      const base = {
        id: 'race',
        actor: 'alice',
        sender: 'user',
        encoded: '{}',
        now: 'now',
      };
      const race = await Promise.allSettled([
        store.append({ ...base, requestId: 'r1' }),
        store.append({ ...base, requestId: 'r2' }),
      ]);
      assert.equal(
        race.filter((result) => result.status === 'fulfilled').length,
        1,
      );
      assert.match(
        race.find((result) => result.status === 'rejected').reason.message,
        /agent_response_pending/,
      );
    } finally {
      if (sql) await sql.end();
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  },
);
