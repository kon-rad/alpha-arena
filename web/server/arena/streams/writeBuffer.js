/**
 * Bounded, fail-soft async write-behind buffer for high-frequency telemetry
 * streams (AIS vessels, OpenSky aircraft, GNSS integrity, etc.).
 *
 * - Coalesces latest entity state per `entityId` between flushes.
 * - Thins append-only observations by minimum elapsed time and/or movement distance.
 * - Never blocks callers and caps RAM usage if PostgreSQL is temporarily unavailable.
 */

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(lat1, lon1, lat2, lon2) {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return Infinity;
  }
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function createWriteBuffer({
  streamId,
  flushBatch,
  flushIntervalMs = 5_000,
  maxEntities = 10_000,
  maxObservations = 25_000,
  minIntervalMs = 60_000,
  minMoveMeters = 100,
  maxThinnedState = 100_000,
  onError = (err) => console.error(`[streams:${streamId}] flush failed:`, err?.message || err),
} = {}) {
  if (!streamId) throw new TypeError('streamId is required');
  if (typeof flushBatch !== 'function') throw new TypeError('flushBatch function is required');

  /** @type {Map<string, object>} */
  const dirtyEntities = new Map();
  /** @type {Array<object>} */
  const pendingObservations = [];
  /** @type {Map<string, { atMs: number, lat: number | null, lon: number | null }>} */
  const lastRecorded = new Map();

  let timer = null;
  let flushing = null;
  let closed = false;
  let droppedEntities = 0;
  let droppedObservations = 0;
  let flushedEntities = 0;
  let flushedObservations = 0;
  let failedFlushes = 0;

  function scheduleFlush() {
    if (closed || timer || flushIntervalMs <= 0) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, flushIntervalMs);
    timer.unref?.();
  }

  function shouldRecordObservation(entityId, observedAtMs, lat, lon, forceObservation) {
    if (forceObservation) return true;
    const prev = lastRecorded.get(entityId);
    if (!prev) return true;
    const elapsed = observedAtMs - prev.atMs;
    if (elapsed >= minIntervalMs) return true;
    if (
      minMoveMeters > 0 &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      Number.isFinite(prev.lat) &&
      Number.isFinite(prev.lon) &&
      haversineMeters(prev.lat, prev.lon, lat, lon) >= minMoveMeters
    ) {
      return true;
    }
    return false;
  }

  function recordThinningState(entityId, observedAtMs, lat, lon) {
    lastRecorded.delete(entityId);
    lastRecorded.set(entityId, {
      atMs: observedAtMs,
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
    });
    if (lastRecorded.size > maxThinnedState) {
      lastRecorded.delete(lastRecorded.keys().next().value);
    }
  }

  /**
   * Enqueue an entity update and optional thinned observation.
   * Non-blocking and synchronous.
   */
  function push(entity, { metrics = null, payload = null, forceObservation = false, recordObservation = true } = {}) {
    if (closed || !entity?.entityId) return false;
    const id = String(entity.entityId);
    const observedAtMs =
      entity.observedAt instanceof Date
        ? entity.observedAt.getTime()
        : Number.isFinite(Date.parse(entity.observedAt))
          ? Date.parse(entity.observedAt)
          : Date.now();
    const observedIso = new Date(observedAtMs).toISOString();

    if (dirtyEntities.has(id)) {
      dirtyEntities.delete(id);
    } else if (dirtyEntities.size >= maxEntities) {
      dirtyEntities.delete(dirtyEntities.keys().next().value);
      droppedEntities++;
    }
    dirtyEntities.set(id, {
      ...entity,
      entityId: id,
      observedAt: observedIso,
    });

    let queuedObs = false;
    if (
      recordObservation &&
      shouldRecordObservation(id, observedAtMs, entity.lat, entity.lon, forceObservation)
    ) {
      recordThinningState(id, observedAtMs, entity.lat, entity.lon);
      if (pendingObservations.length >= maxObservations) {
        pendingObservations.shift();
        droppedObservations++;
      }
      pendingObservations.push({
        observedAt: observedIso,
        streamId,
        entityId: id,
        lat: Number.isFinite(entity.lat) ? entity.lat : null,
        lon: Number.isFinite(entity.lon) ? entity.lon : null,
        altitudeM: Number.isFinite(entity.altitudeM) ? entity.altitudeM : null,
        metrics: metrics || {},
        payload,
      });
      queuedObs = true;
    }

    scheduleFlush();
    return queuedObs;
  }

  async function flush() {
    if (flushing) return flushing;
    if (!dirtyEntities.size && !pendingObservations.length) return { entities: 0, observations: 0 };

    const entities = [...dirtyEntities.values()];
    const observations = pendingObservations.splice(0, pendingObservations.length);
    dirtyEntities.clear();

    flushing = (async () => {
      try {
        await flushBatch({ streamId, entities, observations });
        flushedEntities += entities.length;
        flushedObservations += observations.length;
        return { entities: entities.length, observations: observations.length };
      } catch (err) {
        failedFlushes++;
        onError(err);
        // Re-enqueue bounded tail on transient failure so brief hiccups don't lose recent state.
        for (const entity of entities) {
          if (!dirtyEntities.has(entity.entityId) && dirtyEntities.size < maxEntities) {
            dirtyEntities.set(entity.entityId, entity);
          } else if (!dirtyEntities.has(entity.entityId)) {
            droppedEntities++;
          }
        }
        const room = Math.max(0, maxObservations - pendingObservations.length);
        if (observations.length > room) {
          droppedObservations += observations.length - room;
        }
        if (room > 0) {
          pendingObservations.unshift(...observations.slice(-room));
        }
        return { entities: 0, observations: 0, error: err };
      } finally {
        flushing = null;
        if (!closed && (dirtyEntities.size || pendingObservations.length)) {
          scheduleFlush();
        }
      }
    })();

    return flushing;
  }

  async function close() {
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (flushing) await flushing.catch(() => {});
    if (dirtyEntities.size || pendingObservations.length) {
      await flush().catch(() => {});
    }
  }

  function stats() {
    return {
      streamId,
      queuedEntities: dirtyEntities.size,
      queuedObservations: pendingObservations.length,
      flushedEntities,
      flushedObservations,
      droppedEntities,
      droppedObservations,
      failedFlushes,
    };
  }

  return { push, flush, close, stats };
}
