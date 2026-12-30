import { normalizeEarthquakeSnapshot } from '../layers/earthquakes/records.js';

export const monthlyQuakes = {
  id: 'usgs-month',
  name: 'USGS M4.5+ · 30 days',
  playerConfig: {
    renderStyle: 'dot',
    accentColor: '#ffb347',
    persistence: 'window',
    windowDurationMs: 7 * 86400000,
    cameraBehavior: 'none',
    popEffect: 'none',
  },
};

export function monthlyItems(payload) {
  const rows = normalizeEarthquakeSnapshot(payload);
  if (!rows) throw new Error('Invalid USGS snapshot');
  return rows
    .filter(row => row.mag >= 4.5 && row.time > 0 && Number.isFinite(new Date(row.time).getTime()))
    .sort((a, b) => a.time - b.time)
    .map(({ stableId, lon, lat, mag, place, time, depthKm, usgsId }) => ({
      id: stableId,
      timestamp: new Date(time).toISOString(),
      timestampMs: time,
      endTimestampMs: null,
      placeName: place || undefined,
      geometry: { type: 'Point', coordinates: [lon, lat] },
      title: 'M' + mag + ' · ' + (place || 'Earthquake'),
      caption: 'Depth ' + (depthKm == null ? 'unknown' : depthKm + ' km'),
      properties: {
        magnitude: mag,
        depthKm,
        eventUrl: usgsId
          ? 'https://earthquake.usgs.gov/earthquakes/eventpage/' + encodeURIComponent(usgsId)
          : null,
      },
    }));
}

export async function fetchMonthlyQuakes(signal) {
  const response = await fetch(
    'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_month.geojson',
    { signal, credentials: 'omit' },
  );
  if (!response.ok) throw new Error('USGS HTTP ' + response.status);
  return monthlyItems(await response.json());
}
