import { articles } from './feeds.js';
import { earthquakes } from './geography.js';
import { marketRequest } from './markets.js';
import { normalizeRegionalWeather } from '../../../src/data/regionalModel.js';

const subscriptions = {
  atlas: {
    query: 'crude oil',
    topic: /\b(oil|brent|crude|natural gas|lng|energy|opec|electricity)\b/i,
  },
  kestrel: {
    query: 'shipping',
    topic: /\b(shipping|freight|cargo|container|ports?|trade flows?)\b/i,
  },
};
const stamp = (value) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? value.slice(0, 48)
    : null;
const title = (value) =>
  typeof value === 'string' ? value.trim().slice(0, 210) : '';
function link(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.href.length < 512
      ? url.href
      : null;
  } catch {
    return null;
  }
}
const finite = (value) => (Number.isFinite(value) ? value : null);

function weatherSource(center) {
  const latitude = Math.round(center.latitude * 10) / 10;
  const longitude = Math.round(center.longitude * 10) / 10;
  const params = new URLSearchParams({
    latitude,
    longitude,
    current: 'temperature_2m,precipitation,cloud_cover,wind_speed_10m',
    timezone: 'UTC',
  });
  const url = 'https://api.open-meteo.com/v1/forecast?' + params;
  return {
    url,
    rows(payload) {
      const w = normalizeRegionalWeather(payload);
      if (!w) throw Error('Weather unavailable');
      return {
        items: [
          {
            kind: 'Modelled current weather',
            url,
            observedAt: w.observedAt,
            latitude: finite(payload.latitude),
            longitude: finite(payload.longitude),
            temperatureC: w.temperatureC,
            precipitationMm: w.precipitationMm,
            windKph: w.windKph,
            cloudCoverPct: w.cloudCoverPct,
          },
        ],
      };
    },
  };
}

function headlines(rows, topic) {
  return rows
    .filter(
      (r) => r?.type === 'Editorial article' && (!topic || topic.test(r.title)),
    )
    .map((r) => ({
      title: title(r.title),
      url: link(r.url),
      publishedAt: stamp(r.date),
    }));
}
function markets(rows, topic) {
  return rows
    .filter((r) => r?.status === 'open' && topic.test(r.title))
    .map((r) => ({
      title: title(r.title),
      url: link(r.url),
      quoteTime: stamp(r.quoteTime),
      outcomes: (Array.isArray(r.outcomes) ? r.outcomes : [])
        .slice(0, 3)
        .map((o) => ({ name: title(o.name), price: finite(o.price) })),
    }));
}
function seismic(rows) {
  return rows
    .filter((r) => r?.domain === 'seismic')
    .map((r) => ({
      title: title(r.title),
      url: link(r.url),
      observedAt: stamp(r.observedAt),
      latitude: finite(r.latitude),
      longitude: finite(r.longitude),
      magnitude: finite(r.magnitude),
      depthKm: finite(r.depthKm),
    }));
}

/** Resolve persona-specific public read models independently within a single wall-clock budget. */
export function curatedSources(read, { budgetMs = 800 } = {}) {
  return async (persona, context, signal) => {
    const spec = Object.hasOwn(subscriptions, persona.id)
      ? subscriptions[persona.id]
      : null;
    const tasks = [
      [
        'The Oracle · editorial',
        articles,
        (rows) => headlines(rows, spec?.topic),
      ],
    ];
    if (spec)
      tasks.push([
        'Polymarket · open market snapshot',
        marketRequest(null, new URLSearchParams({ q: spec.query })),
        (rows) => markets(rows, spec.topic),
      ]);
    if (persona.id === 'mira') {
      tasks.push(['USGS · recent global earthquakes', earthquakes, seismic]);
      if (context.viewportCenter)
        tasks.push([
          'Open-Meteo · modelled weather at rounded viewport center',
          weatherSource(context.viewportCenter),
          (rows) => rows,
        ]);
    }
    return Promise.all(
      tasks.map(async ([source, descriptor, select]) => {
        let timer;
        const unavailable = {
          source,
          url: descriptor.url,
          status: 'unavailable',
          items: [],
        };
        try {
          const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), budgetMs);
          });
          const value = await Promise.race([read(descriptor), timeout]);
          if (!Array.isArray(value?.items) || signal?.aborted)
            return unavailable;
          return {
            source,
            url: descriptor.url,
            status: value.stale ? 'stale' : 'available',
            fetchedAt: stamp(value.fetchedAt),
            items: select(value.items.slice(0, 100))
              .filter((r) => r.url)
              .slice(0, 2),
          };
        } catch {
          return unavailable;
        } finally {
          clearTimeout(timer);
        }
      }),
    );
  };
}
