import { createServer } from 'node:http';
import { createArenaHandler } from '../providers/arena.js';
import { globeRoutes } from './globeRoutes.js';
import { projections } from './projections.js';
import { createTelemetrySink } from './streams/telemetrySink.js';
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
      setAisVesselObserver(null);
      setOpenSkySnapshotObserver(null);
      Promise.allSettled([
        telemetrySink?.close(),
        handle.close(),
        db?.close(),
      ]);
    }),
  );
