import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import postgres from 'postgres';

const DEFAULT_DB_PATH = resolve(process.cwd(), '.arena-data/splats.sqlite');
const DEFAULT_STORAGE_DIR = resolve(process.cwd(), '.arena-data/splats');

export const ALLOWED_SPLAT_FORMATS = new Set([
  'spz',
  'sog',
  'ply',
  'splat',
  'ksplat',
]);
export const ALLOWED_VISIBILITIES = new Set(['public', 'unlisted', 'private']);
export const MAX_SPLAT_UPLOAD_BYTES = 40 * 1024 * 1024; // 40 MB
const MAX_THUMB_BYTES = 512 * 1024; // 512 KB
const MAX_JSON_BYTES = 32 * 1024;

const reject = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

function short(value, max) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max)
    : '';
}

function sha256(str) {
  return createHash('sha256').update(String(str)).digest('hex');
}

function clampCoord(val, min, max, label) {
  const n = Number(val);
  if (val == null || !String(val).trim() || !Number.isFinite(n) || n < min || n > max) {
    reject(400, `Invalid ${label}`);
  }
  return Math.round(n * 1e6) / 1e6;
}

function optionalFinite(val, min, max, fallback = 0) {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeFormat(raw, fileName = '') {
  let fmt = short(raw, 12).toLowerCase().replace(/^\./, '');
  if (!fmt && fileName) {
    const m = /\.([a-z0-9]+)$/i.exec(String(fileName).trim());
    if (m) fmt = m[1].toLowerCase();
  }
  if (!ALLOWED_SPLAT_FORMATS.has(fmt)) {
    reject(
      400,
      'Unsupported splat format. Use .spz, .sog, .ply, .splat, or .ksplat',
    );
  }
  return fmt;
}

function sanitizeVisibility(raw) {
  const v = short(raw, 16).toLowerCase() || 'public';
  return ALLOWED_VISIBILITIES.has(v) ? v : 'public';
}

function sanitizeIsoTime(raw) {
  const s = short(raw, 40);
  if (!s) return new Date().toISOString();
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : new Date().toISOString();
}

function sanitizeExternalUrl(raw) {
  const s = short(raw, 2000);
  if (!s) reject(400, 'Asset URL is required');
  let u;
  try {
    u = new URL(s);
  } catch {
    reject(400, 'Invalid asset URL');
  }
  if (u.protocol !== 'https:') {
    reject(400, 'External splat URLs must use HTTPS');
  }
  if (u.username || u.password) {
    reject(400, 'Credentials in URL are not allowed');
  }
  return u.href;
}

function parseCameraPose(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { flipY: false };
  }
  const pose = { flipY: Boolean(raw.flipY) };
  for (const key of ['eye', 'target']) {
    if (
      Array.isArray(raw[key]) &&
      raw[key].length === 3 &&
      raw[key].every((n) => Number.isFinite(Number(n)))
    ) {
      pose[key] = raw[key].map((n) => Math.round(Number(n) * 1000) / 1000);
    }
  }
  return pose;
}

/**
 * Inspect uploaded splat binary bytes to validate file type and extract splat count
 * where headers make it available.
 */
export function validateSplatBuffer(format, buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    reject(400, 'Uploaded splat file is empty or truncated');
  }
  if (buf.length > MAX_SPLAT_UPLOAD_BYTES) {
    reject(413, 'Splat file exceeds 40 MB limit');
  }
  let splatCount = null;

  if (format === 'ply') {
    const head = buf.subarray(0, Math.min(buf.length, 4096)).toString('ascii');
    if (!/^ply\r?\n/.test(head)) {
      reject(400, 'Invalid PLY file: missing ply header');
    }
    const m = /element\s+vertex\s+(\d+)/i.exec(head);
    if (m) {
      splatCount = Number(m[1]);
      if (!Number.isSafeInteger(splatCount) || splatCount <= 0) {
        reject(400, 'Invalid PLY vertex count');
      }
    }
  } else if (format === 'spz') {
    const isGzip = buf[0] === 0x1f && buf[1] === 0x8b;
    const isNgsp =
      (buf[0] === 0x4e && buf[1] === 0x47 && buf[2] === 0x53 && buf[3] === 0x50) ||
      (buf[0] === 0x50 && buf[1] === 0x53 && buf[2] === 0x47 && buf[3] === 0x4e);
    if (!isGzip && !isNgsp) {
      reject(400, 'Invalid SPZ file: expected gzip or NGSP header');
    }
  } else if (format === 'sog') {
    const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
    const trimmed = buf.subarray(0, 16).toString('utf8').trimStart();
    const isJson = trimmed.startsWith('{');
    if (!isZip && !isJson) {
      reject(400, 'Invalid SOG file: expected .sog archive or JSON bundle');
    }
  } else if (format === 'splat') {
    if (buf.length < 32 || buf.length % 32 !== 0) {
      reject(400, 'Invalid .splat file: byte length must be a multiple of 32');
    }
    splatCount = buf.length / 32;
  } else if (format === 'ksplat') {
    if (buf.length < 64) {
      reject(400, 'Invalid .ksplat file');
    }
  }

  return { splatCount, fileBytes: buf.length };
}

function validateThumbBuffer(mimeType, buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) reject(400, 'Invalid thumbnail');
  if (buf.length > MAX_THUMB_BYTES) reject(413, 'Thumbnail exceeds 512 KB limit');
  if (mimeType === 'image/png') {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
      return 'png';
  } else if (mimeType === 'image/jpeg') {
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  } else if (mimeType === 'image/webp') {
    if (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    )
      return 'webp';
  }
  reject(415, 'Thumbnail must be a valid PNG, JPEG, or WebP image');
}

export const CURATED_DEMO_SPLATS = Object.freeze([
  {
    id: 'splat_tokyo_tower',
    ownerWallet: null,
    creatorName: 'AlphaArena Curated',
    title: 'Tokyo Tower & Minato Night',
    description:
      'Interactive 3D Gaussian Splat of Tokyo Tower and glowing Minato skyline avenues. Orbit or switch to WASD Fly in fullscreen.',
    placeName: 'Minato City, Tokyo, Japan',
    lat: 35.6586,
    lon: 139.7454,
    altM: 42,
    headingDeg: 18,
    visibility: 'public',
    sourceKind: 'curated',
    engine: 'arena-demo-3dgs',
    format: 'ply',
    assetUrl: '/splats/tokyo-tower-shibuya.ply',
    storageKey: null,
    thumbKey: null,
    fileBytes: 183928,
    splatCount: 3278,
    cameraPose: { eye: [4.2, 3.0, 5.2], target: [0, 2.1, 0], flipY: false },
    capturedAt: '2026-12-15T12:00:00.000Z',
    isCurated: true,
  },
  {
    id: 'splat_golden_gate',
    ownerWallet: null,
    creatorName: 'AlphaArena Curated',
    title: 'Golden Gate Bridge Span',
    description:
      'International Orange suspension towers, catenary cables, bay ripples, and Marin coastal fog in 3D Gaussian Splats.',
    placeName: 'San Francisco Bay, California, USA',
    lat: 37.8199,
    lon: -122.4783,
    altM: 65,
    headingDeg: 112,
    visibility: 'public',
    sourceKind: 'curated',
    engine: 'arena-demo-3dgs',
    format: 'ply',
    assetUrl: '/splats/golden-gate-san-francisco.ply',
    storageKey: null,
    thumbKey: null,
    fileBytes: 108384,
    splatCount: 1929,
    cameraPose: { eye: [3.4, 2.5, 5.4], target: [0, 1.4, 0], flipY: false },
    capturedAt: '2026-12-18T19:30:00.000Z',
    isCurated: true,
  },
  {
    id: 'splat_giza_plateau',
    ownerWallet: null,
    creatorName: 'AlphaArena Curated',
    title: 'Giza Plateau Pyramids',
    description:
      'Limestone steps of the Great Pyramid, companion pyramids, and twilight desert dunes rendered as navigable 3D Gaussians.',
    placeName: 'Giza Necropolis, Egypt',
    lat: 29.9792,
    lon: 31.1342,
    altM: 110,
    headingDeg: 240,
    visibility: 'public',
    sourceKind: 'curated',
    engine: 'arena-demo-3dgs',
    format: 'ply',
    assetUrl: '/splats/giza-pyramid-cairo.ply',
    storageKey: null,
    thumbKey: null,
    fileBytes: 233264,
    splatCount: 4159,
    cameraPose: { eye: [4.5, 2.6, 4.6], target: [0, 1.0, 0], flipY: false },
    capturedAt: '2026-12-20T16:15:00.000Z',
    isCurated: true,
  },
]);

function rowToSplat(row, viewerWallet = null) {
  let cameraPose = { flipY: false };
  if (row.camera_pose_json) {
    try {
      cameraPose = JSON.parse(row.camera_pose_json);
    } catch {
      // default
    }
  }
  const id = row.id;
  const assetUrl = row.storage_key
    ? `/api/v1/splats/${encodeURIComponent(id)}/asset`
    : row.asset_url;
  const thumbUrl = row.thumb_key
    ? `/api/v1/splats/${encodeURIComponent(id)}/thumb`
    : null;
  const ownerWallet = row.owner_wallet || null;
  const isCurated = Boolean(row.is_curated);

  return {
    id,
    ownerWallet,
    creatorName: row.creator_name || (ownerWallet ? `${ownerWallet.slice(0, 6)}…${ownerWallet.slice(-4)}` : 'Explorer'),
    title: row.title,
    description: row.description || '',
    placeName: row.place_name || '',
    lat: Number(row.lat),
    lon: Number(row.lon),
    altM: Number(row.alt_m || 0),
    headingDeg: Number(row.heading_deg || 0),
    visibility: row.visibility || 'public',
    sourceKind: row.source_kind || 'upload',
    engine: row.engine || 'user-upload',
    format: row.format,
    assetUrl,
    thumbUrl,
    fileBytes: row.file_bytes != null ? Number(row.file_bytes) : null,
    splatCount: row.splat_count != null ? Number(row.splat_count) : null,
    cameraPose,
    capturedAt: row.captured_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isCurated,
    canManage:
      !isCurated &&
      Boolean(viewerWallet && ownerWallet && viewerWallet.toLowerCase() === ownerWallet.toLowerCase()),
  };
}

function createSqliteStore(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS arena_splats (
      id TEXT PRIMARY KEY,
      owner_wallet TEXT,
      edit_token_hash TEXT,
      creator_name TEXT NOT NULL DEFAULT 'Explorer',
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      place_name TEXT NOT NULL DEFAULT '',
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      alt_m REAL NOT NULL DEFAULT 0,
      heading_deg REAL NOT NULL DEFAULT 0,
      visibility TEXT NOT NULL DEFAULT 'public',
      source_kind TEXT NOT NULL DEFAULT 'upload',
      engine TEXT NOT NULL DEFAULT 'user-upload',
      format TEXT NOT NULL,
      asset_url TEXT,
      storage_key TEXT,
      thumb_key TEXT,
      file_bytes INTEGER,
      splat_count INTEGER,
      camera_pose_json TEXT NOT NULL DEFAULT '{}',
      captured_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      is_curated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_arena_splats_vis_created
      ON arena_splats(visibility, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_arena_splats_geo
      ON arena_splats(lat, lon);
  `);

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO arena_splats (
      id, owner_wallet, edit_token_hash, creator_name, title, description, place_name,
      lat, lon, alt_m, heading_deg, visibility, source_kind, engine, format,
      asset_url, storage_key, thumb_key, file_bytes, splat_count, camera_pose_json,
      captured_at, created_at, updated_at, is_curated
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
  `);

  for (const seed of CURATED_DEMO_SPLATS) {
    const now = seed.capturedAt;
    insertStmt.run(
      seed.id,
      null,
      null,
      seed.creatorName,
      seed.title,
      seed.description,
      seed.placeName,
      seed.lat,
      seed.lon,
      seed.altM,
      seed.headingDeg,
      seed.visibility,
      seed.sourceKind,
      seed.engine,
      seed.format,
      seed.assetUrl,
      null,
      null,
      seed.fileBytes,
      seed.splatCount,
      JSON.stringify(seed.cameraPose),
      seed.capturedAt,
      now,
      now,
      1,
    );
  }

  return {
    async list({ viewerWallet = null, bbox = null, mine = false, limit = 200 } = {}) {
      const clauses = [];
      const args = [];
      if (mine && viewerWallet) {
        clauses.push('LOWER(owner_wallet) = LOWER(?)');
        args.push(viewerWallet);
      } else if (viewerWallet) {
        clauses.push("(visibility = 'public' OR LOWER(owner_wallet) = LOWER(?))");
        args.push(viewerWallet);
      } else {
        clauses.push("visibility = 'public'");
      }
      if (bbox) {
        const [w, s, e, n] = bbox;
        clauses.push('lat >= ? AND lat <= ?');
        args.push(s, n);
        if (w <= e) {
          clauses.push('lon >= ? AND lon <= ?');
          args.push(w, e);
        } else {
          clauses.push('(lon >= ? OR lon <= ?)');
          args.push(w, e);
        }
      }
      const lim = Math.max(1, Math.min(500, Math.round(Number(limit) || 200)));
      const sql = `SELECT * FROM arena_splats WHERE ${clauses.join(' AND ')} ORDER BY is_curated DESC, created_at DESC LIMIT ?`;
      return db
        .prepare(sql)
        .all(...args, lim)
        .map((r) => rowToSplat(r, viewerWallet));
    },

    async getRaw(id) {
      return db.prepare('SELECT * FROM arena_splats WHERE id = ?').get(id) || null;
    },

    async create(record) {
      db.prepare(`
        INSERT INTO arena_splats (
          id, owner_wallet, edit_token_hash, creator_name, title, description, place_name,
          lat, lon, alt_m, heading_deg, visibility, source_kind, engine, format,
          asset_url, storage_key, thumb_key, file_bytes, splat_count, camera_pose_json,
          captured_at, created_at, updated_at, is_curated
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0
        )
      `).run(
        record.id,
        record.ownerWallet,
        record.editTokenHash,
        record.creatorName,
        record.title,
        record.description,
        record.placeName,
        record.lat,
        record.lon,
        record.altM,
        record.headingDeg,
        record.visibility,
        record.sourceKind,
        record.engine,
        record.format,
        record.assetUrl,
        record.storageKey,
        record.thumbKey,
        record.fileBytes,
        record.splatCount,
        JSON.stringify(record.cameraPose || { flipY: false }),
        record.capturedAt,
        record.createdAt,
        record.updatedAt,
      );
      const saved = db.prepare('SELECT * FROM arena_splats WHERE id = ?').get(record.id);
      return rowToSplat(saved, record.ownerWallet);
    },

    async update(id, patch, viewerWallet) {
      const existing = db.prepare('SELECT * FROM arena_splats WHERE id = ?').get(id);
      if (!existing) return null;
      const updatedAt = new Date().toISOString();
      db.prepare(`
        UPDATE arena_splats
        SET title = ?, description = ?, place_name = ?, lat = ?, lon = ?, alt_m = ?,
            heading_deg = ?, visibility = ?, camera_pose_json = ?, thumb_key = ?, updated_at = ?
        WHERE id = ?
      `).run(
        patch.title ?? existing.title,
        patch.description ?? existing.description,
        patch.placeName ?? existing.place_name,
        patch.lat ?? existing.lat,
        patch.lon ?? existing.lon,
        patch.altM ?? existing.alt_m,
        patch.headingDeg ?? existing.heading_deg,
        patch.visibility ?? existing.visibility,
        patch.cameraPose ? JSON.stringify(patch.cameraPose) : existing.camera_pose_json,
        patch.thumbKey !== undefined ? patch.thumbKey : existing.thumb_key,
        updatedAt,
        id,
      );
      const saved = db.prepare('SELECT * FROM arena_splats WHERE id = ?').get(id);
      return rowToSplat(saved, viewerWallet);
    },

    async remove(id) {
      const existing = db.prepare('SELECT * FROM arena_splats WHERE id = ?').get(id);
      if (!existing) return null;
      db.prepare('DELETE FROM arena_splats WHERE id = ?').run(id);
      return existing;
    },

    async close() {
      db.close();
    },
  };
}

function createPostgresStore(databaseUrl) {
  const sql = postgres(databaseUrl, { max: 4, idle_timeout: 20 });
  let readyPromise = null;

  async function ensureSchema() {
    if (!readyPromise) {
      readyPromise = (async () => {
        await sql`
          CREATE TABLE IF NOT EXISTS arena_splats (
            id TEXT PRIMARY KEY,
            owner_wallet TEXT,
            edit_token_hash TEXT,
            creator_name TEXT NOT NULL DEFAULT 'Explorer',
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            place_name TEXT NOT NULL DEFAULT '',
            lat DOUBLE PRECISION NOT NULL,
            lon DOUBLE PRECISION NOT NULL,
            alt_m DOUBLE PRECISION NOT NULL DEFAULT 0,
            heading_deg DOUBLE PRECISION NOT NULL DEFAULT 0,
            visibility TEXT NOT NULL DEFAULT 'public',
            source_kind TEXT NOT NULL DEFAULT 'upload',
            engine TEXT NOT NULL DEFAULT 'user-upload',
            format TEXT NOT NULL,
            asset_url TEXT,
            storage_key TEXT,
            thumb_key TEXT,
            file_bytes BIGINT,
            splat_count INTEGER,
            camera_pose_json TEXT NOT NULL DEFAULT '{}',
            captured_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            is_curated BOOLEAN NOT NULL DEFAULT FALSE
          )
        `;
        await sql`
          CREATE INDEX IF NOT EXISTS idx_arena_splats_vis_created
            ON arena_splats (visibility, created_at DESC)
        `;
        for (const seed of CURATED_DEMO_SPLATS) {
          await sql`
            INSERT INTO arena_splats (
              id, owner_wallet, edit_token_hash, creator_name, title, description, place_name,
              lat, lon, alt_m, heading_deg, visibility, source_kind, engine, format,
              asset_url, storage_key, thumb_key, file_bytes, splat_count, camera_pose_json,
              captured_at, created_at, updated_at, is_curated
            ) VALUES (
              ${seed.id}, ${null}, ${null}, ${seed.creatorName}, ${seed.title},
              ${seed.description}, ${seed.placeName}, ${seed.lat}, ${seed.lon}, ${seed.altM},
              ${seed.headingDeg}, ${seed.visibility}, ${seed.sourceKind}, ${seed.engine},
              ${seed.format}, ${seed.assetUrl}, ${null}, ${null}, ${seed.fileBytes},
              ${seed.splatCount}, ${JSON.stringify(seed.cameraPose)}, ${seed.capturedAt},
              ${seed.capturedAt}, ${seed.capturedAt}, ${true}
            )
            ON CONFLICT (id) DO NOTHING
          `;
        }
      })().catch((err) => {
        readyPromise = null;
        throw err;
      });
    }
    return readyPromise;
  }

  return {
    async list({ viewerWallet = null, bbox = null, mine = false, limit = 200 } = {}) {
      await ensureSchema();
      const lim = Math.max(1, Math.min(500, Math.round(Number(limit) || 200)));
      const rows =
        mine && viewerWallet
          ? await sql`
              SELECT * FROM arena_splats
              WHERE LOWER(owner_wallet) = LOWER(${viewerWallet})
              ORDER BY is_curated DESC, created_at DESC
              LIMIT ${lim}
            `
          : viewerWallet
            ? await sql`
                SELECT * FROM arena_splats
                WHERE visibility = 'public' OR LOWER(owner_wallet) = LOWER(${viewerWallet})
                ORDER BY is_curated DESC, created_at DESC
                LIMIT ${lim}
              `
            : await sql`
                SELECT * FROM arena_splats
                WHERE visibility = 'public'
                ORDER BY is_curated DESC, created_at DESC
                LIMIT ${lim}
              `;
      const filtered = bbox
        ? rows.filter((r) => {
            const [w, s, e, n] = bbox;
            const lat = Number(r.lat);
            const lon = Number(r.lon);
            if (lat < s || lat > n) return false;
            return w <= e ? lon >= w && lon <= e : lon >= w || lon <= e;
          })
        : rows;
      return filtered.map((r) => rowToSplat(r, viewerWallet));
    },

    async getRaw(id) {
      await ensureSchema();
      const [row] = await sql`SELECT * FROM arena_splats WHERE id = ${id} LIMIT 1`;
      return row || null;
    },

    async create(record) {
      await ensureSchema();
      const [saved] = await sql`
        INSERT INTO arena_splats (
          id, owner_wallet, edit_token_hash, creator_name, title, description, place_name,
          lat, lon, alt_m, heading_deg, visibility, source_kind, engine, format,
          asset_url, storage_key, thumb_key, file_bytes, splat_count, camera_pose_json,
          captured_at, created_at, updated_at, is_curated
        ) VALUES (
          ${record.id}, ${record.ownerWallet}, ${record.editTokenHash}, ${record.creatorName},
          ${record.title}, ${record.description}, ${record.placeName}, ${record.lat},
          ${record.lon}, ${record.altM}, ${record.headingDeg}, ${record.visibility},
          ${record.sourceKind}, ${record.engine}, ${record.format}, ${record.assetUrl},
          ${record.storageKey}, ${record.thumbKey}, ${record.fileBytes}, ${record.splatCount},
          ${JSON.stringify(record.cameraPose || { flipY: false })}, ${record.capturedAt},
          ${record.createdAt}, ${record.updatedAt}, ${false}
        )
        RETURNING *
      `;
      return rowToSplat(saved, record.ownerWallet);
    },

    async update(id, patch, viewerWallet) {
      await ensureSchema();
      const existing = await this.getRaw(id);
      if (!existing) return null;
      const updatedAt = new Date().toISOString();
      const [saved] = await sql`
        UPDATE arena_splats
        SET title = ${patch.title ?? existing.title},
            description = ${patch.description ?? existing.description},
            place_name = ${patch.placeName ?? existing.place_name},
            lat = ${patch.lat ?? existing.lat},
            lon = ${patch.lon ?? existing.lon},
            alt_m = ${patch.altM ?? existing.alt_m},
            heading_deg = ${patch.headingDeg ?? existing.heading_deg},
            visibility = ${patch.visibility ?? existing.visibility},
            camera_pose_json = ${patch.cameraPose ? JSON.stringify(patch.cameraPose) : existing.camera_pose_json},
            thumb_key = ${patch.thumbKey !== undefined ? patch.thumbKey : existing.thumb_key},
            updated_at = ${updatedAt}
        WHERE id = ${id}
        RETURNING *
      `;
      return rowToSplat(saved, viewerWallet);
    },

    async remove(id) {
      await ensureSchema();
      const [removed] = await sql`DELETE FROM arena_splats WHERE id = ${id} RETURNING *`;
      return removed || null;
    },

    async close() {
      await sql.end({ timeout: 2 });
    },
  };
}

async function readBinaryBody(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) reject(413, `Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, maxBytes = MAX_JSON_BYTES) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    reject(415, 'JSON required');
  }
  const buf = await readBinaryBody(req, maxBytes);
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // handled below
  }
  reject(400, 'Invalid JSON');
}

function isProductionUploadAuthRequired(req, env) {
  if (env.ARENA_SPLATS_ALLOW_ANON === '1') return false;
  if (env.ARENA_SPLATS_REQUIRE_AUTH === '1') return true;
  const host = String(req.headers.host || '').toLowerCase();
  const isLocal =
    host.startsWith('localhost') ||
    host.startsWith('127.0.0.1') ||
    host.startsWith('[::1]');
  return !isLocal && String(env.ARENA_ORIGIN || '').startsWith('https:');
}

function canMutateRow(row, viewerWallet, editToken) {
  if (!row || row.is_curated) return false;
  if (
    viewerWallet &&
    row.owner_wallet &&
    viewerWallet.toLowerCase() === String(row.owner_wallet).toLowerCase()
  ) {
    return true;
  }
  if (editToken && row.edit_token_hash && sha256(editToken) === row.edit_token_hash) {
    return true;
  }
  return false;
}

function streamFileWithRange(req, res, filePath, contentType) {
  if (!existsSync(filePath)) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'asset_not_found' }));
    return;
  }
  const stat = statSync(filePath);
  const total = stat.size;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  if (req.method === 'HEAD') {
    res.setHeader('Content-Length', String(total));
    res.statusCode = 200;
    res.end();
    return;
  }

  const range = req.headers.range;
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    const [startRaw, endRaw] = range.slice(6).split('-');
    const start = startRaw ? Number(startRaw) : Math.max(0, total - Number(endRaw));
    const end = startRaw && endRaw ? Math.min(total - 1, Number(endRaw)) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${total}`);
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(end - start + 1));
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', String(total));
  createReadStream(filePath).pipe(res);
}

/**
 * Create the `/api/v1/splats*` HTTP handler for geolocated 3D Gaussian Splats.
 */
export function createSplatsHandler({
  databaseUrl = process.env.DATABASE_URL || '',
  dbPath = process.env.ARENA_SPLATS_DB || DEFAULT_DB_PATH,
  storageDir = process.env.ARENA_SPLATS_DIR || DEFAULT_STORAGE_DIR,
  resolveUser = async () => null,
  env = process.env,
} = {}) {
  const store = databaseUrl
    ? createPostgresStore(databaseUrl)
    : createSqliteStore(dbPath);
  const absStorageDir = resolve(storageDir);
  mkdirSync(absStorageDir, { recursive: true });

  const resolveStorageFile = (key) => {
    if (!key || !/^[a-zA-Z0-9._-]+$/.test(key)) return null;
    return resolve(absStorageDir, key);
  };

  const handle = async (req, res, routePath, send) => {
    if (routePath !== 'splats' && !routePath.startsWith('splats/')) return false;
    const url = new URL(req.url, 'http://localhost');
    const params = url.searchParams;
    const method = req.method || 'GET';

    try {
      const user = await resolveUser(req).catch(() => null);
      const viewerWallet = user?.address || null;
      const editToken = short(req.headers['x-splat-edit-token'] || '', 128);

      // GET /api/v1/splats — list public + caller's own splats
      if (routePath === 'splats' && method === 'GET') {
        let bbox = null;
        if (params.has('bbox')) {
          const parts = params.get('bbox').split(',').map(Number);
          if (
            parts.length !== 4 ||
            parts.some((n) => !Number.isFinite(n)) ||
            parts[1] < -90 ||
            parts[3] > 90 ||
            parts[1] > parts[3] ||
            Math.abs(parts[0]) > 180 ||
            Math.abs(parts[2]) > 180
          ) {
            reject(400, 'Invalid bbox');
          }
          bbox = parts;
        }
        const items = await store.list({
          viewerWallet,
          bbox,
          mine: params.get('mine') === '1',
          limit: params.get('limit') || 200,
        });
        send(200, {
          items,
          count: items.length,
          maxUploadBytes: MAX_SPLAT_UPLOAD_BYTES,
          formats: [...ALLOWED_SPLAT_FORMATS],
        });
        return true;
      }

      // POST /api/v1/splats/upload — raw binary upload (.spz/.sog/.ply/.splat/.ksplat)
      if (routePath === 'splats/upload' && method === 'POST') {
        if (!viewerWallet && isProductionUploadAuthRequired(req, env)) {
          reject(401, 'Wallet sign in required to publish splats');
        }
        const fileName = short(params.get('fileName') || '', 160);
        const format = sanitizeFormat(params.get('format') || '', fileName);
        const title = short(params.get('title') || '', 120);
        if (!title) reject(400, 'Title is required');
        const lat = clampCoord(params.get('lat'), -90, 90, 'latitude');
        const lon = clampCoord(params.get('lon'), -180, 180, 'longitude');
        const altM = optionalFinite(params.get('altM'), -500, 100000, 0);
        const headingDeg = optionalFinite(params.get('headingDeg'), 0, 360, 0);
        const visibility = sanitizeVisibility(params.get('visibility'));
        const description = short(params.get('description') || '', 600);
        const placeName = short(params.get('placeName') || '', 160);
        const creatorName =
          short(params.get('creatorName') || '', 60) ||
          (viewerWallet ? `${viewerWallet.slice(0, 6)}…${viewerWallet.slice(-4)}` : 'Explorer');
        const capturedAt = sanitizeIsoTime(params.get('capturedAt'));
        const flipY = params.get('flipY') === '1' || params.get('flipY') === 'true';

        const buf = await readBinaryBody(req, MAX_SPLAT_UPLOAD_BYTES);
        const { splatCount, fileBytes } = validateSplatBuffer(format, buf);

        const id = `splat_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const storageKey = `${id}.${format}`;
        const filePath = resolveStorageFile(storageKey);
        writeFileSync(filePath, buf);

        const issuedEditToken = viewerWallet ? null : randomBytes(24).toString('hex');
        const now = new Date().toISOString();
        const item = await store.create({
          id,
          ownerWallet: viewerWallet,
          editTokenHash: issuedEditToken ? sha256(issuedEditToken) : null,
          creatorName,
          title,
          description,
          placeName,
          lat,
          lon,
          altM,
          headingDeg,
          visibility,
          sourceKind: 'upload',
          engine: 'user-upload',
          format,
          assetUrl: null,
          storageKey,
          thumbKey: null,
          fileBytes,
          splatCount,
          cameraPose: { flipY },
          capturedAt,
          createdAt: now,
          updatedAt: now,
        });

        send(201, {
          item,
          ...(issuedEditToken ? { editToken: issuedEditToken } : {}),
        });
        return true;
      }

      // POST /api/v1/splats — register an external HTTPS .spz/.sog/.ply URL
      if (routePath === 'splats' && method === 'POST') {
        if (!viewerWallet && isProductionUploadAuthRequired(req, env)) {
          reject(401, 'Wallet sign in required to publish splats');
        }
        const body = await readJsonBody(req);
        const title = short(body.title, 120);
        if (!title) reject(400, 'Title is required');
        const assetUrl = sanitizeExternalUrl(body.assetUrl);
        const format = sanitizeFormat(body.format || '', assetUrl);
        const lat = clampCoord(body.lat, -90, 90, 'latitude');
        const lon = clampCoord(body.lon, -180, 180, 'longitude');
        const altM = optionalFinite(body.altM, -500, 100000, 0);
        const headingDeg = optionalFinite(body.headingDeg, 0, 360, 0);
        const visibility = sanitizeVisibility(body.visibility);
        const description = short(body.description || '', 600);
        const placeName = short(body.placeName || '', 160);
        const creatorName =
          short(body.creatorName || '', 60) ||
          (viewerWallet ? `${viewerWallet.slice(0, 6)}…${viewerWallet.slice(-4)}` : 'Explorer');
        const capturedAt = sanitizeIsoTime(body.capturedAt);
        const cameraPose = parseCameraPose(body.cameraPose);
        const splatCount =
          body.splatCount != null && Number.isFinite(Number(body.splatCount))
            ? Math.max(1, Math.round(Number(body.splatCount)))
            : null;

        const id = `splat_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const issuedEditToken = viewerWallet ? null : randomBytes(24).toString('hex');
        const now = new Date().toISOString();

        const item = await store.create({
          id,
          ownerWallet: viewerWallet,
          editTokenHash: issuedEditToken ? sha256(issuedEditToken) : null,
          creatorName,
          title,
          description,
          placeName,
          lat,
          lon,
          altM,
          headingDeg,
          visibility,
          sourceKind: 'external-url',
          engine: 'external-https',
          format,
          assetUrl,
          storageKey: null,
          thumbKey: null,
          fileBytes: null,
          splatCount,
          cameraPose,
          capturedAt,
          createdAt: now,
          updatedAt: now,
        });

        send(201, {
          item,
          ...(issuedEditToken ? { editToken: issuedEditToken } : {}),
        });
        return true;
      }

      // Routes with :id
      const match = /^splats\/([a-zA-Z0-9_-]{4,64})(?:\/(asset|thumb))?$/.exec(routePath);
      if (!match) {
        send(404, { error: 'not_found' });
        return true;
      }
      const [, id, sub] = match;
      const row = await store.getRaw(id);
      if (!row) {
        send(404, { error: 'not_found' });
        return true;
      }
      const isPrivate = row.visibility === 'private';
      const isOwner =
        Boolean(
          viewerWallet &&
            row.owner_wallet &&
            viewerWallet.toLowerCase() === String(row.owner_wallet).toLowerCase(),
        ) || Boolean(editToken && row.edit_token_hash && sha256(editToken) === row.edit_token_hash);

      if (isPrivate && !isOwner) {
        send(404, { error: 'not_found' });
        return true;
      }

      // GET/HEAD /api/v1/splats/:id/asset
      if (sub === 'asset') {
        if (method !== 'GET' && method !== 'HEAD') {
          res.setHeader('Allow', 'GET, HEAD');
          send(405, { error: 'method_not_allowed' });
          return true;
        }
        const filePath = resolveStorageFile(row.storage_key);
        if (!filePath) {
          send(404, { error: 'asset_not_stored_locally' });
          return true;
        }
        streamFileWithRange(req, res, filePath, 'application/octet-stream');
        return true;
      }

      // GET/HEAD/PUT /api/v1/splats/:id/thumb
      if (sub === 'thumb') {
        if (method === 'GET' || method === 'HEAD') {
          const thumbPath = resolveStorageFile(row.thumb_key);
          if (!thumbPath) {
            send(404, { error: 'thumb_not_found' });
            return true;
          }
          const ext = row.thumb_key.split('.').pop();
          const mime =
            ext === 'png' ? 'image/png' : ext === 'jpg' ? 'image/jpeg' : 'image/webp';
          streamFileWithRange(req, res, thumbPath, mime);
          return true;
        }
        if (method === 'PUT') {
          if (!canMutateRow(row, viewerWallet, editToken)) {
            reject(403, 'Not authorized to update thumbnail');
          }
          const mime = String(req.headers['content-type'] || '')
            .split(';')[0]
            .trim()
            .toLowerCase();
          const buf = await readBinaryBody(req, MAX_THUMB_BYTES);
          const ext = validateThumbBuffer(mime, buf);
          const thumbKey = `${id}.thumb.${ext}`;
          writeFileSync(resolveStorageFile(thumbKey), buf);
          const item = await store.update(id, { thumbKey }, viewerWallet);
          send(200, { item });
          return true;
        }
        res.setHeader('Allow', 'GET, HEAD, PUT');
        send(405, { error: 'method_not_allowed' });
        return true;
      }

      // GET /api/v1/splats/:id
      if (!sub && method === 'GET') {
        send(200, { item: rowToSplat(row, viewerWallet) });
        return true;
      }

      // PATCH /api/v1/splats/:id
      if (!sub && method === 'PATCH') {
        if (!canMutateRow(row, viewerWallet, editToken)) {
          reject(403, 'Not authorized to update this splat');
        }
        const body = await readJsonBody(req);
        const patch = {};
        if (body.title !== undefined) {
          const t = short(body.title, 120);
          if (!t) reject(400, 'Title cannot be empty');
          patch.title = t;
        }
        if (body.description !== undefined) patch.description = short(body.description, 600);
        if (body.placeName !== undefined) patch.placeName = short(body.placeName, 160);
        if (body.lat !== undefined) patch.lat = clampCoord(body.lat, -90, 90, 'latitude');
        if (body.lon !== undefined) patch.lon = clampCoord(body.lon, -180, 180, 'longitude');
        if (body.altM !== undefined) patch.altM = optionalFinite(body.altM, -500, 100000, 0);
        if (body.headingDeg !== undefined) patch.headingDeg = optionalFinite(body.headingDeg, 0, 360, 0);
        if (body.visibility !== undefined) patch.visibility = sanitizeVisibility(body.visibility);
        if (body.cameraPose !== undefined) patch.cameraPose = parseCameraPose(body.cameraPose);
        const item = await store.update(id, patch, viewerWallet);
        send(200, { item });
        return true;
      }

      // DELETE /api/v1/splats/:id
      if (!sub && method === 'DELETE') {
        if (!canMutateRow(row, viewerWallet, editToken)) {
          reject(403, 'Not authorized to delete this splat');
        }
        const removed = await store.remove(id);
        for (const key of [removed?.storage_key, removed?.thumb_key]) {
          const p = resolveStorageFile(key);
          if (p && existsSync(p)) {
            try {
              unlinkSync(p);
            } catch {
              // ignore cleanup error
            }
          }
        }
        send(200, { deleted: true, id });
        return true;
      }

      res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
      send(405, { error: 'method_not_allowed' });
      return true;
    } catch (err) {
      send(err.status || 500, { error: err.status ? err.message : 'Splat service error' });
      return true;
    }
  };

  handle.close = () => store.close();
  return handle;
}
