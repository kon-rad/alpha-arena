import { setTimeout as sleep } from 'node:timers/promises';
import { createStreamStore } from './streams/streamStore.js';
import { buildScheduledCollectors } from './streams/collectors.js';

const MAX_CONCURRENCY = Math.max(
  1,
  Math.min(Number(process.env.ARENA_WORKER_CONCURRENCY || 4), 12),
);
const TICK_MS = 5_000;
const PARTITION_CHECK_MS = 6 * 3_600_000;

const store = createStreamStore();
const collectors = buildScheduledCollectors();
const lifetime = new AbortController();
const nextEligibleAt = new Map();
const inFlight = new Set();

let lastPartitionCheck = 0;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => lifetime.abort());
}

async function runCollector(streamId, spec) {
  inFlight.add(streamId);
  try {
    // Distributed lock so multiple worker instances never double-fetch the same stream.
    const lockRows = await store.sql`
      SELECT pg_try_advisory_lock(hashtext(${'arena_worker:' + streamId})) AS acquired
    `;
    if (!lockRows[0]?.acquired) {
      nextEligibleAt.set(streamId, Date.now() + 30_000);
      return;
    }
    try {
      const batches = await spec.collect();
      for (const batch of batches) {
        await store.writeSnapshot(streamId, batch.result, {
          snapshotKey: batch.snapshotKey || 'default',
          entities: batch.entities ?? null,
          recordObservations: batch.recordObservations ?? true,
        });
      }
      const jitterMs = Math.floor(Math.random() * 5_000);
      nextEligibleAt.set(streamId, Date.now() + spec.intervalSec * 1000 + jitterMs);
    } finally {
      await store.sql`
        SELECT pg_advisory_unlock(hashtext(${'arena_worker:' + streamId}))
      `.catch(() => {});
    }
  } catch (err) {
    const message = err?.message || 'Feed unavailable';
    await store.recordFailure(streamId, message).catch(() => {
      console.error('Stream storage unavailable');
    });
    const backoffMs = Math.max(err?.retryAfter || 0, 60_000);
    nextEligibleAt.set(streamId, Date.now() + backoffMs);
    console.error(`[worker] stream unavailable (${streamId}):`, message);
  } finally {
    inFlight.delete(streamId);
  }
}

try {
  while (!lifetime.signal.aborted) {
    try {
      await store.prepare();
      if (Date.now() - lastPartitionCheck > PARTITION_CHECK_MS) {
        await store.ensureUpcomingPartitions(2);
        lastPartitionCheck = Date.now();
      }
    } catch {
      console.error('Stream storage unavailable');
      await sleep(10_000, undefined, { signal: lifetime.signal }).catch(() => {});
      continue;
    }

    const now = Date.now();
    const pending = [];
    for (const [streamId, spec] of collectors) {
      if (lifetime.signal.aborted) break;
      if (inFlight.has(streamId)) continue;
      if (now < (nextEligibleAt.get(streamId) || 0)) continue;
      if (inFlight.size + pending.length >= MAX_CONCURRENCY) break;
      pending.push(runCollector(streamId, spec));
    }

    if (pending.length) {
      await Promise.allSettled(pending);
    }

    await sleep(TICK_MS, undefined, { signal: lifetime.signal }).catch(() => {});
  }
} finally {
  await store.close();
}
