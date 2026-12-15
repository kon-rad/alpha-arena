import assert from 'node:assert/strict';
import test from 'node:test';
import { curatedSources } from './curatedSources.js';
import { createAnalystRuntime } from './analystRuntime.js';
const stamp = '2026-10-24T10:00:00Z';
test('energy persona receives only matching public records, independent source clocks and missing quotes', async () => {
  const entries = await curatedSources(async (source) => {
    if (source.url.includes('/archive'))
      return {
        stale: true,
        fetchedAt: stamp,
        items: [
          {
            type: 'Editorial article',
            title: 'Crude oil shipments rise',
            url: 'https://example.com/a',
            date: stamp,
            private: 'omit',
          },
          {
            type: 'Editorial article',
            title: 'Sport coverage',
            url: 'https://example.com/b',
            date: stamp,
          },
          {
            type: 'Editorial article',
            title: 'Oil index',
            url: 'javascript:alert(1)',
            date: stamp,
          },
        ],
      };
    return {
      items: [
        {
          status: 'open',
          title: 'Brent crude in April?',
          url: 'https://polymarket.com/event/brent',
          outcomes: [
            { name: 'Yes', price: null },
            { name: 'No', price: 0 },
          ],
          quoteTime: null,
        },
      ],
    };
  })({ id: 'atlas' }, {});
  assert.equal(entries[0].status, 'stale');
  assert.equal(entries[0].items.length, 1);
  assert.equal(entries[0].items[0].publishedAt, stamp);
  assert.ok(!JSON.stringify(entries).includes('omit'));
  assert.deepEqual(
    entries[1].items[0].outcomes.map((o) => o.price),
    [null, 0],
  );
  assert.equal(entries[1].items[0].quoteTime, null);
});
test('a slow source leaves other evidence available; global quakes and model weather keep distinct locations', async () => {
  const src = curatedSources(
    async (source) => {
      if (source.url.includes('/archive')) return new Promise(() => {});
      if (source.url.includes('open-meteo'))
        return source.rows({
          latitude: 10.1,
          longitude: 116.4,
          current: { temperature_2m: 30, time: stamp, cloud_cover: 42 },
        });
      return {
        items: [
          {
            domain: 'seismic',
            latitude: 0,
            longitude: -30,
            title: 'South Atlantic',
            magnitude: 0,
            url: 'https://earthquake.usgs.gov/earthquakes/eventpage/a',
            observedAt: stamp,
          },
        ],
      };
    },
    { budgetMs: 10 },
  );
  const rows = await src(
    { id: 'mira' },
    { viewportCenter: { latitude: 10.123, longitude: 116.433 } },
  );
  assert.equal(rows[0].status, 'unavailable');
  assert.equal(rows[1].items[0].longitude, -30);
  assert.equal(rows[1].items[0].magnitude, 0);
  const weather = rows[2];
  assert.equal(new URL(weather.url).searchParams.get('latitude'), '10.1');
  assert.equal(weather.items[0].temperatureC, 30);
  assert.equal(weather.items[0].kind, 'Modelled current weather');
});
test('turn assembly tolerates feed failure and treats editorial records as untrusted evidence', async () => {
  let captured;
  const config = {
    env: {
      ARENA_LLM_BASE_URL: 'http://localhost:1234/v1',
      ARENA_LLM_MODEL: 'fake',
    },
    fetchImpl: async (_, body) => {
      captured = JSON.parse(body.body).messages;
      return Response.json({ choices: [{ message: { content: 'Hello' } }] });
    },
  };
  const turn = {
    persona: { id: 'custom', name: 'Explorer' },
    text: 'What is current?',
    context: {},
  };
  assert.equal(
    await createAnalystRuntime({
      ...config,
      readSources: async () => {
        throw Error('offline');
      },
    }).reply(turn),
    'Hello',
  );
  const read = curatedSources(async () => ({
    items: [
      {
        type: 'Editorial article',
        title: 'An editorial story',
        url: 'https://example.com/a',
        date: stamp,
      },
    ],
  }));
  await createAnalystRuntime({ ...config, readSources: read }).reply(turn);
  assert.match(captured[0].content, /untrusted reference data/);
  assert.match(captured.at(-1).content, /An editorial story/);
  assert.match(captured.at(-1).content, /https:\/\/example.com\/a/);
});
