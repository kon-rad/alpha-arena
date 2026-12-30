import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyItems, monthlyQuakes } from './monthlyQuakes.js';
import { isItemVisibleAtTime } from './agdlClient.js';

const event = (time, mag = 5, depth = 12) => ({
  id: 'us' + time,
  geometry: { type: 'Point', coordinates: [120, -7, depth] },
  properties: { time, mag, place: 'Java' },
});

test('AGDL points are chronological, without depth as altitude or undated/minor events', () => {
  const items = monthlyItems({ features: [event(20), event(null), event(5, 4), event(10, 4.5, null)] });
  assert.deepEqual(items.map(i => i.timestampMs), [10, 20]);
  assert.deepEqual(items[0].geometry.coordinates, [120, -7]);
  assert.match(items[0].caption, /unknown/);
  assert.match(items[1].caption, /12 km/);
  assert.throws(() => monthlyItems({ features: [event(10), event(10)] }));
  assert.throws(() => monthlyItems({}));
  const visible = ms => isItemVisibleAtTime(items[1], ms, monthlyQuakes.playerConfig).visible;
  assert.equal(visible(19), false);
  assert.equal(visible(20), true);
  assert.equal(visible(20 + 7 * 86400000 + 1), false);
});
