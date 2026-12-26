import { earthquakes, geographicPage } from './arena/geography.js';
import { scoreReader } from './arena/score.js';
import { tickerSources } from './arena/tickers.js';
import { curatedSources } from './arena/curatedSources.js';
import { createAnalystRuntime } from './arena/analystRuntime.js';
import { accounts } from './arena/account.js';
import { createWorldQuestHandler } from './arena/worldQuest.js';
import { createSplatsHandler } from './arena/splats.js';
import { createVisitorTracker } from '../arena/visitors.js';
import { readResponseJsonCapped } from './common/http.js';
import {
  articles,
  advisories,
  github,
  electron,
  ordered,
} from './arena/feeds.js';
import { marketRequest, orderBooks, tagRequest, weatherMarketRequest } from './arena/markets.js';

export async function fetchSource(source) {
  const res = await fetch(source.url, {
    ...source.init,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    const retry = res.headers.get('Retry-After');
    const delay =
      retry &&
      (/^\d+$/.test(retry)
        ? Number(retry) * 1000
        : Date.parse(retry) - Date.now());
    throw Object.assign(Error('Feed unavailable'), {
      status: res.status,
      retryAfter: Number.isFinite(delay) ? Math.max(0, delay) : 0,
    });
  }
  const data = await readResponseJsonCapped(res, 8 * 1024 * 1024);
  return {
    ...source.rows(data),
    fetchedAt: new Date().toISOString(),
    stale: false,
  };
}
function sourceReader() {
  const cache = new Map(),
    pending = new Map(),
    cooldown = new Map();
  return async function read(source) {
    const key = source.url + (source.init?.body || '');
    const last = cache.get(key);
    const host = new URL(source.url).host;
    const ttl =
      source.url.includes('polymarket.com') && source !== articles
        ? 60000
        : 300000;
    if (last && Date.now() - Date.parse(last.fetchedAt) < ttl) return last;
    if (Date.now() < (cooldown.get(host) || 0)) {
      if (last) return { ...last, stale: true };
      throw Error('Provider rate limited');
    }
    if (!pending.has(key)) {
      if (pending.size >= 32) {
        if (last) return { ...last, stale: true };
        throw new Error('Busy');
      }
      pending.set(
        key,
        (async () => {
          try {
            const result = await fetchSource(source);
            cache.delete(key);
            cache.set(key, result);
            if (cache.size > 128) cache.delete(cache.keys().next().value);
            return result;
          } catch (error) {
            if (error.retryAfter)
              cooldown.set(host, Date.now() + error.retryAfter);
            if (last) return { ...last, stale: true };
            throw error;
          } finally {
            pending.delete(key);
          }
        })(),
      );
    }
    return pending.get(key);
  };
}
function venueUpdates(markets) {
  return markets.flatMap((m) =>
    [
      { kind: 'Listing', date: m.createdAt },
      { kind: 'Resolution', date: m.resolvedAt },
    ]
      .filter((e) => e.date && m.url)
      .map((e) => ({
        id: e.kind.toLowerCase() + '-' + m.id,
        type: e.kind,
        title: m.title,
        date: e.date,
        url: m.url,
        source: 'Polymarket',
        marketId: m.id,
        reason: 'Polymarket condition ID',
      })),
  );
}

export const feeds = new Map([
  ['oracle', articles],
  ['usgs', earthquakes],
  ['cisa', advisories],
  ['github', github],
  ['electron', electron],
  ...['open', 'closed'].map((status) => [
    'markets-' + status,
    marketRequest(null, new URLSearchParams({ status })),
  ]),
]);

export function createArenaHandler({ db, telemetrySink = null } = {}) {
  const local = sourceReader();
  const ids = new Map([
    ...[...feeds].map(([id, source]) => [source.url, { id, key: 'default' }]),
    ...[...tickerSources].map(([id, source]) => [
      source.url,
      { id: 'tickers:' + id, key: 'default' },
    ]),
    [tagRequest().url, { id: 'market-tags', key: 'default' }],
    [
      weatherMarketRequest(new URLSearchParams({ category: 'weather', page: '1' })).url,
      { id: 'weather-markets', key: 'weather:1' },
    ],
  ]);
  const health = new Map();
  async function read(source) {
    const entry = ids.get(source.url);
    if (db && entry) {
      try {
        return await db.read(entry.id, entry.key);
      } catch {
        // Warm fallback: if worker has not populated this stream yet, fetch live.
      }
    }
    try {
      const result = await local(source);
      if (entry)
        health.set(entry.id, {
          source: entry.id,
          lastSuccess: result.fetchedAt,
          status: result.stale ? 'stale' : 'healthy',
        });
      return result;
    } catch (e) {
      if (entry && health.has(entry.id)) health.get(entry.id).status = 'stale';
      throw e;
    }
  }
  const account = accounts({
    runtime: createAnalystRuntime({ readSources: curatedSources(read) }),
  });
  const worldQuest = createWorldQuestHandler();
  const splats = createSplatsHandler({
    resolveUser: (req) => account.resolveUser(req).catch(() => null),
  });
  const visitors = createVisitorTracker();
  const score = scoreReader();
  const handler = async (req, res, next) => {
    if (!req.url?.startsWith('/api/v1/')) return next();
    const url = new URL(req.url, 'http://localhost');
    const routePath = url.pathname.slice(8);
    if (routePath === 'visitors/ping' && req.method === 'POST') {
      await visitors.track(req).catch(() => {});
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 204;
      res.end();
      return;
    }
    if (routePath !== 'health/live' && routePath !== 'health/ready') {
      visitors.track(req).catch(() => {});
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    const send = (status, data) => {
      res.statusCode = status;
      res.end(JSON.stringify(data));
    };
    if (await account(req, res, url.pathname.slice(8), send)) return;
    if (await worldQuest(req, res, url.pathname.slice(8), send)) return;
    if (await splats(req, res, url.pathname.slice(8), send)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(405, { error: 'method_not_allowed' });
    }
    const missing = () => send(404, { error: 'not_found' });
    const params = url.searchParams;
    const path = url.pathname.slice(8);
    try {
      const agentData = /^agent\/data\/([a-z0-9-]+)$/.exec(path);
      if (agentData && req.method === 'GET') {
        if (!(await account.authenticatedAgent(req))) return send(401, { error: 'agent_api_key_required' });
        const source = feeds.get(agentData[1]) || tickerSources.get(agentData[1]);
        if (!source) return send(404, { error: 'unknown_aggregate_source', available: [...feeds.keys(), ...tickerSources.keys()] });
        return send(200, await read(source));
      }
      if (path.startsWith('tickers/')) {
        const source = tickerSources.get(path.slice(8));
        return source ? send(200, await read(source)) : missing();
      }
      if (path === 'health/live') return send(200, { status: 'live' });
      if (path === 'health/ready') {
        await account.ready();
        await db?.ready();
        return send(200, { status: 'ready' });
      }
      if (path === 'feeds/status') {
        const items = db
          ? await db.health()
          : [...feeds.keys()].map((source) => {
              const row = health.get(source);
              return row
                ? {
                    ...row,
                    status:
                      Date.now() - Date.parse(row.lastSuccess) > 600000
                        ? 'stale'
                        : row.status,
                  }
                : { source, status: 'unavailable', lastSuccess: null };
            });
        return send(200, { items });
      }
      if (path === 'streams/status') {
        if (!db?.allHealth) return send(503, { error: 'stream_storage_unavailable' });
        return send(200, {
          items: await db.allHealth(),
          telemetryBuffers: telemetrySink ? telemetrySink.stats() : null,
        });
      }
      if (path === 'streams/stats') {
        if (!db?.storageStats) return send(503, { error: 'stream_storage_unavailable' });
        return send(200, await db.storageStats());
      }
      const streamEntitiesMatch = /^streams\/([a-z0-9:_-]+)\/entities$/.exec(path);
      if (streamEntitiesMatch) {
        if (!db?.queryEntities) return send(503, { error: 'stream_storage_unavailable' });
        const streamId = streamEntitiesMatch[1];
        let bbox = null;
        if (params.has('bbox')) {
          const parts = params.get('bbox').split(',').map(Number);
          if (
            parts.length !== 4 ||
            parts.some((n) => !Number.isFinite(n)) ||
            Math.abs(parts[0]) > 180 ||
            Math.abs(parts[2]) > 180 ||
            parts[1] < -90 ||
            parts[3] > 90 ||
            parts[1] > parts[3]
          ) {
            return send(400, { error: 'invalid_bbox' });
          }
          bbox = parts;
        }
        const items = await db.queryEntities({
          streamId,
          bbox,
          h3: params.get('h3') || null,
          since: params.get('since') || null,
          limit: Number(params.get('limit') || 100),
          aiTrainingOnly: params.get('ai_only') === '1',
          commercialOnly: params.get('commercial_only') === '1',
        });
        return send(200, { streamId, count: items.length, items });
      }
      const streamHistoryMatch = /^streams\/([a-z0-9:_-]+)\/history(?:\/([^/]+))?$/.exec(path);
      if (streamHistoryMatch) {
        if (!db?.queryHistory) return send(503, { error: 'stream_storage_unavailable' });
        const streamId = streamHistoryMatch[1];
        const entityId = streamHistoryMatch[2]
          ? decodeURIComponent(streamHistoryMatch[2])
          : null;
        const items = await db.queryHistory({
          streamId,
          entityId,
          since: params.get('since') || null,
          until: params.get('until') || null,
          limit: Number(params.get('limit') || 200),
          aiTrainingOnly: params.get('ai_only') === '1',
          commercialOnly: params.get('commercial_only') === '1',
        });
        return send(200, { streamId, entityId, count: items.length, items });
      }
      if (path === 'globe/snapshot' || path === 'globe/anomalies') {
        const snapshot = await read(earthquakes);
        if (path === 'globe/snapshot')
          return send(200, {
            ...snapshot,
            serverTime: new Date().toISOString(),
          });
        try {
          return send(200, geographicPage(snapshot, params));
        } catch (e) {
          return send(e.status || 503, {
            error:
              e.status === 409
                ? 'snapshot_changed'
                : 'invalid_geographic_query',
          });
        }
      }
      if (path === 'scores/total')
        return send(200, {
          version: 1,
          scope: 'Finalized realized net agent trading profit in USD',
          ...(await score()),
        });
      if (path.startsWith('news/polymarket/')) {
        const id = path.slice('news/polymarket/'.length);
        const match = id.match(/^(listing|resolution)-(0x[0-9a-f]{64})$/);
        const result = await read(
          match ? marketRequest(match[2], new URLSearchParams()) : articles,
        );
        const item = (match ? venueUpdates(result.items) : result.items).find(
          (r) => r.id === id,
        );
        if (!item && db && !match) {
          const archived = await db.record('oracle', id);
          if (archived) return send(200, { ...archived, stale: result.stale });
        }
        return item
          ? send(200, {
              item,
              fetchedAt: result.fetchedAt,
              stale: result.stale,
            })
          : missing();
      }
      if (path === 'market-tags') return send(200, await read(tagRequest()));
      if (path === 'weather-markets') {
        const source = weatherMarketRequest(params);
        if (!source) return send(400, { error: 'invalid_market_request' });
        return send(200, await read(source));
      }
      if (path === 'markets' || path.startsWith('markets/')) {
        const id = path.split('/')[1];
        if (path.includes('/') && (!id || path.split('/').length !== 2))
          return missing();
        const source = marketRequest(id, params);
        if (!source) return send(400, { error: 'invalid_market_request' });
        const result = await read(source);
        if (!id) return send(200, result);
        const item = result.items[0];
        if (!item)
          return result.stale
            ? send(503, { error: 'source_unavailable' })
            : missing();
        const books = orderBooks(item);
        const [news, quotes] = await Promise.all([
          read(articles).catch(() => null),
          books && read(books).catch(() => null),
        ]);
        return send(200, {
          item,
          fetchedAt: result.fetchedAt,
          stale: result.stale,
          books: quotes,
          reporting: news && {
            ...news,
            items: news.items
              .filter(
                (a) =>
                  item.exactMarketLink &&
                  a.links.some(
                    (link) =>
                      link.replace('www.polymarket.com', 'polymarket.com') ===
                      item.url,
                  ),
              )
              .map((a) => ({
                ...a,
                reason: 'Publisher links directly to this market',
              })),
          },
          updates: ordered(venueUpdates([item])),
        });
      }
      if (path === 'news/polymarket' && !params.has('venue'))
        return send(200, await read(articles));
      if (path === 'news/polymarket' && params.has('venue')) {
        const sources = ['open', 'closed'].map((status) =>
          marketRequest(null, new URLSearchParams({ status })),
        );
        const results = await Promise.all(
          sources.map((s) => read(s).catch(() => null)),
        );
        if (results.every((r) => !r)) throw new Error('Unavailable');
        return send(200, {
          items: ordered(results.flatMap((r) => venueUpdates(r?.items || []))),
          stale: results.some((r) => !r || r.stale),
          fetchedAt: results
            .filter(Boolean)
            .map((r) => r.fetchedAt)
            .sort()[0],
        });
      }
      if (path === 'cyber/threats' || path.startsWith('cyber/threats/')) {
        const id = path.slice('cyber/threats/'.length);
        const key =
          params.get('source') || (id.startsWith('GHSA-') ? 'github' : 'cisa');
        if (!['github', 'electron', 'cisa'].includes(key))
          return send(400, { error: 'invalid_source' });
        const source = feeds.get(key);
        const result = await read(source);
        if (id) {
          const item = result.items.find((row) => row.id === id);
          if (item)
            return send(200, {
              item,
              fetchedAt: result.fetchedAt,
              stale: result.stale,
            });
          if (db) {
            const archived = await db.record(key, id);
            if (archived) return send(200, { ...archived, stale: true });
          }
          if (
            key !== 'cisa' &&
            /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(id)
          ) {
            const root = source.url.split('?')[0];
            const direct = await read({
              url: root + '/' + id,
              rows: (row) => source.rows([row]),
            });
            if (direct.items[0]?.id === id)
              return send(200, {
                item: direct.items[0],
                fetchedAt: direct.fetchedAt,
                stale: direct.stale,
              });
          }
          return result.stale
            ? send(503, { error: 'source_unavailable' })
            : missing();
        }
        const page = Number(params.get('page') || 1);
        if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
          return send(400, { error: 'invalid_page' });
        const size = params.has('source') ? 25 : 10;
        const items = result.items.filter(
          (r) =>
            (!params.get('severity') ||
              r.severity.toLowerCase() === params.get('severity')) &&
            (!params.get('since') ||
              (r.dateLabel === 'Published' &&
                r.date.slice(0, 10) >= params.get('since'))),
        );
        return send(200, {
          ...result,
          items: items.slice((page - 1) * size, page * size),
          more: items.length > page * size,
        });
      }
      return missing();
    } catch (error) {
      if (error.status === 404 && path.startsWith('cyber/threats/'))
        return missing();
      return send(503, { error: 'source_unavailable' });
    }
  };
  handler.close = () =>
    Promise.allSettled([
      account.close(),
      worldQuest.close(),
      splats.close(),
      visitors.close(),
    ]);
  return handler;
}

export function arenaFeedsPlugin() {
  const handler = createArenaHandler();
  const install = (server) => {
    server.middlewares.use(handler);
  };
  return {
    name: 'arena-feeds',
    configureServer: install,
    configurePreviewServer: install,
  };
}
