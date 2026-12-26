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
