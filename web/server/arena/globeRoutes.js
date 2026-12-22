import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openSkyProxy } from '../providers/aircraft/opensky.js';
import { adsbLolProxy } from '../providers/aircraft/adsb-lol.js';
import { adsbdbProxy } from '../providers/aircraft/enrichment.js';
import { celestrakProxy, rocketLaunchesProxy } from '../providers/space.js';
import { issTelemetryProxy } from '../providers/space/issTelemetry.js';
import { aisLiveProxy } from '../providers/vessels/ais-live.js';
import { weatherProxy } from '../providers/weather.js';
import { cycloneProxy } from '../providers/cyclones.js';
import { firePerimetersProxy } from '../providers/firePerimeters.js';
import { windProxy } from '../providers/wind.js';
import { firmsProxy } from '../providers/firms.js';
import { openAqProxy } from '../providers/openAq.js';
import { airQualityFieldProxy } from '../providers/airQualityField.js';
import { airQualityModelProxy } from '../providers/regional/air-quality-model.js';
import { weatherEffectsProxy } from '../providers/regional/weather-effects.js';
import { regionalBriefProxy } from '../providers/regional/briefing.js';
import { geocodeProxy, NOMINATIM_CACHE_DIR } from '../providers/regional/place.js';
import { tomtomProxy } from '../providers/traffic.js';
import { mapillaryProxy } from '../providers/mapillary.js';
import { gnssIntegrityProxy } from '../providers/gnssIntegrity.js';
import { shipwrecksProxy } from '../providers/shipwrecks.js';
import { droneAirspaceProxy } from '../providers/droneAirspace.js';
import { militaryInstallationsProxy } from '../providers/military-installations.js';
import { overpassProxy } from '../providers/overpass.js';
import { gbfsProxy } from '../providers/gbfs.js';
import { transitProxy } from '../providers/transit.js';
import { railProxy } from '../providers/rail.js';
import { radioBrowserProxy } from '../providers/radio.js';
import { inaturalistProxy } from '../providers/inaturalist/observations.js';
import { acartiaProxy } from '../providers/acartia.js';
import { newsProxy } from '../providers/news.js';
import { libraryProxy } from '../providers/library.js';
import { terrainHeightsProxy } from '../providers/terrain.js';
import { cctvProxy } from '../providers/cctv.js';
import { defaultSourceRoot } from '../providers/common/source-root.js';
import { layerCountsEndpoint } from '../providers/common/layerCounts.js';

function resolvePublicSourceRoot() {
  const releaseSite = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'site',
  );
  return existsSync(releaseSite) ? releaseSite : defaultSourceRoot;
}

// Install all read-only data providers on the public API process.
// Keyless public providers work immediately; key-gated providers (FIRMS, OpenAQ,
// TomTom, Mapillary, Pelyr) activate automatically when their env var is set.
export function globeRoutes(httpServer) {
  const routes = new Map();
  const middlewares = { use: (prefix, handler) => routes.set(prefix, handler) };
  const countReaders = {};
  function withCount(layerId, provider) {
    if (provider?.api?.readLayerCount) {
      countReaders[layerId] = {
        read: provider.api.readLayerCount,
        warm: undefined,
      };
    }
    return provider;
  }

  const plugins = [
    withCount('flights', openSkyProxy()),
    adsbLolProxy(),
    adsbdbProxy(),
    gnssIntegrityProxy(),
    withCount('satellites', celestrakProxy()),
    rocketLaunchesProxy(),
    issTelemetryProxy(),
    withCount('ais-live-vessels', aisLiveProxy()),
    shipwrecksProxy(),
    weatherProxy(),
    cycloneProxy(),
    firePerimetersProxy(),
    withCount('local-firms', firmsProxy()),
    windProxy(),
    weatherEffectsProxy(),
    airQualityModelProxy(),
    airQualityFieldProxy(),
    openAqProxy(),
    regionalBriefProxy(),
    geocodeProxy({ storageDir: NOMINATIM_CACHE_DIR }),
    overpassProxy(),
    militaryInstallationsProxy(),
    droneAirspaceProxy(),
    gbfsProxy(),
    transitProxy(),
    railProxy(),
    radioBrowserProxy(),
    inaturalistProxy(),
    acartiaProxy(),
    newsProxy(),
    libraryProxy(),
    terrainHeightsProxy(),
    tomtomProxy(),
    mapillaryProxy(),
    withCount('cctv', cctvProxy({ sourceRoot: resolvePublicSourceRoot() })),
    layerCountsEndpoint(countReaders),
  ];

  for (const plugin of plugins) {
    if (typeof plugin?.configurePreviewServer === 'function') {
      plugin.configurePreviewServer({ middlewares, httpServer });
    } else if (typeof plugin?.configureServer === 'function') {
      plugin.configureServer({ middlewares, httpServer });
    }
  }

  return async (req, res, missing) => {
    const reqPath = new URL(req.url, 'http://localhost').pathname;
    for (const [prefix, handler] of routes) {
      if (reqPath !== prefix && !reqPath.startsWith(prefix + '/')) continue;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        res.end();
        return;
      }
      const suffix = req.url.slice(prefix.length);
      req.url = suffix.startsWith('/') ? suffix : '/' + suffix;
      await handler(req, res, missing);
      return;
    }
    missing();
  };
}
