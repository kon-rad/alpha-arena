import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

const RENDER_STYLES = new Set(['thumbnail-pin', 'dot', 'icon', 'path']);
const PIN_SIZES = new Set(['sm', 'md', 'lg']);
const PERSISTENCE_MODES = new Set(['stay', 'fade', 'window']);
const CAMERA_BEHAVIORS = new Set(['center', 'fly-to', 'none']);
const POP_EFFECTS = new Set(['scale-pop', 'pulse', 'preview-card', 'none']);
const VIDEO_AUTOPLAY_MODES = new Set(['click-only', 'muted-preview', 'pause-and-play']);
const TRANSPORTS = new Set(['api', 's3']);
const API_AUTH_MODES = new Set(['none', 'bearer', 'api-key', 'basic']);
const S3_AUTH_MODES = new Set(['sigv4']);

export const DEFAULT_PLAYER_CONFIG = Object.freeze({
  renderStyle: 'thumbnail-pin',
  pinSize: 'md',
  persistence: 'stay',
  windowDurationMs: 86_400_000,
  cameraBehavior: 'center',
  cameraAltitudeM: 12_000,
  cameraPriority: 10,
  popEffect: 'scale-pop',
  videoAutoplay: 'click-only',
  clustering: Object.freeze({
    enabled: true,
    pixelRange: 42,
  }),
  maxVisiblePins: 600,
  accentColor: '#38bdf8',
});

function clampNumber(value, min, max, fallback, integer = false) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return integer ? Math.round(clamped) : clamped;
}

export function normalizePlayerConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const rawCluster = src.clustering && typeof src.clustering === 'object' ? src.clustering : {};
  const accent =
    typeof src.accentColor === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(src.accentColor.trim())
      ? src.accentColor.trim().toLowerCase()
      : DEFAULT_PLAYER_CONFIG.accentColor;

  return {
    renderStyle: RENDER_STYLES.has(src.renderStyle)
      ? src.renderStyle
      : DEFAULT_PLAYER_CONFIG.renderStyle,
    pinSize: PIN_SIZES.has(src.pinSize)
      ? src.pinSize
      : DEFAULT_PLAYER_CONFIG.pinSize,
    persistence: PERSISTENCE_MODES.has(src.persistence)
      ? src.persistence
      : DEFAULT_PLAYER_CONFIG.persistence,
    windowDurationMs: clampNumber(
      src.windowDurationMs,
      1_000,
      31_536_000_000,
      DEFAULT_PLAYER_CONFIG.windowDurationMs,
      true,
    ),
    cameraBehavior: CAMERA_BEHAVIORS.has(src.cameraBehavior)
      ? src.cameraBehavior
      : DEFAULT_PLAYER_CONFIG.cameraBehavior,
    cameraAltitudeM: clampNumber(
      src.cameraAltitudeM,
      200,
      20_000_000,
      DEFAULT_PLAYER_CONFIG.cameraAltitudeM,
      true,
    ),
    cameraPriority: clampNumber(
      src.cameraPriority,
      1,
      100,
      DEFAULT_PLAYER_CONFIG.cameraPriority,
      true,
    ),
    popEffect: POP_EFFECTS.has(src.popEffect)
      ? src.popEffect
      : DEFAULT_PLAYER_CONFIG.popEffect,
    videoAutoplay: VIDEO_AUTOPLAY_MODES.has(src.videoAutoplay)
      ? src.videoAutoplay
      : DEFAULT_PLAYER_CONFIG.videoAutoplay,
    clustering: {
      enabled:
        typeof rawCluster.enabled === 'boolean'
          ? rawCluster.enabled
          : DEFAULT_PLAYER_CONFIG.clustering.enabled,
      pixelRange: clampNumber(
        rawCluster.pixelRange,
        8,
        200,
        DEFAULT_PLAYER_CONFIG.clustering.pixelRange,
        true,
      ),
    },
    maxVisiblePins: clampNumber(
      src.maxVisiblePins,
      10,
      5_000,
      DEFAULT_PLAYER_CONFIG.maxVisiblePins,
      true,
    ),
    accentColor: accent,
  };
}

// ---------------------------------------------------------------------------
// AES-256-GCM Secrets Encryption
// ---------------------------------------------------------------------------

function parseHexKey(hex, label) {
  if (Buffer.isBuffer(hex)) {
    if (hex.length !== 32) throw new Error(`${label} must be 32 bytes`);
    return hex;
  }
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/i.test(hex.trim())) {
    throw new Error(`${label} must be a 64-character hex string`);
  }
  return Buffer.from(hex.trim(), 'hex');
}

export function resolveSecretsKey(opts = {}) {
  if (opts.secretsKey) return parseHexKey(opts.secretsKey, 'secretsKey');
  if (process.env.ARENA_SECRETS_KEY) {
    return parseHexKey(process.env.ARENA_SECRETS_KEY, 'ARENA_SECRETS_KEY');
  }
  const keyFile = opts.keyFilePath || resolve(process.cwd(), '.arena-data', 'secrets.key');
  if (existsSync(keyFile)) {
    return parseHexKey(readFileSync(keyFile, 'utf8'), keyFile);
  }
  mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
  const generated = randomBytes(32).toString('hex');
  writeFileSync(keyFile, generated + '\n', { mode: 0o600, flag: 'wx' });
  return Buffer.from(generated, 'hex');
}

export function encryptSecret(plaintext, keyBuf) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuf, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(encoded, keyBuf) {
  if (typeof encoded !== 'string') throw new Error('Invalid encrypted secret');
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Unsupported secret format');
  const iv = Buffer.from(parts[1], 'hex');
  const tag = Buffer.from(parts[2], 'hex');
  const data = Buffer.from(parts[3], 'hex');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Malformed secret envelope');
  const decipher = createDecipheriv('aes-256-gcm', keyBuf, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// SSRF Guard
// ---------------------------------------------------------------------------

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'fd00:ec2::254',
]);

function extractMappedIpv4(host) {
  // Handle ::ffff:a.b.c.d
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(host);
  if (dotted) return dotted[1];
  // Handle Node URL canonicalized hex form ::ffff:a9fe:a9fe
  const hexForm = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hexForm) {
    const hi = parseInt(hexForm[1], 16);
    const lo = parseInt(hexForm[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function parseIpv4Octets(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  return octets.every((n) => n >= 0 && n <= 255) ? octets : null;
}

export function assertSafeUrl(rawUrl, { allowLocal = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    fail(400, 'URL is required');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    fail(400, 'Invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(400, 'Only http and https URLs are allowed');
  }
  if (parsed.username || parsed.password) {
    fail(400, 'URL must not contain embedded credentials');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (!host) fail(400, 'URL hostname is required');

  // Always block cloud metadata & link-local addresses regardless of allowLocal
  if (METADATA_HOSTS.has(host)) {
    fail(400, 'Blocked metadata host');
  }

  const ipv4Candidate = extractMappedIpv4(host) || host;
  const octets = parseIpv4Octets(ipv4Candidate);
  if (octets) {
    const [a, b] = octets;
    // Link-local 169.254.0.0/16 & unspecified 0.0.0.0/8 always blocked
    if ((a === 169 && b === 254) || a === 0) {
      fail(400, 'Blocked link-local or metadata IP address');
    }
    if (!allowLocal) {
      if (
        a === 127 ||
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) {
        fail(400, 'Private or loopback IP addresses are not allowed');
      }
    }
  } else {
    // IPv6 link-local fe80::/10, unspecified ::, or AWS IMDS
    if (host === '::' || /^fe[89ab][0-9a-f]:/i.test(host)) {
      fail(400, 'Blocked link-local IPv6 address');
    }
    if (!allowLocal) {
      if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host === '::1' ||
        /^f[cd][0-9a-f]{2}:/i.test(host)
      ) {
        fail(400, 'Localhost or private network hosts are not allowed');
      }
    }
  }

  return parsed;
}

// ---------------------------------------------------------------------------
// Pure-Node AWS SigV4 Presigned GET URL Generator
// ---------------------------------------------------------------------------

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function encodeRfc3986Path(pathStr) {
  return pathStr
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

export function normalizeSafeS3Key(rawKey, { allowEmpty = false } = {}) {
  if (typeof rawKey !== 'string') fail(400, 'S3 key must be a string');
  const trimmed = rawKey.trim().replace(/^\/+/, '');
  if (!trimmed) {
    if (allowEmpty) return '';
    fail(400, 'S3 key must not be empty');
  }
  if (trimmed.length > 1024) fail(400, 'S3 key too long');
  if (/[\0\\\r\n]/.test(trimmed)) fail(400, 'Invalid characters in S3 key');

  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      fail(400, 'Path traversal is not allowed in S3 key');
    }
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      // Leave undecodable sequences as-is; still check raw form
    }
    if (decoded === '..' || decoded === '.' || decoded.includes('..') || /[\0\\]/.test(decoded)) {
      fail(400, 'Path traversal is not allowed in S3 key');
    }
  }
  return trimmed.replace(/\/+$/, '');
}

export function presignS3GetUrl({
  endpoint,
  bucket,
  region = 'us-east-1',
  accessKeyId,
  secretAccessKey,
  sessionToken,
  key,
  prefix = '',
  forcePathStyle,
  expiresIn = 900,
  now = new Date(),
}) {
  if (!bucket || typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    fail(400, 'Invalid S3 bucket name');
  }
  if (!accessKeyId || !secretAccessKey) {
    fail(400, 'S3 credentials are required for signing');
  }

  const safePrefix = normalizeSafeS3Key(prefix || '', { allowEmpty: true });
  const safeKey = normalizeSafeS3Key(key, { allowEmpty: false });
  const objectKey = safePrefix ? `${safePrefix}/${safeKey}` : safeKey;

  const cleanRegion = (region || 'us-east-1').trim() || 'us-east-1';
  const baseEndpoint = endpoint?.trim() || `https://s3.${cleanRegion}.amazonaws.com`;
  const url = new URL(baseEndpoint);
  const usePathStyle =
    typeof forcePathStyle === 'boolean' ? forcePathStyle : Boolean(endpoint?.trim());

  let hostHeader;
  let canonicalUri;
  const basePath = url.pathname.replace(/\/+$/, '');

  if (usePathStyle) {
    hostHeader = url.host;
    canonicalUri = `${basePath}/${encodeRfc3986(bucket)}/${encodeRfc3986Path(objectKey)}`;
  } else {
    url.hostname = `${bucket}.${url.hostname}`;
    hostHeader = url.host;
    canonicalUri = `${basePath}/${encodeRfc3986Path(objectKey)}`;
  }
  if (!canonicalUri.startsWith('/')) canonicalUri = '/' + canonicalUri;

  const ttl = clampNumber(expiresIn, 1, 604_800, 900, true);
  const dateObj = now instanceof Date ? now : new Date(now);
  const iso = dateObj.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const amzDate = iso; // YYYYMMDDTHHMMSSZ
  const dateStamp = iso.slice(0, 8); // YYYYMMDD
  const credentialScope = `${dateStamp}/${cleanRegion}/s3/aws4_request`;

  const queryParams = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(ttl)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  if (sessionToken) {
    queryParams.push(['X-Amz-Security-Token', sessionToken]);
  }
  queryParams.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));

  const canonicalQueryString = queryParams
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalHeaders = `host:${hostHeader}\n`;
  const signedHeaders = 'host';
  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, cleanRegion);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return `${url.protocol}//${hostHeader}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

// ---------------------------------------------------------------------------
// SQLite Store
// ---------------------------------------------------------------------------

function prepareSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS arena_personal_sources (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      name TEXT NOT NULL,
      transport TEXT NOT NULL,
      endpoint_url TEXT,
      auth_mode TEXT NOT NULL,
      encrypted_secrets TEXT,
      s3_config_json TEXT,
      player_config_json TEXT NOT NULL,
      manifest_cache_json TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_arena_personal_sources_owner
      ON arena_personal_sources(owner);
  `);
}

function sanitizeS3Config(raw, { allowLocal = false } = {}) {
  if (!raw || typeof raw !== 'object') return { config: null, extractedSecret: null };
  const bucket = typeof raw.bucket === 'string' ? raw.bucket.trim() : '';
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    fail(400, 'Invalid S3 bucket name');
  }
  const region = typeof raw.region === 'string' && raw.region.trim() ? raw.region.trim().slice(0, 64) : 'us-east-1';
  let endpoint = null;
  if (typeof raw.endpoint === 'string' && raw.endpoint.trim()) {
    assertSafeUrl(raw.endpoint.trim(), { allowLocal });
    endpoint = raw.endpoint.trim().replace(/\/+$/, '');
  }
  const prefix = normalizeSafeS3Key(typeof raw.prefix === 'string' ? raw.prefix : '', { allowEmpty: true });
  const forcePathStyle = typeof raw.forcePathStyle === 'boolean' ? raw.forcePathStyle : Boolean(endpoint);
  const accessKeyId = typeof raw.accessKeyId === 'string' && raw.accessKeyId.trim()
    ? raw.accessKeyId.trim().slice(0, 128)
    : null;

  // Never keep secretAccessKey or sessionToken in plaintext s3_config_json
  let extractedSecret = null;
  if (typeof raw.secretAccessKey === 'string' && raw.secretAccessKey.trim()) {
    extractedSecret = {
      accessKeyId: accessKeyId || undefined,
      secretAccessKey: raw.secretAccessKey.trim(),
      ...(typeof raw.sessionToken === 'string' && raw.sessionToken.trim()
        ? { sessionToken: raw.sessionToken.trim() }
        : {}),
    };
  }

  return {
    config: {
      endpoint,
      bucket,
      region,
      prefix,
      forcePathStyle,
      ...(accessKeyId ? { accessKeyId } : {}),
    },
    extractedSecret,
  };
}

function parseJsonSafe(str) {
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function toPublicRecord(row) {
  if (!row) return null;
  const s3Config = parseJsonSafe(row.s3_config_json);
  if (s3Config && typeof s3Config === 'object') {
    delete s3Config.secretAccessKey;
    delete s3Config.sessionToken;
  }
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    endpointUrl: row.endpoint_url || null,
    authMode: row.auth_mode,
    hasSecret: Boolean(row.encrypted_secrets),
    s3Config: s3Config || null,
    playerConfig: normalizePlayerConfig(parseJsonSafe(row.player_config_json)),
    manifestCache: parseJsonSafe(row.manifest_cache_json),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function serializeSecretPayload(secret, transport) {
  if (secret === null || secret === '') return null;
  if (typeof secret === 'string') {
    return JSON.stringify(transport === 's3' ? { secretAccessKey: secret } : { value: secret });
  }
  if (typeof secret === 'object') {
    return JSON.stringify(secret);
  }
  fail(400, 'Invalid secret format');
}

export function createPersonalSourceStore(db, opts = {}) {
  let ownsDb = false;
  let sqlite = db;
  if (!sqlite) {
    const dbPath = opts.dbPath || resolve(process.cwd(), '.arena-data', 'personal-sources.sqlite');
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    sqlite = new DatabaseSync(dbPath);
    ownsDb = true;
  }
  prepareSchema(sqlite);
  const keyBuf = resolveSecretsKey(opts);

  const stmtList = sqlite.prepare(
    'SELECT * FROM arena_personal_sources WHERE owner = ? ORDER BY created_at ASC',
  );
  const stmtGet = sqlite.prepare(
    'SELECT * FROM arena_personal_sources WHERE id = ? AND owner = ?',
  );
  const stmtInsert = sqlite.prepare(`
    INSERT INTO arena_personal_sources (
      id, owner, name, transport, endpoint_url, auth_mode,
      encrypted_secrets, s3_config_json, player_config_json,
      manifest_cache_json, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdate = sqlite.prepare(`
    UPDATE arena_personal_sources SET
      name = ?, transport = ?, endpoint_url = ?, auth_mode = ?,
      encrypted_secrets = ?, s3_config_json = ?, player_config_json = ?,
      manifest_cache_json = ?, enabled = ?, updated_at = ?
    WHERE id = ? AND owner = ?
  `);
  const stmtDelete = sqlite.prepare(
    'DELETE FROM arena_personal_sources WHERE id = ? AND owner = ?',
  );
  const stmtUpdateManifest = sqlite.prepare(
    'UPDATE arena_personal_sources SET manifest_cache_json = ?, updated_at = ? WHERE id = ? AND owner = ?',
  );

  return {
    listByOwner(owner) {
      return stmtList.all(owner).map(toPublicRecord);
    },

    getByOwner(owner, id) {
      return toPublicRecord(stmtGet.get(id, owner));
    },

    getRawByOwner(owner, id) {
      const row = stmtGet.get(id, owner);
      if (!row) return null;
      let secret = null;
      if (row.encrypted_secrets) {
        const decrypted = decryptSecret(row.encrypted_secrets, keyBuf);
        secret = parseJsonSafe(decrypted) ?? { value: decrypted };
      }
      return {
        record: toPublicRecord(row),
        secret,
      };
    },

    create(owner, input, { allowLocal = false } = {}) {
      const name = typeof input?.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 120) fail(400, 'Source name must be 1–120 characters');

      const transport = input?.transport;
      if (!TRANSPORTS.has(transport)) fail(400, 'Transport must be "api" or "s3"');

      let endpointUrl = null;
      let authMode;
      let s3Config = null;
      let secretInput = input?.secret;

      if (transport === 'api') {
        authMode = input?.authMode || 'none';
        if (!API_AUTH_MODES.has(authMode)) fail(400, 'Invalid API authMode');
        if (!input?.endpointUrl) fail(400, 'endpointUrl is required for API sources');
        assertSafeUrl(input.endpointUrl, { allowLocal });
        endpointUrl = input.endpointUrl.trim().replace(/\/+$/, '');
      } else {
        authMode = input?.authMode || 'sigv4';
        if (!S3_AUTH_MODES.has(authMode)) fail(400, 'S3 sources must use sigv4 authMode');
        const sanitized = sanitizeS3Config(input?.s3Config, { allowLocal });
        s3Config = sanitized.config;
        if (!s3Config) fail(400, 's3Config is required for S3 sources');
        endpointUrl = s3Config.endpoint || null;
        if (!secretInput && sanitized.extractedSecret) {
          secretInput = sanitized.extractedSecret;
        }
      }

      const serializedSecret =
        secretInput !== undefined ? serializeSecretPayload(secretInput, transport) : null;
      const encryptedSecrets = serializedSecret ? encryptSecret(serializedSecret, keyBuf) : null;
      const playerConfig = normalizePlayerConfig(input?.playerConfig);
      const enabled = typeof input?.enabled === 'boolean' ? input.enabled : true;
      const id = randomUUID();
      const now = new Date().toISOString();

      stmtInsert.run(
        id,
        owner,
        name,
        transport,
        endpointUrl,
        authMode,
        encryptedSecrets,
        s3Config ? JSON.stringify(s3Config) : null,
        JSON.stringify(playerConfig),
        null,
        enabled ? 1 : 0,
        now,
        now,
      );
      return toPublicRecord(stmtGet.get(id, owner));
    },

    update(owner, id, patch, { allowLocal = false } = {}) {
      const existing = stmtGet.get(id, owner);
      if (!existing) return null;

      const name =
        patch?.name !== undefined
          ? typeof patch.name === 'string' && patch.name.trim() && patch.name.trim().length <= 120
            ? patch.name.trim()
            : fail(400, 'Source name must be 1–120 characters')
          : existing.name;

      const transport =
        patch?.transport !== undefined
          ? TRANSPORTS.has(patch.transport)
            ? patch.transport
            : fail(400, 'Transport must be "api" or "s3"')
          : existing.transport;

      let endpointUrl = existing.endpoint_url;
      let authMode = patch?.authMode !== undefined ? patch.authMode : existing.auth_mode;
      let s3Config = parseJsonSafe(existing.s3_config_json);
      let secretInput = patch?.secret;

      if (transport === 'api') {
        if (!API_AUTH_MODES.has(authMode)) fail(400, 'Invalid API authMode');
        if (patch?.endpointUrl !== undefined) {
          assertSafeUrl(patch.endpointUrl, { allowLocal });
          endpointUrl = patch.endpointUrl.trim().replace(/\/+$/, '');
        }
        s3Config = null;
      } else {
        if (!S3_AUTH_MODES.has(authMode)) authMode = 'sigv4';
        if (patch?.s3Config !== undefined) {
          const sanitized = sanitizeS3Config(patch.s3Config, { allowLocal });
          s3Config = sanitized.config;
          endpointUrl = s3Config.endpoint || null;
          if (secretInput === undefined && sanitized.extractedSecret) {
            secretInput = sanitized.extractedSecret;
          }
        }
      }

      let encryptedSecrets = existing.encrypted_secrets;
      if (secretInput !== undefined) {
        const serialized = serializeSecretPayload(secretInput, transport);
        encryptedSecrets = serialized ? encryptSecret(serialized, keyBuf) : null;
      }

      const currentPlayerConfig = normalizePlayerConfig(parseJsonSafe(existing.player_config_json));
      const playerConfig =
        patch?.playerConfig !== undefined
          ? normalizePlayerConfig({ ...currentPlayerConfig, ...patch.playerConfig })
          : currentPlayerConfig;

      const manifestCacheJson =
        patch?.manifestCache !== undefined
          ? patch.manifestCache
            ? JSON.stringify(patch.manifestCache)
            : null
          : existing.manifest_cache_json;

      const enabled = typeof patch?.enabled === 'boolean' ? patch.enabled : Boolean(existing.enabled);
      const now = new Date().toISOString();

      stmtUpdate.run(
        name,
        transport,
        endpointUrl,
        authMode,
        encryptedSecrets,
        s3Config ? JSON.stringify(s3Config) : null,
        JSON.stringify(playerConfig),
        manifestCacheJson,
        enabled ? 1 : 0,
        now,
        id,
        owner,
      );
      return toPublicRecord(stmtGet.get(id, owner));
    },

    updateManifestCache(owner, id, manifest) {
      const now = new Date().toISOString();
      const res = stmtUpdateManifest.run(manifest ? JSON.stringify(manifest) : null, now, id, owner);
      return res.changes > 0;
    },

    remove(owner, id) {
      const res = stmtDelete.run(id, owner);
      return res.changes > 0;
    },

    close() {
      if (ownsDb) sqlite.close();
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP Route Handler
// ---------------------------------------------------------------------------

async function readJsonBody(req, { limit = 65_536, optional = false } = {}) {
  const ct = req.headers?.['content-type'] || '';
  if (!ct && optional) return {};
  if (!/^application\/json(?:;|$)/i.test(ct)) {
    if (optional) return {};
    fail(415, 'JSON required');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, 'Request too large');
    chunks.push(chunk);
  }
  if (!chunks.length && optional) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // fall through
  }
  fail(400, 'Invalid JSON');
}

function buildApiAuthHeaders(authMode, secret) {
  if (!secret || authMode === 'none') return {};
  if (authMode === 'bearer') {
    const token = secret.token || secret.value || '';
    return token ? { Authorization: `Bearer ${token}` } : {};
  }
  if (authMode === 'api-key') {
    const key = secret.apiKey || secret.value || '';
    return key ? { 'X-API-Key': key } : {};
  }
  if (authMode === 'basic') {
    const raw =
      secret.username !== undefined
        ? `${secret.username}:${secret.password ?? ''}`
        : secret.value || '';
    return raw ? { Authorization: `Basic ${Buffer.from(raw, 'utf8').toString('base64')}` } : {};
  }
  return {};
}

function validateManifestShape(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail(400, 'Manifest must be a JSON object');
  }
  if (manifest.specVersion && manifest.specVersion !== 'agdl/1.0') {
    fail(400, `Unsupported AGDL specVersion: ${manifest.specVersion}`);
  }
  return manifest;
}

export async function personalSourceRoutes({
  user,
  req,
  res,
  path,
  send,
  store,
  fetchImpl = globalThis.fetch,
  allowLocal = process.env.NODE_ENV !== 'production',
}) {
  if (!/^personal-sources(?:\/|$)/.test(path)) return false;
  if (!user?.id) fail(401, 'Wallet sign in required');

  const owner = user.id;
  const method = req.method;

  // GET /api/v1/personal-sources
  if (path === 'personal-sources' && method === 'GET') {
    send(200, { items: store.listByOwner(owner) });
    return true;
  }

  // POST /api/v1/personal-sources
  if (path === 'personal-sources' && method === 'POST') {
    const body = await readJsonBody(req);
    const item = store.create(owner, body, { allowLocal });
    send(201, { item });
    return true;
  }

  // Item routes: PATCH/DELETE /api/v1/personal-sources/:id
  const itemMatch = /^personal-sources\/([\w-]+)$/.exec(path);
  if (itemMatch) {
    const id = itemMatch[1];
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const item = store.update(owner, id, body, { allowLocal });
      if (!item) fail(404, 'Personal source not found');
      send(200, { item });
      return true;
    }
    if (method === 'DELETE') {
      if (!store.remove(owner, id)) fail(404, 'Personal source not found');
      send(200, { ok: true, id });
      return true;
    }
    fail(405, 'Method not allowed');
  }

  // Action routes: /api/v1/personal-sources/:id/<action>
  const actionMatch = /^personal-sources\/([\w-]+)\/(test|s3-sign|client-auth)$/.exec(path);
  if (!actionMatch) fail(404, 'Not found');

  const [, id, action] = actionMatch;

  // POST /api/v1/personal-sources/:id/test
  if (action === 'test' && method === 'POST') {
    const raw = store.getRawByOwner(owner, id);
    if (!raw) fail(404, 'Personal source not found');
    const body = await readJsonBody(req, { optional: true });
    const { record, secret } = raw;

    if (record.transport === 's3') {
      const cfg = record.s3Config;
      const accessKeyId = secret?.accessKeyId || cfg?.accessKeyId;
      const secretAccessKey = secret?.secretAccessKey;
      if (!cfg?.bucket || !accessKeyId || !secretAccessKey) {
        send(200, { ok: false, manifest: null, error: 'S3 bucket and credentials are required' });
        return true;
      }
      if (cfg.endpoint) assertSafeUrl(cfg.endpoint, { allowLocal });
      try {
        const signedUrl = presignS3GetUrl({
          endpoint: cfg.endpoint,
          bucket: cfg.bucket,
          region: cfg.region,
          prefix: cfg.prefix,
          forcePathStyle: cfg.forcePathStyle,
          accessKeyId,
          secretAccessKey,
          sessionToken: secret?.sessionToken,
          key: 'manifest.json',
          expiresIn: 300,
        });
        const response = await fetchImpl(signedUrl, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          send(200, {
            ok: false,
            manifest: null,
            error: `S3 manifest fetch failed (HTTP ${response.status})`,
          });
          return true;
        }
        const manifest = validateManifestShape(await response.json());
        store.updateManifestCache(owner, id, manifest);
        send(200, { ok: true, manifest });
        return true;
      } catch (err) {
        send(200, { ok: false, manifest: null, error: err?.message || 'S3 connection failed' });
        return true;
      }
    }

    // API transport
    if (body?.manifest) {
      const manifest = validateManifestShape(body.manifest);
      store.updateManifestCache(owner, id, manifest);
      send(200, { ok: true, manifest });
      return true;
    }

    assertSafeUrl(record.endpointUrl, { allowLocal });
    try {
      const manifestUrl = `${record.endpointUrl.replace(/\/+$/, '')}/v1/manifest.json`;
      const headers = buildApiAuthHeaders(record.authMode, secret);
      const response = await fetchImpl(manifestUrl, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        send(200, {
          ok: false,
          manifest: null,
          error: `API manifest fetch failed (HTTP ${response.status})`,
        });
        return true;
      }
      const manifest = validateManifestShape(await response.json());
      store.updateManifestCache(owner, id, manifest);
      send(200, { ok: true, manifest });
      return true;
    } catch (err) {
      send(200, { ok: false, manifest: null, error: err?.message || 'API connection failed' });
      return true;
    }
  }

  // POST /api/v1/personal-sources/:id/s3-sign
  if (action === 's3-sign' && method === 'POST') {
    const raw = store.getRawByOwner(owner, id);
    if (!raw) fail(404, 'Personal source not found');
    const { record, secret } = raw;
    if (record.transport !== 's3') {
      fail(400, 's3-sign is only supported for S3 sources');
    }
    const body = await readJsonBody(req);
    if (!Array.isArray(body.keys) || body.keys.length === 0 || body.keys.length > 100) {
      fail(400, 'Provide between 1 and 100 keys to sign');
    }
    const cfg = record.s3Config;
    const accessKeyId = secret?.accessKeyId || cfg?.accessKeyId;
    const secretAccessKey = secret?.secretAccessKey;
    if (!cfg?.bucket || !accessKeyId || !secretAccessKey) {
      fail(400, 'S3 bucket and credentials are not configured');
    }
    if (cfg.endpoint) assertSafeUrl(cfg.endpoint, { allowLocal });

    const ttlSec = 900;
    const now = new Date();
    const urls = {};
    for (const key of body.keys) {
      urls[key] = presignS3GetUrl({
        endpoint: cfg.endpoint,
        bucket: cfg.bucket,
        region: cfg.region,
        prefix: cfg.prefix,
        forcePathStyle: cfg.forcePathStyle,
        accessKeyId,
        secretAccessKey,
        sessionToken: secret?.sessionToken,
        key,
        expiresIn: ttlSec,
        now,
      });
    }
    send(200, {
      urls,
      expiresAt: new Date(now.getTime() + ttlSec * 1000).toISOString(),
    });
    return true;
  }

  // GET /api/v1/personal-sources/:id/client-auth
  if (action === 'client-auth' && method === 'GET') {
    const raw = store.getRawByOwner(owner, id);
    if (!raw) fail(404, 'Personal source not found');
    const { record, secret } = raw;
    if (record.transport !== 'api') {
      fail(403, 'Client auth is only available for API transport');
    }
    res?.setHeader?.('Cache-Control', 'no-store');
    send(200, {
      authMode: record.authMode,
      headers: buildApiAuthHeaders(record.authMode, secret),
    });
    return true;
  }

  fail(405, 'Method not allowed');
}
