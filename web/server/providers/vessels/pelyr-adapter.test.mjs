import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  PELYR_DEFAULT_BBOXES,
  pelyrBboxAreaKm2,
  fitPelyrBboxes,
  createPelyrStreamAdapter,
} from './pelyr-adapter.js';
import { ingestPelyrPosition, aisStreamRows } from './ais-store.js';

test('default Pelyr boxes stay within Free plan limits (<=10 boxes, <3.5M km²)', () => {
  assert.ok(PELYR_DEFAULT_BBOXES.length <= 10);
  const totalArea = PELYR_DEFAULT_BBOXES.reduce(
    (sum, b) => sum + pelyrBboxAreaKm2(b),
    0,
  );
  assert.ok(
    totalArea > 2_000_000 && totalArea < 3_430_000,
    `expected 2M..3.43M km², got ${Math.round(totalArea)}`,
  );
});

test('fitPelyrBboxes respects Free plan limits and unlocks worldwide when area limit is 0', () => {
  const free = fitPelyrBboxes(PELYR_DEFAULT_BBOXES, {
    bbox_per_account: 10,
    bbox_per_subscription: 50,
    bbox_area_km2_per_account: 3_500_000,
  });
  assert.equal(free.worldwide, false);
  assert.equal(free.bbox.length, 10);

  const global = fitPelyrBboxes(PELYR_DEFAULT_BBOXES, {
    bbox_per_account: 0,
    bbox_per_subscription: 50,
    bbox_area_km2_per_account: 0,
  });
  assert.equal(global.worldwide, true);
  assert.equal(global.bbox, null);
});

test('createPelyrStreamAdapter sends Bearer header, subscribes on welcome, and ingests positions', () => {
  const sent = [];
  let createdOpts = null;
  const mockWs = new EventEmitter();
  mockWs.send = (msg) => sent.push(JSON.parse(msg));
  mockWs.terminate = () => {};

  const ingested = [];
  const adapter = createPelyrStreamAdapter({
    createSocket: (_url, opts) => {
      createdOpts = opts;
      return mockWs;
    },
    resolveKey: () => 'pk_test_key',
    ingestPosition: (frame) => {
      ingested.push(frame);
      return true;
    },
  });

  adapter.ensure({ hasKey: true, hasTransport: true, keyFingerprint: 'abc123' });
  assert.equal(createdOpts?.headers?.Authorization, 'Bearer pk_test_key');

  mockWs.emit(
    'message',
    JSON.stringify({
      type: 'welcome',
      protocol: 'pelyr.v1',
      limits: {
        bbox_per_account: 10,
        bbox_per_subscription: 50,
        bbox_area_km2_per_account: 3_500_000,
      },
      sources: [
        {
          id: '1',
          license: 'LicenseRef-Pelyr-2.0',
          source: 'Pelyr',
          attribution: 'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0',
        },
      ],
    }),
  );

  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'subscribe');
  assert.equal(sent[0].fields, 'full');
  assert.equal(sent[0].bbox.length, 10);

  mockWs.emit(
    'message',
    JSON.stringify({
      type: 'position',
      license: '1',
      data: {
        mmsi: 205300000,
        lat: 51.35,
        lon: 4.25,
        sog: 5.6,
        cog: 109,
        heading: 143,
        rx_ts: '2026-12-22T10:04:38Z',
      },
    }),
  );

  assert.equal(ingested.length, 1);
  const snap = adapter.snapshot();
  assert.equal(snap.status, 'live');
  assert.deepEqual(snap.attributions, [
    'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0',
  ]);
  adapter.dispose();
});

test('ingestPelyrPosition stores vessel row and preserves static fields across position-only updates', () => {
  const ok1 = ingestPelyrPosition({
    type: 'position',
    license: '10116',
    data: {
      mmsi: 244660999,
      lat: 51.91,
      lon: 4.48,
      sog: 8.2,
      cog: 215,
      heading: 214,
      shipname: 'NORTH SEA TRADER',
      shiptype: 70,
      destination: 'ROTTERDAM',
      imo: 9543756,
      length: 180,
      beam: 28,
      rx_ts: '2026-12-22T10:05:00Z',
    },
  });
  assert.equal(ok1, true);

  const ok2 = ingestPelyrPosition({
    type: 'position',
    license: '10116',
    data: {
      mmsi: 244660999,
      lat: 51.92,
      lon: 4.47,
      sog: 8.5,
      cog: 216,
      heading: 215,
      shipname: null,
      shiptype: null,
      destination: null,
      imo: null,
      length: null,
      beam: null,
      rx_ts: '2026-12-22T10:06:00Z',
    },
  });
  assert.equal(ok2, true);

  const row = aisStreamRows(50000).find((r) => r.mmsi === '244660999');
  assert.ok(row);
  assert.equal(row.name, 'NORTH SEA TRADER');
  assert.equal(row.destination, 'ROTTERDAM');
  assert.equal(row.type, '70');
  assert.equal(row.length, 180);
  assert.equal(row.beam, 28);
  assert.equal(row.lat, 51.92);
  assert.equal(row.speed, 8.5);
});
