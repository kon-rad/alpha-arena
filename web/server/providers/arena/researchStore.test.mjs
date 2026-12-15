import test from 'node:test';
import assert from 'node:assert/strict';
import { createResearchStore } from './researchStore.js';

function client(result = []) {
  const calls = [];
  let ended = 0;
  const sql = (chunks, ...values) => {
    if (typeof chunks === 'string') return { identifier: chunks };
    calls.push({ text: chunks.join('?').replace(/\s+/g, ' ').trim(), values });
    return Promise.resolve(result);
  };
  sql.end = async () => {
    ended++;
  };
  return { sql, calls, ended: () => ended };
}

test('PostgreSQL research access uses configured schema and closes connection', async () => {
  const fake = client([
    { created: 'today', model: 'm', note: 'x', evidence: '[{"source":"A"}]' },
  ]);
  let opened = 0;
  const store = createResearchStore({
    db: null,
    env: {
      DATABASE_URL: 'secret',
      ARENA_RESEARCH_POSTGRES_SCHEMA: 'arena_stage',
    },
    connect: () => {
      opened++;
      return fake.sql;
    },
  });
  assert.deepEqual(await store.latest('kestrel'), {
    created: 'today',
    model: 'm',
    note: 'x',
    evidence: [{ source: 'A' }],
  });
  assert.deepEqual(fake.calls[0].values, [
    { identifier: 'arena_stage' },
    'kestrel',
  ]);
  assert.match(fake.calls[0].text, /ORDER BY id DESC LIMIT 1/);
  await store.save({
    persona: 'mira',
    created: 'today',
    model: 'm',
    note: 'n',
    evidence: [{ source: 'B' }],
  });
  assert.equal(fake.calls[1].values.at(-1), '[{"source":"B"}]');
  assert.equal(opened, 2);
  assert.equal(fake.ended(), 2);
});

test('PostgreSQL research configuration and failures never fall back to SQLite', async () => {
  assert.throws(
    () =>
      createResearchStore({
        env: { ARENA_RESEARCH_POSTGRES_SCHEMA: 'public;DROP' },
      }),
    /schema/,
  );
  assert.throws(
    () =>
      createResearchStore({
        env: { ARENA_RESEARCH_POSTGRES_SCHEMA: 'public' },
      }),
    /DATABASE_URL/,
  );
  let closed = false;
  const sql = (input) => {
    if (typeof input === 'string') return input;
    throw Error('database unavailable');
  };
  sql.end = async () => {
    closed = true;
  };
  const store = createResearchStore({
    db: { prepare: () => assert.fail('SQLite fallback') },
    env: {
      DATABASE_URL: 'secret',
      ARENA_RESEARCH_POSTGRES_SCHEMA: 'arena_stage',
    },
    connect: () => sql,
  });
  await assert.rejects(store.latest('kestrel'), /database unavailable/);
  assert.equal(closed, true);
});
