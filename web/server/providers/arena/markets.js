const gamma = 'https://gamma-api.polymarket.com';
export const conditionId = /^0x[0-9a-f]{64}$/i;

function array(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function price(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim()))
    return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}

function imageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      (url.hostname === 'polymarket.com' ||
        url.hostname.endsWith('.polymarket.com') ||
        url.hostname === 'polymarket-upload.s3.us-east-2.amazonaws.com')
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function tags(value) {
  return array(value)
    .filter(
      (tag) =>
        tag && /^\d+$/.test(String(tag.id)) && typeof tag.label === 'string',
    )
    .map((tag) => ({
      id: String(tag.id),
      label: tag.label,
      slug: tag.slug || null,
    }));
}

export function tagRequest() {
  return {
    url: gamma + '/tags?limit=500',
    rows(data) {
      if (!Array.isArray(data)) throw new Error('Invalid tags response');
      return { items: tags(data) };
    },
  };
}

const weatherCategories = new Set([
  'weather', 'temperature', 'precipitation', 'drought', 'global',
  'tornadoes', 'hurricanes', 'earthquakes', 'volcanoes', 'pandemics',
]);

export function weatherMarketRequest(params) {
  const category = params.get('category') || 'weather';
  const page = Number(params.get('page') || 1);
  if (!weatherCategories.has(category) || !Number.isInteger(page) || page < 1 || page > 1000)
    return null;
  const url = new URL('/events', gamma);
  url.search = new URLSearchParams({ tag_slug: category, closed: 'false', limit: '25', offset: String((page - 1) * 25), order: 'volume24hr', ascending: 'false' });
  return {
    url: url.href,
    rows(data) {
      if (!Array.isArray(data)) throw new Error('Invalid weather events response');
      const items = new Map();
      for (const event of data) {
        for (const row of event.markets || []) {
          const item = market(row, event);
          if (item?.status === 'open') items.set(item.id, item);
        }
      }
      return { items: [...items.values()], more: data.length === 25 };
    },
  };
}

export function market(row, event = row.events?.[0]) {
  if (
    !conditionId.test(row.conditionId) ||
    !row.question ||
    typeof row.closed !== 'boolean'
  )
    return null;
  const prices = array(row.outcomePrices);
  const tokens = array(row.clobTokenIds);
  const positions = array(row.positionIds);
  const slug = event?.slug || row.slug;
  const exactMarketLink = Boolean(
    row.slug && (event?.slug !== row.slug || event?.markets?.length === 1),
  );
  return {
    exactMarketLink,
    id: row.conditionId.toLowerCase(),
    title: row.question,
    eventTitle: event?.title || null,
    image: imageUrl(row.image || row.icon || event?.image || event?.icon),
    tags: tags(row.tags?.length ? row.tags : event?.tags),
    endDate: row.endDate || null,
    acceptingOrders:
      typeof row.acceptingOrders === 'boolean' ? row.acceptingOrders : null,
    version: row.version || null,
    status: row.closed ? 'closed' : 'open',
    description: row.description,
    url: slug
      ? 'https://polymarket.com/event/' +
        encodeURIComponent(slug) +
        (event?.slug && row.slug && row.slug !== event.slug
          ? '/' + encodeURIComponent(row.slug)
          : '')
      : null,
    outcomes: array(row.outcomes).map((name, i) => ({
      name,
      id: positions[i] ?? tokens[i] ?? null,
      price: price(prices[i]),
    })),
    spread: price(row.spread),
    quoteTime: null,
    createdAt: row.createdAt,
    resolvedAt: row.umaResolutionStatus === 'resolved' ? row.closedTime : null,
  };
}

export function marketRequest(id, params) {
  const q = (params.get('q') || '').trim();
  const status = params.get('status') || 'open';
  const page = Number(params.get('page') || 1);
  const tag = params.get('tag') || '';
  const from = params.get('end_after') || '';
  const to = params.get('end_before') || '';
  const validDate = (value) =>
    !value ||
    (/^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
      new Date(value + 'T00:00:00Z').toISOString().startsWith(value));
  if (
    (id && !conditionId.test(id)) ||
    q.length > 160 ||
    (tag && !/^\d{1,12}$/.test(tag)) ||
    !validDate(from) ||
    !validDate(to) ||
    (from && to && from > to) ||
    (q && (tag || from || to)) ||
    !['open', 'closed'].includes(status) ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 1000
  )
    return null;
  const search = !id && !!q;
  const url = new URL(search ? '/public-search' : '/markets', gamma);
  const filters = id
    ? { condition_ids: id, closed: 'any' }
    : search
      ? {
          q,
          page,
          keep_closed_markets: 1,
          limit_per_type: 12,
          search_tags: false,
          search_profiles: false,
          events_status: status === 'open' ? 'active' : 'closed',
        }
      : {
          closed: status === 'closed',
          limit: 25,
          offset: (page - 1) * 25,
          order: status === 'closed' ? 'closedTime' : 'createdAt',
          ascending: false,
          include_tag: true,
          ...(tag ? { tag_id: tag } : {}),
          ...(from ? { end_date_min: from + 'T00:00:00Z' } : {}),
          ...(to ? { end_date_max: to + 'T23:59:59.999Z' } : {}),
        };
  url.search = new URLSearchParams(filters);
  return {
    url: url.href,
    rows(data) {
      if (
        search &&
        (!data ||
          typeof data !== 'object' ||
          !('events' in data || 'pagination' in data))
      )
        throw new Error('Invalid search response');
      const rows = search
        ? (data.events ?? []).flatMap((event) =>
            (event.markets ?? []).map((row) => market(row, event)),
          )
        : data.map((row) => market(row));
      if (rows.length && rows.every((row) => row === null))
        throw new Error('Unrecognized market records');
      const unique = new Map();
      for (const item of rows) {
        if (
          item &&
          (id ? item.id === id.toLowerCase() : item.status === status)
        )
          unique.set(item.id, item);
      }
      return {
        items: [...unique.values()],
        more: !id && (search ? !!data.pagination?.hasMore : data.length === 25),
      };
    },
  };
}

export function orderBooks(item) {
  const tokens = item.outcomes
    .map((o) => o.id)
    .filter((id) => typeof id === 'string' && /^\d+$/.test(id));
  if (!tokens.length || tokens.length > 64) return null;
  return {
    url: 'https://clob.polymarket.com/books',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tokens.map((token_id) => ({ token_id }))),
    },
    rows(books) {
      return {
        items: books
          .filter((b) => tokens.includes(b.asset_id))
          .map((b) => {
            const levels = (side) =>
              (side || [])
                .map((level) => price(level.price))
                .filter((n) => n !== null);
            const bids = levels(b.bids),
              asks = levels(b.asks);
            const bid = bids.length ? Math.max(...bids) : null,
              ask = asks.length ? Math.min(...asks) : null;
            const time = Number(b.timestamp);
            return {
              id: b.asset_id,
              bid,
              ask,
              spread:
                bid !== null && ask !== null && ask >= bid ? ask - bid : null,
              quoteTime:
                time > 0 && Number.isFinite(new Date(time).getTime())
                  ? new Date(time).toISOString()
                  : null,
            };
          }),
      };
    },
  };
}
