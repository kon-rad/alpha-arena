import test from 'node:test';
import assert from 'node:assert/strict';
import { createWriteBuffer, haversineMeters } from './writeBuffer.js';

test('haversineMeters computes accurate short and medium distances', () => {
  assert.equal(haversineMeters(0, 0, 0, 0), 0);
  const d = haversineMeters(37.7749, -122.4194, 37.7759, -122.4194);
  assert.ok(d > 105 && d < 118, `expected ~111m, got ${d}`);
});

test('writeBuffer coalesces entity updates and thins observations by time and distance', async () => {
  const flushed = [];
  const buf = createWriteBuffer({
    streamId: 'ais-vessels',
    flushBatch: async (batch) => {
      flushed.push(batch);
    },
    flushIntervalMs: 0,
    minIntervalMs: 60_000,
    minMoveMeters: 100,
  });

  const t0 = Date.UTC(2026, 11, 9, 12, 0, 0);
  // First fix: records observation
  assert.equal(
    buf.push({ entityId: '367000001', observedAt: new Date(t0), lat: 37.7749, lon: -122.4194 }),
    true,
  );
  // 10s later, <20m move: entity coalesced, observation thinned out
  assert.equal(
    buf.push({ entityId: '367000001', observedAt: new Date(t0 + 10_000), lat: 37.775, lon: -122.4194 }),
    false,
  );
  // 15s later, >200m move: records observation
  assert.equal(
    buf.push({ entityId: '367000001', observedAt: new Date(t0 + 15_000), lat: 37.777, lon: -122.4194 }),
    true,
  );
  // 75s after previous, stationary: records observation by time interval
  assert.equal(
    buf.push({ entityId: '367000001', observedAt: new Date(t0 + 90_000), lat: 37.777, lon: -122.4194 }),
    true,
  );

  await buf.flush();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].entities.length, 1);
  assert.equal(flushed[0].observations.length, 3);
  await buf.close();
});

test('writeBuffer fails soft and bounds memory when flushBatch throws', async () => {
  let attempts = 0;
  const buf = createWriteBuffer({
    streamId: 'ais-vessels',
    flushBatch: async () => {
      attempts++;
      throw new Error('pg_down');
    },
    flushIntervalMs: 0,
    maxEntities: 2,
    maxObservations: 2,
    onError: () => {},
  });

  buf.push({ entityId: '1', lat: 1, lon: 1 });
  buf.push({ entityId: '2', lat: 2, lon: 2 });
  buf.push({ entityId: '3', lat: 3, lon: 3 });

  const statsBefore = buf.stats();
  assert.equal(statsBefore.queuedEntities, 2);
  assert.equal(statsBefore.droppedEntities, 1);
  assert.equal(statsBefore.queuedObservations, 2);
  assert.equal(statsBefore.droppedObservations, 1);

  const res = await buf.flush();
  assert.ok(res.error);
  assert.equal(attempts, 1);
  assert.equal(buf.stats().failedFlushes, 1);
  assert.equal(buf.stats().queuedEntities, 2);
  await buf.close();
});
