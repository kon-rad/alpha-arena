import { createWriteBuffer } from './writeBuffer.js';

const DEFAULT_OPENSKY_ARCHIVE_SEC = Math.max(
  60,
  Number(process.env.ARENA_OPENSKY_ARCHIVE_SEC || 300),
);

/**
 * Coordinates fail-soft, write-behind PostgreSQL persistence for high-frequency
 * real-time telemetry streams (`ais-vessels`, `flights:opensky`, `gnss-integrity`).
 */
export function createTelemetrySink(store, {
  aisFlushIntervalMs = 5_000,
  aisMinIntervalMs = 60_000,
  aisMinMoveMeters = 100,
  openSkyArchiveSec = DEFAULT_OPENSKY_ARCHIVE_SEC,
  onError = (streamId, err) =>
    console.error(`[telemetrySink:${streamId}] write failed:`, err?.message || err),
} = {}) {
  if (!store) throw new TypeError('streamStore is required');

  const flushToStore = async ({ streamId, entities, observations }) => {
    await store.writeTelemetryBatch(streamId, { entities, observations });
  };

  const aisBuffer = createWriteBuffer({
    streamId: 'ais-vessels',
    flushBatch: flushToStore,
    flushIntervalMs: aisFlushIntervalMs,
    maxEntities: 20_000,
    maxObservations: 40_000,
    minIntervalMs: aisMinIntervalMs,
    minMoveMeters: aisMinMoveMeters,
    onError: (err) => onError('ais-vessels', err),
  });

  const openSkyBuffer = createWriteBuffer({
    streamId: 'flights:opensky',
    flushBatch: flushToStore,
    flushIntervalMs: 5_000,
    maxEntities: 25_000,
    maxObservations: 30_000,
    minIntervalMs: openSkyArchiveSec * 1000,
    minMoveMeters: 0,
    onError: (err) => onError('flights:opensky', err),
  });

  const gnssBuffer = createWriteBuffer({
    streamId: 'gnss-integrity',
    flushBatch: flushToStore,
    flushIntervalMs: 10_000,
    maxEntities: 5_000,
    maxObservations: 10_000,
    minIntervalMs: 60_000,
    minMoveMeters: 0,
    onError: (err) => onError('gnss-integrity', err),
  });

  let lastOpenSkyArchiveMs = 0;

  /**
   * Pelyr OPEN-AIS licence IDs that explicitly permit caching/archiving under
   * open-data licences:
   * - "100": Fintraffic / digitraffic.fi (CC BY 4.0)
   * - "102": Kystverket (NLOD 2.0)
   * - "104": BarentsWatch / Kystverket (NLOD 2.0)
   * - "10116": Public AIS (open)
   * IDs "0" (NOASSERTION) and "1" (LicenseRef-Pelyr-2.0, non-commercial/no-redistribution
   * on Free plan) are never archived to PostgreSQL.
   */
  const ARCHIVABLE_PELYR_LICENSES = new Set(['100', '102', '104', '10116']);

  /** Tap one live AIS vessel row from `ais-store.js`. Synchronous & non-blocking. */
  function tapAisVessel(row) {
    if (!row?.mmsi) return;
    if (row.license !== undefined && !ARCHIVABLE_PELYR_LICENSES.has(String(row.license))) {
      return;
    }
    const observedAt =
      row.last_position_UTC ||
      (Number.isFinite(row.last_position_epoch)
        ? new Date(row.last_position_epoch * 1000).toISOString()
        : new Date().toISOString());
    aisBuffer.push(
      {
        entityId: String(row.mmsi),
        observedAt,
        lat: row.lat,
        lon: row.lon,
        altitudeM: Number.isFinite(row.altitude) ? row.altitude : null,
        title: row.name || `MMSI ${row.mmsi}`,
        category: row.type || row._kind || 'vessel',
        attributes: {
          mmsi: row.mmsi,
          imo: row.imo || '',
          name: row.name || '',
          type: row.type || '',
          destination: row.destination || '',
          length: row.length ?? null,
          beam: row.beam ?? null,
          speed: row.speed ?? null,
          course: row.course ?? null,
          heading: row.heading ?? null,
          last_position_UTC: observedAt,
          last_position_epoch: row.last_position_epoch ?? null,
          ...(row.virtual ? { virtual: true } : {}),
          ...(Number.isFinite(row.altitude) ? { altitude: row.altitude } : {}),
        },
      },
      {
        metrics: {
          speed: row.speed ?? null,
          course: row.course ?? null,
          heading: row.heading ?? null,
        },
      },
    );
  }

  /**
   * Tap a fresh OpenSky `/states/all` response body from `opensky.js`.
   * Zero additional upstream requests; samples global observations at `openSkyArchiveSec`.
   */
  function tapOpenSkySnapshot(bodyText, sourceEpochMs = Date.now()) {
    if (typeof bodyText !== 'string' || !bodyText) return;
    let parsed;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return;
    }
    const states = Array.isArray(parsed?.states) ? parsed.states : [];
    if (!states.length) return;

    const nowMs = Date.now();
    const recordObservation =
      nowMs - lastOpenSkyArchiveMs >= openSkyArchiveSec * 1000;
    if (recordObservation) lastOpenSkyArchiveMs = nowMs;

    const fallbackIso = new Date(
      Number.isFinite(sourceEpochMs) ? sourceEpochMs : nowMs,
    ).toISOString();

    for (const s of states) {
      if (!Array.isArray(s) || !s[0]) continue;
      const icao24 = String(s[0]).trim().toLowerCase();
      const lon = Number.isFinite(s[5]) ? s[5] : null;
      const lat = Number.isFinite(s[6]) ? s[6] : null;
      if (lat === null || lon === null) continue;
      const callsign = typeof s[1] === 'string' ? s[1].trim() : '';
      const baroAlt = Number.isFinite(s[7]) ? s[7] : null;
      const geoAlt = Number.isFinite(s[13]) ? s[13] : null;
      const velocity = Number.isFinite(s[9]) ? s[9] : null;
      const trueTrack = Number.isFinite(s[10]) ? s[10] : null;
      const verticalRate = Number.isFinite(s[11]) ? s[11] : null;
      const onGround = Boolean(s[8]);
      const observedAt = Number.isFinite(s[3])
        ? new Date(s[3] * 1000).toISOString()
        : fallbackIso;

      openSkyBuffer.push(
        {
          entityId: icao24,
          observedAt,
          lat,
          lon,
          altitudeM: geoAlt ?? baroAlt,
          title: callsign || icao24.toUpperCase(),
          category: s[17] != null ? String(s[17]) : 'aircraft',
          attributes: {
            icao24,
            callsign,
            originCountry: s[2] || '',
            onGround,
            baroAltitudeM: baroAlt,
            geoAltitudeM: geoAlt,
            velocityMs: velocity,
            trueTrackDeg: trueTrack,
            verticalRateMs: verticalRate,
            squawk: s[14] || null,
          },
        },
        {
          recordObservation,
          forceObservation: recordObservation,
          metrics: {
            baroAltitudeM: baroAlt,
            velocityMs: velocity,
            trueTrackDeg: trueTrack,
            onGround,
          },
        },
      );
    }
  }

  /** Tap a GNSS integrity regional snapshot. */
  function tapGnssSnapshot(anchor, aircraft = []) {
    if (!anchor || !Array.isArray(aircraft) || !aircraft.length) return;
    const observedAt = new Date().toISOString();
    for (const ac of aircraft) {
      const id = ac?.hex || ac?.icao24 || ac?.id;
      if (!id) continue;
      gnssBuffer.push(
        {
          entityId: String(id).toLowerCase(),
          observedAt,
          lat: ac.lat,
          lon: ac.lon,
          title: ac.callsign || String(id).toUpperCase(),
          category: ac.degraded ? 'gnss_degraded' : 'gnss_nominal',
          severity: ac.degraded ? 'degraded' : 'normal',
          attributes: ac,
        },
        {
          metrics: {
            nic: ac.nic ?? null,
            nacp: ac.nac_p ?? ac.nacp ?? null,
            degraded: Boolean(ac.degraded),
          },
        },
      );
    }
  }

  /** Load recent active AIS vessels from PostgreSQL on cold start. */
  async function rehydrateAisVessels(hydrateFn, { maxAgeMs = 30 * 60_000 } = {}) {
    if (typeof hydrateFn !== 'function') return 0;
    try {
      const entities = await store.rehydrateRecentEntities('ais-vessels', {
        maxAgeMs,
        limit: 50_000,
      });
      if (!entities.length) return 0;
      return hydrateFn(entities);
    } catch (err) {
      onError('ais-vessels', err);
      return 0;
    }
  }

  async function flushAll() {
    await Promise.allSettled([
      aisBuffer.flush(),
      openSkyBuffer.flush(),
      gnssBuffer.flush(),
    ]);
  }

  async function close() {
    await Promise.allSettled([
      aisBuffer.close(),
      openSkyBuffer.close(),
      gnssBuffer.close(),
    ]);
  }

  function stats() {
    return {
      ais: aisBuffer.stats(),
      opensky: openSkyBuffer.stats(),
      gnss: gnssBuffer.stats(),
    };
  }

  return {
    tapAisVessel,
    tapOpenSkySnapshot,
    tapGnssSnapshot,
    rehydrateAisVessels,
    flushAll,
    close,
    stats,
  };
}
