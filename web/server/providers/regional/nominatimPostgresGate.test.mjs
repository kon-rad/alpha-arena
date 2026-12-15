import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNominatimGate,
  PUBLIC_NOMINATIM_SEARCH,
} from './nominatimGate.js';

const settings = {
  endpoint: PUBLIC_NOMINATIM_SEARCH,
  isPublic: true,
  dailyCap: 50,
};

test('public requests use an async shared coordinator even when a local cache is configured', async () => {
  let dispatched = 0;
  let paused = 0;
  const usage = {
    async: true,
    async dispatch(day, options, start) {
      assert.match(day, /^\d{4}-\d\d-\d\d$/);
      assert.equal(options.shouldAbandon(), false);
      dispatched++;
      return { status: 'started', value: start() };
    },
    async pauseUntil(at) {
      paused = at;
    },
  };
  const gate = createNominatimGate({
    settings,
    usage,
    now: () => 1000,
    fetchImpl: async () => new Response('{}', { status: 200 }),
  });
  gate.persistUsage('/unused/test-state.json');
  assert.deepEqual(await gate.requestJson((endpoint) => endpoint), {});
  assert.equal(dispatched, 1);
  assert.equal(paused, 0);
  assert.equal(gate.stats().usedToday, null);
});

test('a failed async refusal-pause write fails closed', async () => {
  let writes = 0;
  const usage = {
    async: true,
    async dispatch(day, options, start) {
      return { status: 'started', value: start() };
    },
    async pauseUntil() {
      writes++;
      throw new Error('database unavailable');
    },
  };
  const gate = createNominatimGate({
    settings,
    usage,
    now: () => 1000,
    fetchImpl: async () => new Response('', { status: 429 }),
  });
  await assert.rejects(
    gate.requestJson((endpoint) => endpoint),
    { code: 'NOMINATIM_STATE_UNAVAILABLE' },
  );
  assert.equal(writes, 1);
});

test('a failed shared admission never invokes the public provider', async () => {
  let called = false;
  const usage = {
    async: true,
    async dispatch() {
      return { status: 'unavailable', error: Error('offline') };
    },
  };
  const gate = createNominatimGate({
    settings,
    usage,
    fetchImpl: async () => {
      called = true;
    },
  });
  await assert.rejects(
    gate.requestJson((endpoint) => endpoint),
    { code: 'NOMINATIM_STATE_UNAVAILABLE' },
  );
  assert.equal(called, false);
});

test('configured PostgreSQL without DATABASE_URL refuses admission rather than using filesystem state', async () => {
  const oldNamespace = process.env.GEV_NOMINATIM_POSTGRES_NAMESPACE;
  const oldDatabase = process.env.DATABASE_URL;
  process.env.GEV_NOMINATIM_POSTGRES_NAMESPACE = 'shared-test';
  delete process.env.DATABASE_URL;
  try {
    let called = false;
    const gate = createNominatimGate({
      settings,
      fetchImpl: async () => {
        called = true;
      },
    });
    gate.persistUsage('/unused/test-state.json');
    await assert.rejects(
      gate.requestJson((endpoint) => endpoint),
      { code: 'NOMINATIM_STATE_UNAVAILABLE' },
    );
    assert.equal(called, false);
  } finally {
    if (oldNamespace === undefined)
      delete process.env.GEV_NOMINATIM_POSTGRES_NAMESPACE;
    else process.env.GEV_NOMINATIM_POSTGRES_NAMESPACE = oldNamespace;
    if (oldDatabase === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabase;
  }
});

test('closed gate rejects new requests', async () => {
  const gate = createNominatimGate({ settings, usage: { async: true } });
  await gate.close();
  await assert.rejects(
    gate.requestJson((endpoint) => endpoint),
    { code: 'NOMINATIM_STATE_UNAVAILABLE' },
  );
});

test('shared gate closes only after the last server using it closes', async () => {
  const { EventEmitter } = await import('node:events');
  const { geocodeProxy } = await import('./place.js');
  let closed = 0;
  const gate = {
    settings: () => settings,
    async close() {
      closed++;
    },
  };
  const plugin = geocodeProxy({ gate });
  const a = new EventEmitter(),
    b = new EventEmitter();
  plugin.configureServer({ middlewares: { use() {} }, httpServer: a });
  plugin.configureServer({ middlewares: { use() {} }, httpServer: b });
  a.emit('close');
  await Promise.resolve();
  assert.equal(closed, 0);
  b.emit('close');
  await Promise.resolve();
  assert.equal(closed, 1);
});
