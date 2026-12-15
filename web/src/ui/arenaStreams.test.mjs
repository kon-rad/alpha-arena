import '../testSupport/registerDom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import ArenaBrowser from './views/panels/ArenaBrowser.vue';

test('streams deep link isolates failed sources and never requests fires without a key', async (t) => {
  history.replaceState(null, '', '/data?tab=streams');
  const host = document.createElement('div');
  document.body.append(host);
  const requests = [];
  let configured = false;
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (url === '/api/firms/status') return Response.json({ hasKey: configured });
    if (url === '/api/firms') return Response.json({ fires: [], stale: true });
    if (url === '/api/fire-perimeters') return Response.json({rows: [{}]});
    if (url.includes('earthquake.usgs.gov')) return new Response(null, {status:429});
    return Response.json({items:[]});
  });
  const app = createApp(ArenaBrowser).use(createPinia());
  app.mount(host);
  t.after(() => { app.unmount(); host.remove(); history.replaceState(null, '', '/'); });
  const settle = async () => {
    await new Promise(resolve => setImmediate(resolve));
    await nextTick();
  };
  await settle();
  const row = id => host.querySelector('[data-stream="' + id + '"]').textContent;
  assert.match(row('earthquakes'), /Rate limited/);
  assert.match(row('fire-perimeters'), /Connected/);
  assert.match(row('local-firms'), /Key required/);
  assert.ok(!requests.includes('/api/firms'));
  assert.ok(!requests.includes('/api/v1/datasets'));
  configured = true;
  host.querySelector('.streams button').click();
  await settle();
  assert.match(row('local-firms'), /Cached/);
  assert.ok(requests.includes('/api/firms'));
});
