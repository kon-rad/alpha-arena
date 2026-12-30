import { randomUUID } from 'node:crypto';
import { readResponseJsonCapped } from '../common/http.js';

function check(ok, message = 'Invalid event data') {
  if (!ok) throw Object.assign(Error(message), { status: 400 });
}
function label(value, max = 100) {
  check(
    typeof value === 'string' && value.trim() && value.length <= max,
    'Check title or search terms',
  );
  return value.trim();
}
function location({ lat, lon }) {
  check(
    Number.isFinite(lat) &&
      Math.abs(lat) <= 90 &&
      Number.isFinite(lon) &&
      Math.abs(lon) <= 180,
    'Invalid coordinates',
  );
  return { lat, lon };
}
function link(value) {
  if (!value) return '';
  check(
    typeof value === 'string' && value.length <= 2048 && URL.canParse(value),
    'Invalid link',
  );
  const u = new URL(value);
  check(
    u.protocol === 'https:' && !u.username && !u.password,
    'Use a public HTTPS link',
  );
  return u.href;
}
const intervals = new Map([
  ['*/15 * * * *', 15],
  ['*/30 * * * *', 30],
  ['0 * * * *', 60],
]);
export function layerConfig(input) {
  const { provider, cron } = input;
  check(
    ['news', 'mastodon'].includes(provider) && intervals.has(cron),
    'Unsupported feed or schedule',
  );
  if (provider === 'mastodon')
    check(/^#?[\p{L}\p{N}_]+$/u.test(input.query), 'Use one Mastodon hashtag');
  return {
    provider,
    cron,
    name: label(input.name),
    query: label(input.query),
    ...location(input),
  };
}
async function search({ provider, query }) {
  const url = new URL(
    provider === 'news'
      ? 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=50'
      : 'https://mastodon.social/api/v1/timelines/tag/' +
          encodeURIComponent(query.replace(/^#/, '')) +
          '?limit=40',
  );
  if (provider === 'news') url.searchParams.set('query', query);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('Feed unavailable');
  }
  return readResponseJsonCapped(response, 2 * 1024 * 1024);
}
export function normalizeFeed(config, data) {
  const news = config.provider === 'news';
  const rows = news ? data.hits : data;
  check(Array.isArray(rows));
  return rows.slice(0, 50).flatMap((row) => {
    try {
      const stamp = row.created_at;
      const at = Date.parse(stamp);
      if (!Number.isFinite(at) || !/(Z|[+-]\d\d:\d\d)$/i.test(stamp)) return [];
      const title = (
        news
          ? row.title
          : row.spoiler_text ||
            row.content
              .replace(/<[^>]*>/g, ' ')
              .replace(/&amp;/g, '&')
              .replace(/\s+/g, ' ')
      )
        .trim()
        .slice(0, 300);
      const id = news ? row.objectID : row.id;
      if (!title || !id || (!news && (!row.url || row.visibility !== 'public')))
        return [];
      const url = news
        ? row.url ||
          'https://news.ycombinator.com/item?id=' + encodeURIComponent(id)
        : row.url;
      return [
        {
          id: String(id),
          title,
          at,
          basis: 'published',
          url: link(url),
          ...location(config),
        },
      ];
    } catch {
      return [];
    }
  });
}
function validTime(at) {
  return Number.isSafeInteger(at) && at > 0 && at < 8640000000000000;
}
export function snapshot(
  { name, start, end, events = [], corrections = [] },
  sources,
  preview = false,
) {
  check(
    validTime(start) && validTime(end) && start < end,
    'Choose a valid time range',
  );
  check(
    Array.isArray(events) && events.length <= 100,
    'Maximum 100 manual events',
  );
  check(
    Array.isArray(corrections) && corrections.length <= 500,
    'Too many corrections',
  );
  const times = new Map();
  for (const c of corrections) {
    check(
      c &&
        typeof c.layer === 'string' &&
        typeof c.id === 'string' &&
        validTime(c.at),
      'Invalid occurrence time',
    );
    times.set(c.layer + ':' + c.id, c.at);
  }
  const layers = sources
    .map(({ id, name, items }) => ({
      name,
      ...(preview ? { sourceId: id } : {}),
      items: items
        .map((item) => {
          const at = times.get(id + ':' + item.id);
          return at === undefined
            ? item
            : { ...item, at, basis: 'occurred', publishedAt: item.at };
        })
        .filter((x) => x.at >= start && x.at <= end),
    }))
    .filter((x) => x.items.length);
  const manual = events.map((e) => {
    check(
      e && validTime(e.at) && e.at >= start && e.at <= end,
      'Event outside Story range',
    );
    return {
      id: randomUUID(),
      title: label(e.title, 300),
      at: e.at,
      basis: 'occurred',
      url: link(e.url),
      ...location(e),
    };
  });
  for (const media of [false, true]) {
    const items = manual.filter((x) => Boolean(x.url) === media);
    if (items.length)
      layers.push({ name: media ? 'Linked media' : 'Events', items });
  }
  check(layers.length, 'No events in this time range');
  return { name: label(name), start, end, layers };
}
export function eventStories(sql, fetchFeed = search) {
  let timer;
  async function tick() {
    // Claim a bounded batch atomically. Slots are aligned to the UTC epoch.
    const jobs = await sql`WITH due AS (
 SELECT id, CASE config->>'cron' WHEN '*/15 * * * *' THEN 900 WHEN '*/30 * * * *' THEN 1800 ELSE 3600 END AS seconds
 FROM arena_event_layers WHERE next_run<=now() ORDER BY next_run LIMIT 4 FOR UPDATE SKIP LOCKED)
 UPDATE arena_event_layers l SET next_run=to_timestamp((floor(extract(epoch from now())/seconds)+1)*seconds)
 FROM due WHERE l.id=due.id RETURNING l.id,l.config,l.items,l.next_run`;
    await Promise.all(
      jobs.map(async (job) => {
        try {
          const fresh = normalizeFeed(job.config, await fetchFeed(job.config));
          const items = [
            ...new Map([...job.items, ...fresh].map((x) => [x.id, x])).values(),
          ]
            .sort((a, b) => b.at - a.at)
            .slice(0, 500);
          await sql`UPDATE arena_event_layers SET items=${sql.json(items)},checked_at=now(),failed=false WHERE id=${job.id} AND next_run=${job.next_run}`;
        } catch {
          await sql`UPDATE arena_event_layers SET checked_at=now(),failed=true WHERE id=${job.id} AND next_run=${job.next_run}`;
        }
      }),
    );
  }
  function run() {
    tick().catch(() => console.warn('Event layer polling unavailable'));
  }
  return {
    tick,
    run,
    start() {
      if (!timer) {
        timer = setInterval(run, 15000);
        timer.unref();
        run();
      }
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
    async create(owner, input) {
      const config = layerConfig(input),
        id = randomUUID();
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${owner}))`;
        const [row] =
          await tx`SELECT count(*) AS n FROM arena_event_layers WHERE owner_id=${owner}`;
        check(Number(row.n) < 12, 'Limit of 12 scheduled layers');
        await tx`INSERT INTO arena_event_layers(id,owner_id,config) VALUES(${id},${owner},${tx.json(config)})`;
      });
      return id;
    },
    async list(owner) {
      const layers =
        await sql`SELECT id,config,checked_at,failed,jsonb_array_length(items) AS count FROM arena_event_layers WHERE owner_id=${owner} ORDER BY id`;
      const stories =
        await sql`SELECT id,document->>'name' AS name FROM arena_event_stories WHERE owner_id=${owner} ORDER BY created_at DESC`;
      return { layers, stories };
    },
    async save(owner, input, preview = false) {
      check(
        Array.isArray(input.ids) &&
          input.ids.length <= 12 &&
          input.ids.every(uuid),
        'Invalid layer selection',
      );
      const rows = input.ids.length
        ? await sql`SELECT id,config->>'name' AS name,items FROM arena_event_layers WHERE owner_id=${owner} AND id IN ${sql(input.ids)} ORDER BY id`
        : [];
      check(rows.length === input.ids.length, 'Layer unavailable');
      const doc = snapshot(input, rows, preview);
      if (preview) return doc;
      const id = randomUUID();
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${owner}))`;
        const [row] =
          await tx`SELECT count(*) AS n FROM arena_event_stories WHERE owner_id=${owner}`;
        check(
          Number(row.n) < 100,
          'Revoke a Story before saving more than 100',
        );
        await tx`INSERT INTO arena_event_stories(id,owner_id,document) VALUES(${id},${owner},${tx.json(doc)})`;
      });
      return id;
    },
    async view(id) {
      const [row] =
        await sql`SELECT document FROM arena_event_stories WHERE id=${id}`;
      return row?.document ?? null;
    },
    async remove(owner, type, id) {
      if (type === 'layers')
        await sql`DELETE FROM arena_event_layers WHERE owner_id=${owner} AND id=${id}`;
      else
        await sql`DELETE FROM arena_event_stories WHERE owner_id=${owner} AND id=${id}`;
    },
  };
}
function uuid(s) {
  return (
    typeof s === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
  );
}
export async function eventRoute(db, user, path, method, body, send) {
  if (!db)
    return send(503, { error: 'Event Stories require account migration 3' });
  const [, kind, id, extra] = path.split('/');
  if (extra !== undefined) return send(404, { error: 'Unknown route' });
  if (method === 'GET' && kind === 'stories' && uuid(id)) {
    const doc = await db.view(id);
    return send(doc ? 200 : 404, doc || { error: 'Story unavailable' });
  }
  if (!user)
    return send(401, { error: 'Sign in with your wallet to create Stories' });
  if (method === 'GET' && !kind) return send(200, await db.list(user.id));
  if (method === 'DELETE' && ['stories', 'layers'].includes(kind) && uuid(id)) {
    await db.remove(user.id, kind, id);
    return send(200, { ok: true });
  }
  if (method === 'POST' && !id) {
    if (kind === 'layers') {
      const key = await db.create(user.id, await body());
      db.run();
      return send(201, { id: key });
    }
    if (kind === 'preview')
      return send(200, await db.save(user.id, await body(), true));
    if (kind === 'stories')
      return send(201, { id: await db.save(user.id, await body()) });
  }
  send(404, { error: 'Unknown route' });
}
