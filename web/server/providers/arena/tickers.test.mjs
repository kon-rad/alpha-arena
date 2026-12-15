import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tickerSources } from './tickers.js';
test('tape preserves the Kraken UTC-open baseline and omits missing prices', () => {
  const { items } = tickerSources
    .get('crypto')
    .rows({
      result: {
        XXBTZUSD: { c: ['120'], o: '100' },
        XETHZUSD: { c: [''], o: '10' },
      },
    });
  assert.equal(items.length, 1);
  assert.equal(items[0].value, '$120.00');
  assert.equal(Math.round(items[0].change), 20);
  assert.throws(() =>
    tickerSources.get('crypto').rows({ result: {}, error: ['unavailable'] }),
  );
});
test('headlines link to the sourced story and FX reference rates carry their source day', () => {
  const stories = tickerSources.get('ai').rows({
    hits: [
      {
        objectID: '42',
        title: 'A story',
        created_at: '2026-01-01',
        url: 'javascript:1',
      },
      { objectID: 'invalid', title: 'drop' },
    ],
  });
  assert.deepEqual(
    stories.items.map((s) => s.url),
    ['https://news.ycombinator.com/item?id=42'],
  );
  const { items } = tickerSources
    .get('fx')
    .rows({ base: 'EUR', date: '2026-01-02', rates: { USD: 1.25, JPY: null } });
  assert.equal(items.length, 1);
  assert.equal(items[0].value, '1.2500');
  assert.equal(items[0].date, '2026-01-02');
});
