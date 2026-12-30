import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { usePersonalSourcesStore } from './personalSources.js';

test('disconnect removes playback state and ignores late media responses', async (t) => {
  const store = usePersonalSourcesStore(createPinia());
  const source = { id: 'local', transport: 'api', endpointUrl: 'http://127.0.0.1:8787' };
  const item = { id: 'photo', media: { fullUrl: '/photo.jpg' } };
  store.sources = [source];
  await store.openLightbox(source.id, item);
  store.startEventStep();
  t.after(() => store.stopEventStep());

  const manifest = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url) =>
    url.endsWith('manifest.json') ? manifest.promise : Response.json({ items: [] }),
  );
  const load = store.toggleLayer(source.id, true);
  await store.deleteSource(source.id);
  manifest.resolve(Response.json({ chunks: [{ id: 'late' }] }));
  await load;
  assert.equal(store.lightbox, null);
  assert.equal(store.eventStepActive, false);
  assert.deepEqual(store.activeIds, []);
  for (const values of [store.manifests, store.itemsBySource, store.statusBySource, store.errorBySource]) {
    assert.deepEqual(values, {});
  }
});

test('guest USGS playback survives account checks and drops late results on disable', async t => {
  const store = usePersonalSourcesStore(createPinia());
  const pending = Promise.withResolvers();
  const id = 'usgs-month';
  const snapshot = { features: [{
    id: 'us123', geometry: { type: 'Point', coordinates: [3, 4, 5] },
    properties: { mag: 6, time: 100 },
  }] };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === '/api/v1/personal-sources') return new Response(null, { status: 401 });
    assert.equal(opts.credentials, 'omit');
    return ++calls === 1 ? pending.promise : Response.json(snapshot);
  });
  const first = store.toggleLayer(id);
  await store.toggleLayer(id);
  pending.resolve(Response.json(snapshot));
  await first;
  assert.deepEqual(store.itemsBySource, {});
  await store.toggleLayer(id);
  await store.load();
  assert.deepEqual(store.sources, []);
  assert.equal(store.activeSources[0].id, id);
  assert.equal(store.allActiveItemsSorted[0].ts, 100);
  await store.openLightbox(id, store.itemsBySource[id][0]);
  assert.equal(store.lightbox.item.id, 'us123');
  await store.toggleLayer(id);
  assert.equal(store.lightbox, null);
  assert.deepEqual(store.allActiveItemsSorted, []);
});
