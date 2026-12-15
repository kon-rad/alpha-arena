import { USGS_EARTHQUAKE_URL } from '../../../src/layers/earthquakes/source.js';
import { normalizeEarthquakeSnapshot } from '../../../src/layers/earthquakes/records.js';

export const earthquakes = {
  url: USGS_EARTHQUAKE_URL,
  rows(data) {
    const events = normalizeEarthquakeSnapshot(data);
    const generated = data?.metadata?.generated;
    if (!events || !Number.isSafeInteger(generated))
      throw Error('Invalid earthquake snapshot');
    return {
      watermark: new Date(generated).toISOString(),
      items: events
        .map((e) => ({
          id: e.stableId,
          domain: 'seismic',
          source: 'USGS',
          title: e.place,
          latitude: e.lat,
          longitude: e.lon,
          magnitude: e.mag,
          depthKm: e.depthKm,
          observedAt: e.time === null ? null : new Date(e.time).toISOString(),
          url: e.usgsId
            ? 'https://earthquake.usgs.gov/earthquakes/eventpage/' +
              encodeURIComponent(e.usgsId)
            : null,
        }))
        .sort(
          (a, b) =>
            String(b.observedAt).localeCompare(String(a.observedAt)) ||
            a.id.localeCompare(b.id),
        ),
    };
  },
};
export function geographicPage(snapshot, params) {
  const invalid = () => {
    throw Object.assign(Error('Invalid geographic query'), { status: 400 });
  };
  const limit = Number(params.get('limit') || 25);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
  let items = snapshot.items;
  if (params.has('domain'))
    items = items.filter((row) => row.domain === params.get('domain'));
  if (params.has('bbox')) {
    const parts = params.get('bbox').split(',');
    if (
      parts.length !== 4 ||
      parts.some((s) => !s.trim() || !Number.isFinite(Number(s)))
    )
      invalid();
    const [west, south, east, north] = parts.map(Number);
    if (
      Math.abs(west) > 180 ||
      Math.abs(east) > 180 ||
      south < -90 ||
      north > 90 ||
      south > north
    )
      invalid();
    items = items.filter(
      ({ latitude, longitude }) =>
        latitude >= south &&
        latitude <= north &&
        (west <= east
          ? longitude >= west && longitude <= east
          : longitude >= west || longitude <= east),
    );
  }
  let start = 0;
  if (params.has('cursor')) {
    let cursor;
    try {
      cursor = JSON.parse(
        Buffer.from(params.get('cursor'), 'base64url').toString(),
      );
    } catch {
      invalid();
    }
    if (
      !Array.isArray(cursor) ||
      cursor.length !== 2 ||
      typeof cursor[1] !== 'string'
    )
      invalid();
    if (cursor[0] !== snapshot.watermark)
      throw Object.assign(Error('Snapshot changed'), { status: 409 });
    const last = items.findIndex((row) => row.id === cursor[1]);
    if (last < 0) invalid();
    start = last + 1;
  }
  const page = items.slice(start, start + limit);
  return {
    ...snapshot,
    items: page,
    serverTime: new Date().toISOString(),
    nextCursor:
      start + page.length < items.length
        ? Buffer.from(
            JSON.stringify([snapshot.watermark, page.at(-1).id]),
          ).toString('base64url')
        : null,
  };
}
