import { openSkyProxy } from '../providers/aircraft/opensky.js';
import { celestrakProxy } from '../providers/space/celestrak.js';
import { aisLiveProxy } from '../providers/vessels/ais-live.js';
import { weatherProxy } from '../providers/weather.js';
import { cycloneProxy } from '../providers/cyclones.js';
import { firePerimetersProxy } from '../providers/firePerimeters.js';

// Install only the named read-only providers on the public API process.
export function globeRoutes(httpServer) {
  const routes = new Map();
  const middlewares = { use: (prefix, handler) => routes.set(prefix, handler) };
  for (const plugin of [
    openSkyProxy(),
    celestrakProxy(),
    aisLiveProxy(),
    weatherProxy(),
    cycloneProxy(),
    firePerimetersProxy(),
  ])
    plugin.configurePreviewServer({ middlewares, httpServer });
  return async (req, res, missing) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    for (const [prefix, handler] of routes) {
      if (path !== prefix && !path.startsWith(prefix + '/')) continue;
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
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
