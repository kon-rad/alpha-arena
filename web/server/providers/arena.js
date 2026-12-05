import { readResponseJsonCapped } from './common/http.js';

const sources = new Map([
  [
    '/api/v1/news/polymarket',
    {
      url: 'https://news.polymarket.com/api/v1/archive?sort=new&limit=10',
      rows: (posts) =>
        posts.map((post) => ({
          id: String(post.id),
          title: post.title,
          date: post.post_date,
          url: 'https://news.polymarket.com/p/' + encodeURIComponent(post.slug),
          valid: Boolean(post.slug && post.id),
        })),
    },
  ],
  [
    '/api/v1/cyber/threats',
    {
      url: 'https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json',
      rows: (catalog) =>
        catalog.vulnerabilities.map((entry) => ({
          id: entry.cveID,
          title: entry.vulnerabilityName,
          date: entry.dateAdded,
          url:
            'https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search=' +
            encodeURIComponent(entry.cveID),
          valid: Boolean(entry.cveID),
        })),
    },
  ],
]);

async function readSource(source) {
  const response = await fetch(source.url, {
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Feed unavailable');
  }
  const rows = source.rows(
    await readResponseJsonCapped(response, 8 * 1024 * 1024),
  );
  const items = rows
    .filter(
      (row) =>
        row.valid &&
        typeof row.title === 'string' &&
        row.title.trim() &&
        Number.isFinite(Date.parse(row.date)),
    )
    .sort(
      (a, b) =>
        Date.parse(b.date) - Date.parse(a.date) || a.id.localeCompare(b.id),
    )
    .slice(0, 10)
    .map(({ id, title, date, url }) => ({ id, title, date, url }));
  if (rows.length && !items.length)
    throw new Error('Unrecognized feed records');
  return { items, fetchedAt: new Date().toISOString() };
}

export function arenaFeedsPlugin() {
  const cache = new Map();
  const pending = new Map();
  const install = (server) => {
    server.middlewares.use(async (req, res, next) => {
      const path = req.url?.split('?')[0];
      const source = sources.get(path);
      if (!source) return next();
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
        return res.end(JSON.stringify({ error: 'method_not_allowed' }));
      }
      let data = cache.get(path);
      let stale = false;
      if (!data || Date.now() - Date.parse(data.fetchedAt) >= 300000) {
        try {
          if (!pending.has(path)) {
            pending.set(
              path,
              readSource(source)
                .then((result) => {
                  cache.set(path, result);
                  return result;
                })
                .finally(() => pending.delete(path)),
            );
          }
          data = await pending.get(path);
        } catch {
          if (!data) {
            res.statusCode = 503;
            return res.end(JSON.stringify({ error: 'source_unavailable' }));
          }
          stale = true;
        }
      }
      res.end(JSON.stringify({ ...data, stale }));
    });
  };
  return {
    name: 'arena-feeds',
    configureServer: install,
    configurePreviewServer: install,
  };
}
