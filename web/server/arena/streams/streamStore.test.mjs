import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createStreamStore, computeH3Res5, monthPartitionBounds } from './streamStore.js';
import { createTelemetrySink } from './telemetrySink.js';
import { STREAM_REGISTRY_SEED } from './registrySeed.js';
import { hydrateAisVessels, aisStreamRows } from '../../providers/vessels/ais-store.js';

const PG_URL = process.env.ARENA_TEST_POSTGRES_URL || process.env.DATABASE_URL || '';

test('registrySeed sets permanent retention (0) and marks ToS-restricted streams blocked', () => {
  const blocked = STREAM_REGISTRY_SEED.filter((s) => s.persistence_mode === 'ephemeral_blocked');
  const blockedIds = new Set(blocked.map((s) => s.stream_id));
  assert.ok(blockedIds.has('news:worldnewsapi'));
  assert.ok(blockedIds.has('adsbdb:routes'));
  assert.ok(blockedIds.has('google:streetview'));
  assert.ok(blockedIds.has('google:places'));
  assert.ok(blockedIds.has('iss-telemetry'));

  for (const entry of STREAM_REGISTRY_SEED) {
    assert.equal(entry.retention_days, 0, `${entry.stream_id} must be permanent (retention_days=0)`);
  }
});

test('computeH3Res5 and monthPartitionBounds produce valid deterministic values', () => {
  const cell = computeH3Res5(37.7749, -122.4194);
  assert.equal(typeof cell, 'string');
  assert.ok(cell.length > 5);
  assert.equal(computeH3Res5(999, 0), null);

  const bounds = monthPartitionBounds('2026-12-09T12:00:00Z');
  assert.equal(bounds.suffix, '2026_12');
  assert.equal(bounds.start, '2026-12-01T00:00:00.000Z');
  assert.equal(bounds.end, '2027-01-01T00:00:00.000Z');
});

test(
  'streamStore end-to-end persistence, partitioning, license guard, and AIS rehydration on real PostgreSQL',
  { skip: !PG_URL ? 'Set DATABASE_URL or ARENA_TEST_POSTGRES_URL to run real Postgres tests' : false },
  async () => {
    const testSchema = 'test_streams_' + randomBytes(4).toString('hex');
    const store = createStreamStore({ url: PG_URL, schema: testSchema });

    try {
      await store.prepare();
      await store.ready();

      // 1. License/ToS enforcement: blocked streams must be rejected
      await assert.rejects(
        store.writeSnapshot('news:worldnewsapi', { fetchedAt: new Date().toISOString(), items: [] }),
        /blocked from persistence/,
      );
      await assert.rejects(
        store.writeTelemetryBatch('iss-telemetry', { entities: [{ entityId: 'iss', lat: 0, lon: 0 }] }),
        /blocked from persistence/,
      );

      // 2. Snapshot + entity upsert + permanent observation history
      const t1 = '2026-12-09T10:00:00.000Z';
      const t2 = '2026-12-09T10:05:00.000Z';
      const w1 = await store.writeSnapshot('tickers:crypto', {
        fetchedAt: t1,
        items: [
          { id: 'BTC', label: 'BTC/USD', value: '$100,000.00', change: 1.5, source: 'Kraken' },
        ],
      });
      assert.equal(w1.skipped, false);
      assert.equal(w1.changedEntities, 1);

      // Same content at later fetchedAt -> no duplicate observation
      const w2 = await store.writeSnapshot('tickers:crypto', {
        fetchedAt: '2026-12-09T10:01:00.000Z',
        items: [
          { id: 'BTC', label: 'BTC/USD', value: '$100,000.00', change: 1.5, source: 'Kraken' },
        ],
      });
      assert.equal(w2.changedEntities, 0);

      // Changed price -> appends second observation to permanent history
      const w3 = await store.writeSnapshot('tickers:crypto', {
        fetchedAt: t2,
        items: [
          { id: 'BTC', label: 'BTC/USD', value: '$101,250.00', change: 2.7, source: 'Kraken' },
        ],
      });
      assert.equal(w3.changedEntities, 1);

      const snap = await store.readSnapshot('tickers:crypto');
      assert.equal(snap.items[0].value, '$101,250.00');

      const entity = await store.readEntity('tickers:crypto', 'BTC');
      assert.equal(entity.item.value, '$101,250.00');

      const history = await store.queryHistory({
        streamId: 'tickers:crypto',
        entityId: 'BTC',
      });
      assert.equal(history.length, 2);
      assert.equal(history[0].payload.value, '$101,250.00');
      assert.equal(history[1].payload.value, '$100,000.00');

      // 3. Telemetry sink: AIS vessel tap + flush + spatial query + cold-start rehydration
      const sink = createTelemetrySink(store, {
        aisFlushIntervalMs: 0,
        openSkyArchiveSec: 60,
      });
      const nowIso = new Date().toISOString();
      sink.tapAisVessel({
        mmsi: '367123456',
        name: 'EVER GIVEN',
        type: 'Cargo',
        lat: 37.8,
        lon: -122.4,
        speed: 14.2,
        course: 270,
        heading: 268,
        last_position_UTC: nowIso,
        last_position_epoch: Math.floor(Date.now() / 1000),
      });

      // OpenSky snapshot tap
      sink.tapOpenSkySnapshot(
        JSON.stringify({
          time: Math.floor(Date.now() / 1000),
          states: [
            ['a1b2c3', 'UAL123 ', 'United States', Math.floor(Date.now() / 1000), null, -122.38, 37.62, 10500, false, 230, 90, 0, null, 10800, '1200', false, 0, 3],
          ],
        }),
        Date.now(),
      );

      await sink.flushAll();
      await sink.close();

      // Spatial bbox query on AIS vessels
      const vessels = await store.queryEntities({
        streamId: 'ais-vessels',
        bbox: [-123, 37, -122, 38],
      });
      assert.equal(vessels.length, 1);
      assert.equal(vessels[0].entityId, '367123456');
      assert.ok(vessels[0].h3);

      // AI-training filter excludes inaturalist (ai_training_ok=false)
      await store.writeTelemetryBatch('inaturalist', {
        entities: [{ entityId: 'obs1', lat: 37.8, lon: -122.4, title: 'Orca' }],
      });
      const aiFiltered = await store.queryEntities({
        streamId: 'inaturalist',
        aiTrainingOnly: true,
      });
      assert.equal(aiFiltered.length, 0);

      // Cold-start AIS rehydration round-trip
      const restored = await store.rehydrateRecentEntities('ais-vessels', { maxAgeMs: 30 * 60_000 });
      const count = hydrateAisVessels(restored);
      assert.equal(count, 1);
      const liveRows = aisStreamRows(10);
      assert.equal(liveRows.length, 1);
      assert.equal(liveRows[0].mmsi, '367123456');

      // 4. Health & storage stats
      const health = await store.health();
      const cryptoHealth = health.find((h) => h.streamId === 'tickers:crypto');
      assert.equal(cryptoHealth.retentionDays, 0);
      assert.ok(cryptoHealth.lastSuccess);

      const stats = await store.storageStats();
      assert.equal(stats.schema, testSchema);
      assert.ok(stats.observationPartitions >= 4);
      assert.ok(stats.totalBytes > 0);
    } finally {
      await store.sql.unsafe(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`).catch(() => {});
      await store.close();
    }
  },
);
