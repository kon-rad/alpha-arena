import { isIP } from 'node:net';
import postgres from 'postgres';

const MAX_CACHE_ENTRIES = 50000;

function normalizeIp(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;
  if (value.startsWith('::ffff:')) {
    const mapped = value.slice(7);
    if (isIP(mapped) === 4) value = mapped;
  }
  return isIP(value) ? value : null;
}

function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
}

export function extractVisitorIp(req) {
  const realIp = normalizeIp(req?.headers?.['x-real-ip']);
  if (realIp) return isLoopback(realIp) ? null : realIp;

  const forwarded = req?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string') {
    for (const part of forwarded.split(',')) {
      const ip = normalizeIp(part);
      if (ip && !isLoopback(ip)) return ip;
    }
  }

  const remote = normalizeIp(req?.socket?.remoteAddress);
  if (remote && !isLoopback(remote)) return remote;
  return null;
}

export function createVisitorTracker({
  url = process.env.DATABASE_URL,
  connect = postgres,
} = {}) {
  if (!url) {
    return {
      track: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
  }

  const sql = connect(url, { max: 2, connect_timeout: 5, onnotice() {} });
  const seen = new Set();
  let schemaPromise = null;

  function ensureSchema() {
    schemaPromise ??= sql`
      CREATE TABLE IF NOT EXISTS arena_unique_visitors (
        ip_address TEXT PRIMARY KEY,
        first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.catch((error) => {
      schemaPromise = null;
      throw error;
    });
    return schemaPromise;
  }

  function remember(ip) {
    if (seen.size >= MAX_CACHE_ENTRIES) {
      seen.delete(seen.values().next().value);
    }
    seen.add(ip);
  }

  async function track(req) {
    const ip = extractVisitorIp(req);
    if (!ip || seen.has(ip)) return false;
    await ensureSchema();
    const rows = await sql`
      INSERT INTO arena_unique_visitors (ip_address, first_seen_at)
      VALUES (${ip}, now())
      ON CONFLICT (ip_address) DO NOTHING
      RETURNING ip_address
    `;
    remember(ip);
    return rows.length > 0;
  }

  return {
    track,
    close: () => sql.end(),
  };
}
