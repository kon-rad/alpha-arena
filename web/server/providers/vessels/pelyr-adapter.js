// Pelyr OPEN-AIS WebSocket stream adapter (protocol pelyr.v1).
//
// Connects server-side to wss://stream.pelyr.com/v1/stream with
// `Authorization: Bearer <PELYR_API_KEY>`, reads the `welcome` frame for
// plan limits and required source attributions, subscribes within the
// account's box/area limits, and feeds `position` frames into ais-store.js.

const PELYR_DEFAULT_STREAM_URL = 'wss://stream.pelyr.com/v1/stream';
const EARTH_RADIUS_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;

const PELYR_BACKOFF_MS = Object.freeze([5_000, 15_000, 60_000, 300_000]);
const PELYR_AUTH_PROBE_MS = 3_600_000;
const PELYR_SILENCE_REPORT_MS = 90_000;
const PELYR_SILENCE_RECYCLE_MS = 180_000;

/**
 * 10 strategic maritime chokepoints & high-traffic shipping lanes.
 * Spherical area sum is ~3.14M km², comfortably within Pelyr's Free plan
 * caps (10 boxes, 3,500,000 km² total).
 */
export const PELYR_DEFAULT_BBOXES = Object.freeze([
  // 1. English Channel & Southern North Sea (Rotterdam, Antwerp, Dover, Hamburg)
  Object.freeze({ west: -5, south: 49.5, east: 9, north: 55.5 }),
  // 2. Baltic Sea & Danish Straits (Fintraffic / Nordic dense coverage)
  Object.freeze({ west: 9.5, south: 54, east: 25, north: 61 }),
  // 3. Norwegian Coast & Skagerrak (BarentsWatch / Kystverket coverage)
  Object.freeze({ west: 4, south: 57.5, east: 12, north: 64 }),
  // 4. Strait of Gibraltar & Western Med
  Object.freeze({ west: -6.5, south: 35.5, east: 2, north: 37.5 }),
  // 5. Suez Canal & Northern Red Sea
  Object.freeze({ west: 31.5, south: 27, east: 35, north: 32 }),
  // 6. Strait of Malacca & Singapore Strait
  Object.freeze({ west: 99, south: 0.5, east: 105.5, north: 6 }),
  // 7. Strait of Hormuz & Persian Gulf
  Object.freeze({ west: 51, south: 24.5, east: 57.5, north: 27.5 }),
  // 8. US East Coast (New York / Chesapeake / Delaware Bay)
  Object.freeze({ west: -76.5, south: 36.5, east: -71.5, north: 41.2 }),
  // 9. Panama Canal & Approaches
  Object.freeze({ west: -81, south: 7.5, east: -78.5, north: 10.5 }),
  // 10. Tokyo Bay & East Japan Approaches
  Object.freeze({ west: 138, south: 33.5, east: 141.5, north: 36 }),
]);

/**
 * Exact spherical surface area (km²) of a lat/lon box on a sphere of R = 6,371 km,
 * matching Pelyr's documented area formula (handles antimeridian west > east).
 * @param {{west:number,south:number,east:number,north:number}} box
 * @returns {number}
 */
export function pelyrBboxAreaKm2(box) {
  if (!box || typeof box !== 'object') return 0;
  const south = Math.max(-90, Math.min(90, Number(box.south)));
  const north = Math.max(-90, Math.min(90, Number(box.north)));
  const west = Number(box.west);
  const east = Number(box.east);
  if (
    !Number.isFinite(south) ||
    !Number.isFinite(north) ||
    !Number.isFinite(west) ||
    !Number.isFinite(east) ||
    north <= south
  ) {
    return 0;
  }
  const widthDeg = west > east ? 360 - west + east : east - west;
  if (widthDeg <= 0) return 0;
  const dSinLat = Math.sin(north * DEG_TO_RAD) - Math.sin(south * DEG_TO_RAD);
  const dLonRad = widthDeg * DEG_TO_RAD;
  return EARTH_RADIUS_KM * EARTH_RADIUS_KM * dSinLat * dLonRad;
}

/**
 * Fit candidate bounding boxes into the account's welcome.limits budget.
 * Returns `{ worldwide: true, bbox: null }` when the plan has no area limit (0).
 * @param {Array<{west:number,south:number,east:number,north:number}>} candidates
 * @param {{bbox_per_account?:number,bbox_per_subscription?:number,bbox_area_km2_per_account?:number}} limits
 */
export function fitPelyrBboxes(candidates, limits = {}) {
  const maxArea = Number(limits.bbox_area_km2_per_account || 0);
  const maxBoxesAccount = Number(limits.bbox_per_account || 0);
  const maxBoxesSub = Number(limits.bbox_per_subscription || 50);

  // Paid plans with 0 area limit allow worldwide subscription without bbox.
  if (maxArea === 0 && maxBoxesAccount === 0 && !process.env.PELYR_BOUNDING_BOXES) {
    return { worldwide: true, bbox: null };
  }

  const maxBoxes =
    maxBoxesAccount > 0 ? Math.min(maxBoxesAccount, maxBoxesSub) : maxBoxesSub;
  // Leave 2% safety margin for floating-point rounding differences.
  const safeAreaBudget = maxArea > 0 ? maxArea * 0.98 : Infinity;

  const selected = [];
  let usedArea = 0;
  for (const box of candidates) {
    if (selected.length >= maxBoxes) break;
    const area = pelyrBboxAreaKm2(box);
    if (area <= 0) continue;
    if (usedArea + area > safeAreaBudget) continue;
    selected.push({
      west: Number(box.west),
      south: Number(box.south),
      east: Number(box.east),
      north: Number(box.north),
    });
    usedArea += area;
  }
  return { worldwide: false, bbox: selected };
}

/**
 * Parse PELYR_BOUNDING_BOXES env var if set, falling back to PELYR_DEFAULT_BBOXES.
 */
export function resolvePelyrCandidateBoxes() {
  const raw = process.env.PELYR_BOUNDING_BOXES;
  if (!raw) return PELYR_DEFAULT_BBOXES;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    console.warn('[Pelyr] Invalid PELYR_BOUNDING_BOXES; using defaults.');
  }
  return PELYR_DEFAULT_BBOXES;
}

/**
 * Create a self-managing Pelyr OPEN-AIS WebSocket stream adapter.
 *
 * @param {Object} options
 * @param {(url: string, opts: Object) => Object} options.createSocket
 * @param {() => string} options.resolveKey
 * @param {() => string} [options.resolveUrl]
 * @param {(frame: Object, worldwide: boolean) => boolean} options.ingestPosition
 * @param {(message: string) => void} [options.warn]
 */
export function createPelyrStreamAdapter(options) {
  const {
    createSocket,
    resolveKey,
    resolveUrl = () => process.env.PELYR_STREAM_URL || PELYR_DEFAULT_STREAM_URL,
    ingestPosition,
    warn = () => {},
  } = options;

  let socket = null;
  let generation = 0;
  let status = 'idle';
  let error = null;
  let lastMessageAt = null;
  let reconnectAttempt = 0;
  let nextAttemptAt = null;
  let reconnectTimer = null;
  let lastKeyFingerprint = null;
  let worldwide = false;
  /** @type {Array<{id:string,license:string,source:string,attribution:string}>} */
  let sources = [];
  let limits = null;

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    nextAttemptAt = null;
  }

  function terminateSocket() {
    const current = socket;
    socket = null;
    if (!current) return;
    try {
      if (typeof current.terminate === 'function') current.terminate();
      else if (typeof current.close === 'function') current.close();
    } catch {
      /* ignore teardown errors */
    }
  }

  function scheduleReconnect(delayMs, reasonStatus, reasonError) {
    clearReconnectTimer();
    status = reasonStatus;
    error = reasonError;
    nextAttemptAt = Date.now() + delayMs;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      nextAttemptAt = null;
      connect();
    }, delayMs);
    reconnectTimer.unref?.();
  }

  function nextBackoffMs(code) {
    // Close 4012 = server redeploy: Pelyr recommends 5-30 s of random jitter.
    if (code === 4012) {
      return 5_000 + Math.floor(Math.random() * 25_000);
    }
    // Close 4005 = too_many_connections: back off slowly.
    if (code === 4005) {
      return 60_000;
    }
    const idx = Math.min(reconnectAttempt, PELYR_BACKOFF_MS.length - 1);
    return PELYR_BACKOFF_MS[idx];
  }

  function connect() {
    const key = resolveKey();
    if (!key) {
      status = 'missing-key';
      error = 'PELYR_API_KEY is not set';
      return;
    }
    if (socket) return;

    clearReconnectTimer();
    const myGen = ++generation;
    status = 'connecting';
    error = null;

    let ws;
    try {
      ws = createSocket(resolveUrl(), {
        headers: { Authorization: `Bearer ${key}` },
      });
    } catch (err) {
      reconnectAttempt++;
      scheduleReconnect(
        nextBackoffMs(0),
        'reconnecting',
        err?.message || 'Pelyr socket creation failed',
      );
      return;
    }

    socket = ws;

    const handleMessage = (raw) => {
      if (myGen !== generation || socket !== ws) return;
      let text;
      if (typeof raw === 'string') text = raw;
      else if (Buffer.isBuffer(raw)) text = raw.toString('utf8');
      else if (ArrayBuffer.isView(raw))
        text = new TextDecoder().decode(raw);
      else return;

      let frame;
      try {
        frame = JSON.parse(text);
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object') return;

      if (frame.type === 'welcome') {
        if (Array.isArray(frame.sources)) sources = frame.sources;
        if (frame.limits && typeof frame.limits === 'object') {
          limits = frame.limits;
        }
        const candidates = resolvePelyrCandidateBoxes();
        const fitted = fitPelyrBboxes(candidates, limits || {});
        // Default 10-lane global coverage counts toward the live vessel badge.
        worldwide = fitted.worldwide || !process.env.PELYR_BOUNDING_BOXES;
        const sub = {
          type: 'subscribe',
          id: 'global-lanes',
          fields: 'full',
          ...(fitted.bbox ? { bbox: fitted.bbox } : {}),
        };
        try {
          ws.send(JSON.stringify(sub));
        } catch (err) {
          warn(`[Pelyr] subscribe send failed: ${err?.message || err}`);
        }
        return;
      }

      if (frame.type === 'subscribed') {
        reconnectAttempt = 0;
        status = 'live';
        error = null;
        lastMessageAt = Date.now();
        return;
      }

      if (frame.type === 'heartbeat') {
        lastMessageAt = Date.now();
        if (status !== 'live') status = 'live';
        return;
      }

      if (frame.type === 'position') {
        const ok = ingestPosition(frame, worldwide);
        if (ok) {
          lastMessageAt = Date.now();
          reconnectAttempt = 0;
          status = 'live';
          error = null;
        }
        return;
      }

      if (frame.type === 'error') {
        const code = String(frame.code || 'stream_error');
        const msg = String(frame.message || code);
        warn(`[Pelyr] stream error (${code}): ${msg}`);
        error = `Pelyr error (${code}): ${msg}`;
        if (code === 'unauthorized' || code === 'forbidden') {
          terminateSocket();
          scheduleReconnect(PELYR_AUTH_PROBE_MS, 'auth-failed', error);
        }
      }
    };

    const handleUnexpectedResponse = (_req, res) => {
      if (myGen !== generation || socket !== ws) return;
      const code = Number(res?.statusCode || 0);
      terminateSocket();
      if (code === 401 || code === 403) {
        scheduleReconnect(
          PELYR_AUTH_PROBE_MS,
          'auth-failed',
          `Pelyr rejected the API key (HTTP ${code})`,
        );
      } else {
        reconnectAttempt++;
        scheduleReconnect(
          nextBackoffMs(code),
          'reconnecting',
          `Pelyr upgrade failed (HTTP ${code})`,
        );
      }
    };

    const handleClose = (code, reason) => {
      if (myGen !== generation || socket !== ws) return;
      socket = null;
      const reasonText =
        Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason || '');
      if (code === 4001 || code === 4002 || code === 4004) {
        scheduleReconnect(
          PELYR_AUTH_PROBE_MS,
          'auth-failed',
          `Pelyr closed connection (${code}${reasonText ? `: ${reasonText}` : ''})`,
        );
        return;
      }
      reconnectAttempt++;
      scheduleReconnect(
        nextBackoffMs(code),
        'reconnecting',
        `Pelyr stream closed (${code}${reasonText ? `: ${reasonText}` : ''})`,
      );
    };

    const handleError = (err) => {
      if (myGen !== generation || socket !== ws) return;
      const msg = err?.message || 'Pelyr websocket error';
      warn(`[Pelyr] ${msg}`);
      if (/unexpected server response:\s*(401|403)/i.test(msg)) {
        terminateSocket();
        scheduleReconnect(PELYR_AUTH_PROBE_MS, 'auth-failed', msg);
      }
    };

    ws.on?.('message', handleMessage);
    ws.on?.('unexpected-response', handleUnexpectedResponse);
    ws.on?.('close', handleClose);
    ws.on?.('error', handleError);
  }

  function ensure({ hasKey, hasTransport, keyFingerprint }) {
    if (!hasKey) {
      dispose();
      status = 'missing-key';
      error = 'PELYR_API_KEY is not set';
      return;
    }
    if (!hasTransport) {
      status = 'unavailable';
      error = 'ws transport unavailable';
      return;
    }
    if (keyFingerprint && lastKeyFingerprint && keyFingerprint !== lastKeyFingerprint) {
      // Key rotated: reset auth-failed state and reconnect immediately.
      dispose();
    }
    lastKeyFingerprint = keyFingerprint;

    // Silence watchdog: Pelyr sends a heartbeat every 20s, so 90s silence is stale
    // and 180s silence warrants recycling the socket.
    if (socket && lastMessageAt) {
      const silentMs = Date.now() - lastMessageAt;
      if (silentMs >= PELYR_SILENCE_RECYCLE_MS) {
        warn(`[Pelyr] stream silent for ${Math.round(silentMs / 1000)}s; recycling`);
        terminateSocket();
        reconnectAttempt++;
        scheduleReconnect(
          nextBackoffMs(0),
          'reconnecting',
          'Pelyr stream silent; reconnecting',
        );
        return;
      }
      if (silentMs >= PELYR_SILENCE_REPORT_MS) {
        status = 'stale';
      }
    }

    if (!socket && !reconnectTimer) {
      connect();
    }
  }

  function snapshot() {
    const silentForMs = lastMessageAt ? Math.max(0, Date.now() - lastMessageAt) : null;
    const attributions = sources
      .map((s) => s.attribution)
      .filter((a) => typeof a === 'string' && a.trim().length > 0);
    return {
      status,
      error,
      lastMessageAt,
      silentForMs,
      reconnectAttempt,
      nextAttemptAt,
      staleAfterMs: PELYR_SILENCE_REPORT_MS,
      watchdog: 'armed',
      attributions,
    };
  }

  function dispose() {
    clearReconnectTimer();
    generation++;
    terminateSocket();
    status = 'idle';
    error = null;
    reconnectAttempt = 0;
  }

  return { ensure, snapshot, dispose };
}
