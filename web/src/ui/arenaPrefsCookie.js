/**
 * Cookie-backed user preference store for AlphaArena (tickers, pause state).
 * Persists in `alphaarena_prefs` cookie (1 year, SameSite=Lax) and broadcasts
 * `arena:prefs-updated` so ArenaDesk and ArenaSettings stay synchronized live.
 */
const COOKIE_NAME = 'alphaarena_prefs';
const MAX_AGE_SEC = 60 * 60 * 24 * 365;

export const TICKER_CHANNELS = Object.freeze([
  { id: 'stocks', label: 'Stocks', source: 'Yahoo Finance', path: '/tickers/stocks', summary: 'SPY, QQQ, NVDA, AAPL, MSFT, TSLA, PLTR' },
  { id: 'crypto', label: 'Crypto', source: 'Kraken', path: '/tickers/crypto', summary: 'BTC/USD, ETH/USD, SOL/USD' },
  { id: 'polymarket-news', label: 'Polymarket news', source: 'The Oracle by Polymarket', path: '/news/polymarket', summary: 'Geo-linked prediction & global news headlines' },
  { id: 'fx', label: 'Exchange rates', source: 'Frankfurter', path: '/tickers/fx', summary: 'EUR/USD, EUR/GBP, EUR/JPY, EUR/CHF' },
  { id: 'ai', label: 'AI news', source: 'Hacker News', path: '/tickers/ai', summary: 'Latest AI engineering stories' },
]);

export const DEFAULT_ENABLED_TICKERS = Object.freeze([
  'stocks',
  'crypto',
  'polymarket-news',
]);

const VALID_IDS = new Set(TICKER_CHANNELS.map((c) => c.id));

function sanitize(raw) {
  const enabled = Array.isArray(raw?.enabled)
    ? [...new Set(raw.enabled.filter((id) => VALID_IDS.has(id)))]
    : [...DEFAULT_ENABLED_TICKERS];
  const paused = raw?.paused === true;
  return { enabled, paused };
}

export function readPrefsCookie(doc = globalThis.document) {
  try {
    const cookieStr = doc?.cookie || '';
    const prefix = COOKIE_NAME + '=';
    const match = cookieStr
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix));
    if (!match) return sanitize(null);
    const parsed = JSON.parse(decodeURIComponent(match.slice(prefix.length)));
    return sanitize(parsed);
  } catch {
    return sanitize(null);
  }
}

export function writePrefsCookie(prefs, doc = globalThis.document) {
  const clean = sanitize(prefs);
  try {
    if (doc) {
      const encoded = encodeURIComponent(JSON.stringify(clean));
      const secure = globalThis.location?.protocol === 'https:' ? '; Secure' : '';
      doc.cookie = `${COOKIE_NAME}=${encoded}; Max-Age=${MAX_AGE_SEC}; Path=/; SameSite=Lax${secure}`;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arena:prefs-updated', { detail: clean }));
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
  return clean;
}
