import { createServer } from 'node:http';
import { createArenaHandler } from '../providers/arena.js';
import { globeRoutes } from './globeRoutes.js';
import { projections } from './projections.js';
import { createTelemetrySink } from './streams/telemetrySink.js';
import { buildScheduledCollectors } from './streams/collectors.js';
import {
  hydrateAisVessels,
  setAisVesselObserver,
} from '../providers/vessels/ais-store.js';
import { setOpenSkySnapshotObserver } from '../providers/aircraft/opensky.js';

const db = process.env.DATABASE_URL ? projections() : undefined;
const telemetryEnabled =
  Boolean(db) && process.env.ARENA_STREAMS_PERSIST_TELEMETRY !== '0';
const telemetrySink = telemetryEnabled ? createTelemetrySink(db.store) : null;

if (telemetrySink) {
  setAisVesselObserver(telemetrySink.tapAisVessel);
  setOpenSkySnapshotObserver(telemetrySink.tapOpenSkySnapshot);
  void telemetrySink
    .rehydrateAisVessels(hydrateAisVessels)
    .then((count) => {
      if (count > 0) {
        console.info(`[arena:api] rehydrated ${count} AIS vessels from PostgreSQL`);
      }
    })
    .catch(() => {});
}

// Background legal stream archiver: periodically polls legally-cacheable
// Tier A + Tier B streams (enforced by arena_streams.stream_registry) and
// writes timestamped snapshots + entity observations for time-travel replay.
const workerAbort = new AbortController();
let workerTimer = null;
if (db && process.env.ARENA_STREAMS_WORKER !== '0') {
  const collectors = buildScheduledCollectors();
  const nextEligibleAt = new Map();
  const inFlight = new Set();
  const maxConcurrency = Math.max(
    1,
    Math.min(Number(process.env.ARENA_WORKER_CONCURRENCY || 3), 8),
  );
  let lastPartitionCheck = 0;

  const runCollector = async (streamId, spec) => {
    inFlight.add(streamId);
    try {
      const lockRows = await db.store.sql`
        SELECT pg_try_advisory_lock(hashtext(${'arena_worker:' + streamId})) AS acquired
      `;
      if (!lockRows[0]?.acquired) {
        nextEligibleAt.set(streamId, Date.now() + 30_000);
        return;
      }
      try {
        const batches = await spec.collect();
        for (const batch of batches) {
          await db.store.writeSnapshot(streamId, batch.result, {
            snapshotKey: batch.snapshotKey || 'default',
            entities: batch.entities ?? null,
            recordObservations: batch.recordObservations ?? true,
          });
        }
        const jitterMs = Math.floor(Math.random() * 5_000);
        nextEligibleAt.set(streamId, Date.now() + spec.intervalSec * 1000 + jitterMs);
      } finally {
        await db.store.sql`
          SELECT pg_advisory_unlock(hashtext(${'arena_worker:' + streamId}))
        `.catch(() => {});
      }
    } catch (err) {
      const message = err?.message || 'Feed unavailable';
      await db.store.recordFailure(streamId, message).catch(() => {});
      const backoffMs = Math.max(err?.retryAfter || 0, 120_000);
      nextEligibleAt.set(streamId, Date.now() + backoffMs);
    } finally {
      inFlight.delete(streamId);
    }
  };

  const tick = async () => {
    if (workerAbort.signal.aborted) return;
    try {
      await db.store.prepare();
      if (Date.now() - lastPartitionCheck > 6 * 3_600_000) {
        await db.store.ensureUpcomingPartitions(2);
        lastPartitionCheck = Date.now();
      }
      const now = Date.now();
      const pending = [];
      for (const [streamId, spec] of collectors) {
        if (inFlight.has(streamId)) continue;
        if (now < (nextEligibleAt.get(streamId) || 0)) continue;
        if (inFlight.size + pending.length >= maxConcurrency) break;
        pending.push(runCollector(streamId, spec));
      }
      if (pending.length) await Promise.allSettled(pending);
    } catch {
      /* fail-soft: API stays up even if a background poll fails */
    }
  };

  workerTimer = setInterval(() => void tick(), 15_000);
  workerTimer.unref?.();
  setTimeout(() => void tick(), 5_000).unref?.();
}

const handle = createArenaHandler({ db, telemetrySink });
const server = createServer((req, res) => {
  const missing = () => {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"error":"not_found"}');
  };
  const route = req.url.startsWith('/api/v1/') ? handle : globe;
  route(req, res, missing).catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});
const globe = globeRoutes(server);
server.listen(Number(process.env.ARENA_PORT || 4180), '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () =>
    server.close(() => {
      workerAbort.abort();
      if (workerTimer) clearInterval(workerTimer);
      setAisVesselObserver(null);
      setOpenSkySnapshotObserver(null);
      Promise.allSettled([
        telemetrySink?.close(),
        handle.close(),
        db?.close(),
      ]);
    }),
  );
