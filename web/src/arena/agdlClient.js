/**
 * AlphaArena Geo Data Layer (AGDL v1) client.
 * Supports both direct HTTP API servers and S3-compatible buckets (via AlphaArena SigV4 presigner).
 */

export const DEFAULT_PLAYER_CONFIG = Object.freeze({
  renderStyle: 'thumbnail-pin', // 'thumbnail-pin' | 'dot' | 'icon' | 'path'
  pinSize: 'md', // 'sm' (36px) | 'md' (52px) | 'lg' (72px)
  persistence: 'stay', // 'stay' | 'fade' | 'window'
  windowDurationMs: 86_400_000,
  cameraBehavior: 'center', // 'center' | 'fly-to' | 'none'
  cameraAltitudeM: 12_000,
  cameraPriority: 10,
  popEffect: 'scale-pop', // 'scale-pop' | 'pulse' | 'preview-card' | 'none'
  videoAutoplay: 'click-only', // 'click-only' | 'muted-preview' | 'pause-and-play'
  clustering: Object.freeze({ enabled: true, pixelRange: 42 }),
  maxVisiblePins: 600,
  accentColor: '#38bdf8',
});

export const PIN_SIZE_PX = Object.freeze({ sm: 38, md: 54, lg: 74 });

const RENDER_STYLES = new Set(['thumbnail-pin', 'dot', 'icon', 'path']);
const PIN_SIZES = new Set(['sm', 'md', 'lg']);
const PERSISTENCES = new Set(['stay', 'fade', 'window']);
const CAMERA_BEHAVIORS = new Set(['center', 'fly-to', 'none']);
const POP_EFFECTS = new Set(['scale-pop', 'pulse', 'preview-card', 'none']);
const VIDEO_AUTOPLAYS = new Set(['click-only', 'muted-preview', 'pause-and-play']);

export function mergePlayerConfig(manifestDefault = {}, userOverride = {}) {
  const merged = { ...DEFAULT_PLAYER_CONFIG, ...manifestDefault, ...userOverride };
  const cluster = {
    ...DEFAULT_PLAYER_CONFIG.clustering,
    ...(manifestDefault?.clustering || {}),
    ...(userOverride?.clustering || {}),
  };
  return {
    renderStyle: RENDER_STYLES.has(merged.renderStyle)
      ? merged.renderStyle
      : DEFAULT_PLAYER_CONFIG.renderStyle,
    pinSize: PIN_SIZES.has(merged.pinSize) ? merged.pinSize : DEFAULT_PLAYER_CONFIG.pinSize,
    persistence: PERSISTENCES.has(merged.persistence)
      ? merged.persistence
      : DEFAULT_PLAYER_CONFIG.persistence,
    windowDurationMs: Math.max(
      1_000,
      Number(merged.windowDurationMs) || DEFAULT_PLAYER_CONFIG.windowDurationMs,
    ),
    cameraBehavior: CAMERA_BEHAVIORS.has(merged.cameraBehavior)
      ? merged.cameraBehavior
      : DEFAULT_PLAYER_CONFIG.cameraBehavior,
    cameraAltitudeM: Math.min(
      5_000_000,
      Math.max(250, Number(merged.cameraAltitudeM) || DEFAULT_PLAYER_CONFIG.cameraAltitudeM),
    ),
    cameraPriority: Math.min(
      100,
      Math.max(1, Math.round(Number(merged.cameraPriority) || DEFAULT_PLAYER_CONFIG.cameraPriority)),
    ),
    popEffect: POP_EFFECTS.has(merged.popEffect)
      ? merged.popEffect
      : DEFAULT_PLAYER_CONFIG.popEffect,
    videoAutoplay: VIDEO_AUTOPLAYS.has(merged.videoAutoplay)
      ? merged.videoAutoplay
      : DEFAULT_PLAYER_CONFIG.videoAutoplay,
    clustering: {
      enabled: Boolean(cluster.enabled),
      pixelRange: Math.min(160, Math.max(12, Math.round(Number(cluster.pixelRange) || 42))),
    },
    maxVisiblePins: Math.min(
      2_000,
      Math.max(50, Math.round(Number(merged.maxVisiblePins) || DEFAULT_PLAYER_CONFIG.maxVisiblePins)),
    ),
    accentColor: /^#[0-9a-f]{3,8}$/i.test(String(merged.accentColor || ''))
      ? merged.accentColor
      : DEFAULT_PLAYER_CONFIG.accentColor,
  };
}

/**
 * Compute whether an item is visible at `timeMs` and its opacity (0..1).
 * Fully deterministic when scrubbing forward OR backward.
 */
export function isItemVisibleAtTime(item, timeMs, playerConfig) {
  const ts = itemTimestampMs(item);
  if (!Number.isFinite(ts) || !Number.isFinite(timeMs)) {
    return { visible: false, opacity: 0, ageMs: -1 };
  }
  const ageMs = timeMs - ts;
  if (ageMs < 0) return { visible: false, opacity: 0, ageMs };
  const mode = playerConfig?.persistence || 'stay';
  if (mode === 'stay') return { visible: true, opacity: 1, ageMs };
  const win = Math.max(1_000, Number(playerConfig?.windowDurationMs) || 86_400_000);
  if (ageMs > win) return { visible: false, opacity: 0, ageMs };
  if (mode === 'fade') {
    const opacity = Math.max(0.08, 1 - ageMs / win);
    return { visible: true, opacity, ageMs };
  }
  return { visible: true, opacity: 1, ageMs };
}

export function itemTimestampMs(item) {
  if (Number.isFinite(item?.timestampMs)) return item.timestampMs;
  if (typeof item?.timestamp === 'string') {
    const parsed = Date.parse(item.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

export function resolveApiUrl(baseUrl, relOrAbs) {
  if (!relOrAbs) return '';
  if (/^https?:\/\//i.test(relOrAbs)) return relOrAbs;
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const cleanRel = String(relOrAbs).replace(/^\/+/, '');
  return `${cleanBase}/${cleanRel}`;
}

export function findAdjacentMark(sortedTimes, currentMs, direction) {
  if (!Array.isArray(sortedTimes) || !sortedTimes.length) return null;
  if (direction > 0) {
    for (const t of sortedTimes) {
      if (t > currentMs) return t;
    }
    return sortedTimes[sortedTimes.length - 1];
  }
  for (let i = sortedTimes.length - 1; i >= 0; i--) {
    if (sortedTimes[i] < currentMs) return sortedTimes[i];
  }
  return sortedTimes[0];
}

// Per-source in-memory cache of S3 presigned URLs & API auth headers
const s3UrlCache = new Map();
const apiAuthCache = new Map();

export function clearSourceClientCache(sourceId) {
  if (!sourceId) {
    s3UrlCache.clear();
    apiAuthCache.clear();
    return;
  }
  apiAuthCache.delete(sourceId);
  for (const key of s3UrlCache.keys()) {
    if (key.startsWith(`${sourceId}:`)) s3UrlCache.delete(key);
  }
}

async function getApiAuthHeaders(source) {
  if (source.transport !== 'api' || !source.hasSecret || source.authMode === 'none') {
    return {};
  }
  const cached = apiAuthCache.get(source.id);
  if (cached && cached.expiresAt > Date.now()) return cached.headers;
  const res = await fetch(`/api/v1/personal-sources/${encodeURIComponent(source.id)}/client-auth`, {
    credentials: 'same-origin',
  });
  if (!res.ok) return {};
  const data = await res.json();
  const headers = data.headers || {};
  apiAuthCache.set(source.id, { headers, expiresAt: Date.now() + 5 * 60_000 });
  return headers;
}

export async function signS3Keys(sourceId, keys) {
  const now = Date.now();
  const result = {};
  const missing = [];
  for (const key of keys) {
    const cacheKey = `${sourceId}:${key}`;
    const hit = s3UrlCache.get(cacheKey);
    if (hit && hit.expiresAt > now + 30_000) {
      result[key] = hit.url;
    } else {
      missing.push(key);
    }
  }
  if (missing.length) {
    for (let i = 0; i < missing.length; i += 100) {
      const batch = missing.slice(i, i + 100);
      const res = await fetch(`/api/v1/personal-sources/${encodeURIComponent(sourceId)}/s3-sign`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys: batch }),
      });
      if (!res.ok) throw new Error('Failed to sign S3 objects');
      const data = await res.json();
      const exp = Date.parse(data.expiresAt) || now + 12 * 60_000;
      for (const [k, url] of Object.entries(data.urls || {})) {
        s3UrlCache.set(`${sourceId}:${k}`, { url, expiresAt: exp });
        result[k] = url;
      }
    }
  }
  return result;
}

export async function fetchManifest(source) {
  if (source.transport === 's3') {
    const urls = await signS3Keys(source.id, ['manifest.json']);
    const res = await fetch(urls['manifest.json']);
    if (!res.ok) throw new Error(`S3 manifest HTTP ${res.status}`);
    return res.json();
  }
  const headers = await getApiAuthHeaders(source);
  const url = resolveApiUrl(source.endpointUrl, 'v1/manifest.json');
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`API manifest HTTP ${res.status}`);
  return res.json();
}

export async function fetchChunk(source, chunk) {
  const path = chunk.path || `chunks/${chunk.id}.json`;
  if (source.transport === 's3') {
    const urls = await signS3Keys(source.id, [path]);
    const res = await fetch(urls[path]);
    if (!res.ok) throw new Error(`S3 chunk HTTP ${res.status}`);
    return res.json();
  }
  const headers = await getApiAuthHeaders(source);
  const url = resolveApiUrl(source.endpointUrl, `v1/${path.replace(/^v1\//, '')}`);
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`API chunk HTTP ${res.status}`);
  return res.json();
}

export async function fetchItemsDirect(source, { from, to, limit = 1000 } = {}) {
  const headers = await getApiAuthHeaders(source);
  const params = new URLSearchParams();
  if (Number.isFinite(from)) params.set('from', String(Math.floor(from)));
  if (Number.isFinite(to)) params.set('to', String(Math.floor(to)));
  if (limit) params.set('limit', String(limit));
  const url = resolveApiUrl(source.endpointUrl, `v1/items?${params.toString()}`);
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`API items HTTP ${res.status}`);
  return res.json();
}

export async function resolveMediaUrl(source, relOrAbs) {
  if (!relOrAbs) return '';
  if (/^https?:\/\//i.test(relOrAbs)) return relOrAbs;
  if (source.transport === 's3') {
    const clean = relOrAbs.replace(/^\/+/, '');
    const urls = await signS3Keys(source.id, [clean]);
    return urls[clean] || '';
  }
  return resolveApiUrl(source.endpointUrl, relOrAbs);
}
