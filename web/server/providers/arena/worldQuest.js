import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import postgres from 'postgres';
import { hostedCompute } from './hostedCompute.js';
import { readResponseJsonCapped } from '../common/http.js';

const DEFAULT_DB_PATH = resolve(process.cwd(), '.arena-data/world-quest.sqlite');
const VALID_SORTS = new Set(['score', 'duration', 'streak']);
const VALID_MODES = new Set(['all', 'daily', 'endless']);
const MAX_BODY_BYTES = 16 * 1024;
const MAX_DURATION_SEC = 86_400; // 24 hours per continuous run
const MAX_DISTANCE_KM = 200_000;
const MAX_ANSWERED = 5_000;

const reject = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

function short(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function sanitizeHandle(raw) {
  const cleaned = short(raw, 32)
    .replace(/[\u0000-\u001f\u007f<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return cleaned.length >= 2 ? cleaned : 'Explorer';
}

function sanitizeRunId(raw) {
  const id = short(raw, 64);
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id))
    reject(400, 'Invalid runId (8-64 alphanumeric, dash, or underscore chars)');
  return id;
}

function sanitizeWallet(raw) {
  const addr = short(raw, 48).toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(addr) ? addr : null;
}

function sanitizeDate(raw) {
  const d = short(raw, 16);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

function clampInt(value, min, max, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampFloat(value, min, max, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n * 10) / 10));
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
    reject(415, 'JSON required');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) reject(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed;
  } catch {
    // handled below
  }
  reject(400, 'Invalid JSON');
}

function resolveLlmEndpoint(env) {
  const base = env.ARENA_LLM_BASE_URL;
  const model = short(env.ARENA_LLM_MODEL, 240);
  if (!base || !model) return null;
  try {
    const url = new URL(base);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const privateTailnet =
      env.ARENA_LLM_PROVIDER === 'owned' &&
      (url.hostname.endsWith('.ts.net') ||
        (/^100\.\d+\.\d+\.\d+$/.test(url.hostname) &&
          Number(url.hostname.split('.')[1]) >= 64 &&
          Number(url.hostname.split('.')[1]) <= 127));
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && (loopback || privateTailnet))
    )
      return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return {
      base: url.href.replace(/\/$/, ''),
      model,
      key: env.ARENA_LLM_API_KEY,
    };
  } catch {
    return null;
  }
}

function rowToEntry(row) {
  return {
    runId: row.run_id,
    handle: row.handle,
    walletAddress: row.wallet_address || null,
    mode: row.mode,
    dailyDate: row.daily_date || null,
    score: Number(row.score || 0),
    durationSec: Number(row.duration_sec || 0),
    bestStreak: Number(row.best_streak || 0),
    correctCount: Number(row.correct_count || 0),
    answeredCount: Number(row.answered_count || 0),
    citiesVisited: Number(row.cities_visited || 0),
    distanceKm: Number(row.distance_km || 0),
    lastCity: row.last_city || null,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at || ''),
  };
}

function createSqliteStore(filePath) {
  if (filePath !== ':memory:') {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  if (filePath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS arena_game_runs (
      run_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      wallet_address TEXT,
      mode TEXT NOT NULL DEFAULT 'endless',
      daily_date TEXT,
      score INTEGER NOT NULL DEFAULT 0,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      best_streak INTEGER NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      answered_count INTEGER NOT NULL DEFAULT 0,
      cities_visited INTEGER NOT NULL DEFAULT 0,
      distance_km REAL NOT NULL DEFAULT 0,
      last_city TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_game_runs_score ON arena_game_runs(score DESC, duration_sec DESC);
    CREATE INDEX IF NOT EXISTS idx_game_runs_duration ON arena_game_runs(duration_sec DESC, score DESC);
    CREATE INDEX IF NOT EXISTS idx_game_runs_streak ON arena_game_runs(best_streak DESC, score DESC);
    CREATE INDEX IF NOT EXISTS idx_game_runs_daily ON arena_game_runs(mode, daily_date, score DESC);
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO arena_game_runs (
      run_id, handle, wallet_address, mode, daily_date,
      score, duration_sec, best_streak, correct_count, answered_count,
      cities_visited, distance_km, last_city, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      handle = excluded.handle,
      wallet_address = COALESCE(excluded.wallet_address, arena_game_runs.wallet_address),
      score = MAX(arena_game_runs.score, excluded.score),
      duration_sec = MAX(arena_game_runs.duration_sec, excluded.duration_sec),
      best_streak = MAX(arena_game_runs.best_streak, excluded.best_streak),
      correct_count = MAX(arena_game_runs.correct_count, excluded.correct_count),
      answered_count = MAX(arena_game_runs.answered_count, excluded.answered_count),
      cities_visited = MAX(arena_game_runs.cities_visited, excluded.cities_visited),
      distance_km = MAX(arena_game_runs.distance_km, excluded.distance_km),
      last_city = COALESCE(excluded.last_city, arena_game_runs.last_city),
      updated_at = excluded.updated_at
  `);
  const getStmt = db.prepare('SELECT * FROM arena_game_runs WHERE run_id = ?');
  const statsStmt = db.prepare(`
    SELECT
      COUNT(*) AS total_runs,
      COALESCE(MAX(score), 0) AS top_score,
      COALESCE(MAX(duration_sec), 0) AS longest_play_sec,
      COALESCE(MAX(best_streak), 0) AS top_streak
    FROM arena_game_runs
  `);

  return {
    async upsertRun(entry) {
      const now = new Date().toISOString();
      upsertStmt.run(
        entry.runId,
        entry.handle,
        entry.walletAddress,
        entry.mode,
        entry.dailyDate,
        entry.score,
        entry.durationSec,
        entry.bestStreak,
        entry.correctCount,
        entry.answeredCount,
        entry.citiesVisited,
        entry.distanceKm,
        entry.lastCity,
        now,
        now,
      );
      const saved = rowToEntry(getStmt.get(entry.runId));
      const scoreRank =
        Number(
          db
            .prepare(
              'SELECT COUNT(*) + 1 AS r FROM arena_game_runs WHERE score > ? OR (score = ? AND duration_sec > ?)',
            )
            .get(saved.score, saved.score, saved.durationSec).r,
        ) || 1;
      const durationRank =
        Number(
          db
            .prepare(
              'SELECT COUNT(*) + 1 AS r FROM arena_game_runs WHERE duration_sec > ? OR (duration_sec = ? AND score > ?)',
            )
            .get(saved.durationSec, saved.durationSec, saved.score).r,
        ) || 1;
      return { run: saved, ranks: { score: scoreRank, duration: durationRank } };
    },
    async list({ sort, mode, dailyDate, limit }) {
      const orderBy =
        sort === 'duration'
          ? 'duration_sec DESC, score DESC, updated_at DESC'
          : sort === 'streak'
            ? 'best_streak DESC, score DESC, updated_at DESC'
            : 'score DESC, best_streak DESC, duration_sec DESC, updated_at DESC';
      const where = [];
      const args = [];
      if (mode !== 'all') {
        where.push('mode = ?');
        args.push(mode);
      }
      if (dailyDate) {
        where.push('daily_date = ?');
        args.push(dailyDate);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const rows = db
        .prepare(
          `SELECT * FROM arena_game_runs ${clause} ORDER BY ${orderBy} LIMIT ?`,
        )
        .all(...args, limit);
      const stats = statsStmt.get();
      return {
        items: rows.map((row, idx) => ({ rank: idx + 1, ...rowToEntry(row) })),
        stats: {
          totalRuns: Number(stats.total_runs || 0),
          topScore: Number(stats.top_score || 0),
          longestPlaySec: Number(stats.longest_play_sec || 0),
          topStreak: Number(stats.top_streak || 0),
        },
      };
    },
    async close() {
      db.close();
    },
  };
}

function createPostgresStore(databaseUrl, connect = postgres) {
  const sql = connect(databaseUrl, { max: 3, connect_timeout: 5, onnotice() {} });
  let schemaPromise = null;
  function ensureSchema() {
    schemaPromise ??= (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS arena_game_runs (
          run_id TEXT PRIMARY KEY,
          handle TEXT NOT NULL,
          wallet_address TEXT,
          mode TEXT NOT NULL DEFAULT 'endless',
          daily_date TEXT,
          score INTEGER NOT NULL DEFAULT 0,
          duration_sec INTEGER NOT NULL DEFAULT 0,
          best_streak INTEGER NOT NULL DEFAULT 0,
          correct_count INTEGER NOT NULL DEFAULT 0,
          answered_count INTEGER NOT NULL DEFAULT 0,
          cities_visited INTEGER NOT NULL DEFAULT 0,
          distance_km DOUBLE PRECISION NOT NULL DEFAULT 0,
          last_city TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_game_runs_score ON arena_game_runs (score DESC, duration_sec DESC)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_game_runs_duration ON arena_game_runs (duration_sec DESC, score DESC)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_game_runs_streak ON arena_game_runs (best_streak DESC, score DESC)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_game_runs_daily ON arena_game_runs (mode, daily_date, score DESC)`;
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
    return schemaPromise;
  }

  return {
    async upsertRun(entry) {
      await ensureSchema();
      const [row] = await sql`
        INSERT INTO arena_game_runs (
          run_id, handle, wallet_address, mode, daily_date,
          score, duration_sec, best_streak, correct_count, answered_count,
          cities_visited, distance_km, last_city
        ) VALUES (
          ${entry.runId}, ${entry.handle}, ${entry.walletAddress}, ${entry.mode}, ${entry.dailyDate},
          ${entry.score}, ${entry.durationSec}, ${entry.bestStreak}, ${entry.correctCount}, ${entry.answeredCount},
          ${entry.citiesVisited}, ${entry.distanceKm}, ${entry.lastCity}
        )
        ON CONFLICT (run_id) DO UPDATE SET
          handle = EXCLUDED.handle,
          wallet_address = COALESCE(EXCLUDED.wallet_address, arena_game_runs.wallet_address),
          score = GREATEST(arena_game_runs.score, EXCLUDED.score),
          duration_sec = GREATEST(arena_game_runs.duration_sec, EXCLUDED.duration_sec),
          best_streak = GREATEST(arena_game_runs.best_streak, EXCLUDED.best_streak),
          correct_count = GREATEST(arena_game_runs.correct_count, EXCLUDED.correct_count),
          answered_count = GREATEST(arena_game_runs.answered_count, EXCLUDED.answered_count),
          cities_visited = GREATEST(arena_game_runs.cities_visited, EXCLUDED.cities_visited),
          distance_km = GREATEST(arena_game_runs.distance_km, EXCLUDED.distance_km),
          last_city = COALESCE(EXCLUDED.last_city, arena_game_runs.last_city),
          updated_at = now()
        RETURNING *
      `;
      const saved = rowToEntry(row);
      const [sRank] = await sql`
        SELECT COUNT(*)::int + 1 AS r
        FROM arena_game_runs
        WHERE score > ${saved.score} OR (score = ${saved.score} AND duration_sec > ${saved.durationSec})
      `;
      const [dRank] = await sql`
        SELECT COUNT(*)::int + 1 AS r
        FROM arena_game_runs
        WHERE duration_sec > ${saved.durationSec} OR (duration_sec = ${saved.durationSec} AND score > ${saved.score})
      `;
      return {
        run: saved,
        ranks: {
          score: Number(sRank?.r || 1),
          duration: Number(dRank?.r || 1),
        },
      };
    },
    async list({ sort, mode, dailyDate, limit }) {
      await ensureSchema();
      const rows =
        sort === 'duration'
          ? await sql`
              SELECT * FROM arena_game_runs
              WHERE (${mode === 'all'} OR mode = ${mode})
                AND (${!dailyDate} OR daily_date = ${dailyDate})
              ORDER BY duration_sec DESC, score DESC, updated_at DESC
              LIMIT ${limit}
            `
          : sort === 'streak'
            ? await sql`
                SELECT * FROM arena_game_runs
                WHERE (${mode === 'all'} OR mode = ${mode})
                  AND (${!dailyDate} OR daily_date = ${dailyDate})
                ORDER BY best_streak DESC, score DESC, updated_at DESC
                LIMIT ${limit}
              `
            : await sql`
                SELECT * FROM arena_game_runs
                WHERE (${mode === 'all'} OR mode = ${mode})
                  AND (${!dailyDate} OR daily_date = ${dailyDate})
                ORDER BY score DESC, best_streak DESC, duration_sec DESC, updated_at DESC
                LIMIT ${limit}
              `;
      const [stats] = await sql`
        SELECT
          COUNT(*)::int AS total_runs,
          COALESCE(MAX(score), 0)::int AS top_score,
          COALESCE(MAX(duration_sec), 0)::int AS longest_play_sec,
          COALESCE(MAX(best_streak), 0)::int AS top_streak
        FROM arena_game_runs
      `;
      return {
        items: rows.map((row, idx) => ({ rank: idx + 1, ...rowToEntry(row) })),
        stats: {
          totalRuns: Number(stats?.total_runs || 0),
          topScore: Number(stats?.top_score || 0),
          longestPlaySec: Number(stats?.longest_play_sec || 0),
          topStreak: Number(stats?.top_streak || 0),
        },
      };
    },
    async close() {
      await sql.end();
    },
  };
}

/** Validate and normalize a 4-option AI-generated question payload. */
export function validateQuestionPayload(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  const prompt = short(candidate.prompt, 240);
  const fact = short(candidate.fact, 320);
  const hint = short(candidate.hint, 160);
  const category = short(candidate.category, 40) || 'AI Discovery';
  if (prompt.length < 12 || fact.length < 10) return null;
  if (!Array.isArray(candidate.options) || candidate.options.length !== 4)
    return null;
  const options = candidate.options.map((opt) => short(String(opt ?? ''), 90));
  if (options.some((o) => !o)) return null;
  if (new Set(options.map((o) => o.toLowerCase())).size !== 4) return null;
  const correctIndex = Number(candidate.correctIndex);
  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3)
    return null;
  return {
    prompt,
    options,
    correctIndex,
    fact,
    hint: hint || 'Look closely at the geography and coastline around you.',
    category,
  };
}

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const target = fenced ? fenced[1].trim() : raw;
  const start = target.indexOf('{');
  const end = target.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(target.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function generateAiQuestion(context, { env, fetchImpl }) {
  const hosted = hostedCompute(env, fetchImpl);
  const direct = hosted ? null : resolveLlmEndpoint(env);
  if ((!hosted || !hosted.configured) && !direct) return null;

  const city = short(context.city, 80);
  const country = short(context.country, 64);
  const lat = Number.isFinite(Number(context.lat))
    ? Number(context.lat).toFixed(2)
    : null;
  const lon = Number.isFinite(Number(context.lon))
    ? Number(context.lon).toFixed(2)
    : null;
  const population = Number.isFinite(Number(context.population))
    ? Number(context.population)
    : null;
  const layers = Array.isArray(context.activeLayers)
    ? context.activeLayers.slice(0, 8).map((s) => short(s, 40)).filter(Boolean)
    : [];
  const liveEvent = short(context.liveEvent, 160);
  const recent = Array.isArray(context.recentPrompts)
    ? context.recentPrompts.slice(-4).map((s) => short(s, 100)).filter(Boolean)
    : [];

  const systemPrompt = [
    'You are the joyful, accurate World Quest game master inside AlphaArena, a 3D Earth exploration app.',
    'Generate ONE engaging, positive, verifiable 4-choice geography, architecture, nature, or culture trivia question about the place the player is currently exploring.',
    'Reply with ONLY a JSON object matching this exact schema:',
    '{"prompt":"string (<=180 chars)","options":["A","B","C","D"],"correctIndex":0,"hint":"string (<=110 chars)","fact":"string (<=220 chars)","category":"string"}',
    'Rules: exactly 4 concise distinct options, 1 unambiguously true answer, warm educational tone, no tricks, no markdown outside JSON.',
  ].join(' ');

  const userPrompt = JSON.stringify({
    location: { city: city || 'Earth', country: country || null, lat, lon, population },
    activePublicDataLayers: layers,
    liveEvent: liveEvent || null,
    avoidRepeating: recent,
  });

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  const signal = AbortSignal.timeout(4500);
  try {
    let content = '';
    if (hosted?.configured) {
      const data = await hosted.complete({
        messages,
        maxTokens: 260,
        temperature: 0.7,
        signal,
      });
      content = data?.choices?.[0]?.message?.content || '';
    } else if (direct) {
      const res = await fetchImpl(direct.base + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/json',
          ...(direct.key ? { Authorization: 'Bearer ' + direct.key } : {}),
        },
        body: JSON.stringify({
          model: direct.model,
          messages,
          max_tokens: 260,
          temperature: 0.7,
        }),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const data = await readResponseJsonCapped(res, 256 * 1024);
      content = data?.choices?.[0]?.message?.content || '';
    }
    const parsed = extractJsonObject(content);
    return validateQuestionPayload(parsed);
  } catch {
    return null;
  }
}

export function createWorldQuestHandler({
  databaseUrl = process.env.DATABASE_URL,
  sqlitePath = process.env.ARENA_GAME_DB || DEFAULT_DB_PATH,
  env = process.env,
  fetchImpl = fetch,
  connectPostgres = postgres,
} = {}) {
  let store = null;
  function getStore() {
    if (!store) {
      store = databaseUrl
        ? createPostgresStore(databaseUrl, connectPostgres)
        : createSqliteStore(sqlitePath);
    }
    return store;
  }

  const handler = async (req, res, path, send) => {
    if (!path.startsWith('game/')) return false;
    try {
      if (path === 'game/leaderboard') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          send(405, { error: 'method_not_allowed' });
          return true;
        }
        const params = new URL(req.url, 'http://localhost').searchParams;
        const sort = VALID_SORTS.has(params.get('sort'))
          ? params.get('sort')
          : 'score';
        const mode = VALID_MODES.has(params.get('mode'))
          ? params.get('mode')
          : 'all';
        const dailyDate = sanitizeDate(params.get('dailyDate'));
        const limit = clampInt(params.get('limit'), 1, 50, 25);
        const result = await getStore().list({ sort, mode, dailyDate, limit });
        send(200, {
          sort,
          mode,
          dailyDate,
          ...result,
          serverTime: new Date().toISOString(),
        });
        return true;
      }

      if (path === 'game/runs') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          send(405, { error: 'method_not_allowed' });
          return true;
        }
        const body = await readJsonBody(req);
        const runId = sanitizeRunId(body.runId);
        const handle = sanitizeHandle(body.handle);
        const walletAddress = sanitizeWallet(body.walletAddress);
        const mode = body.mode === 'daily' ? 'daily' : 'endless';
        const dailyDate =
          mode === 'daily'
            ? sanitizeDate(body.dailyDate) || new Date().toISOString().slice(0, 10)
            : null;
        const answeredCount = clampInt(body.answeredCount, 0, MAX_ANSWERED, 0);
        const correctCount = clampInt(body.correctCount, 0, answeredCount, 0);
        const bestStreak = clampInt(body.bestStreak, 0, correctCount, 0);
        const durationSec = clampInt(body.durationSec, 0, MAX_DURATION_SEC, 0);
        const citiesVisited = clampInt(body.citiesVisited, 0, 2000, 0);
        const distanceKm = clampFloat(body.distanceKm, 0, MAX_DISTANCE_KM, 0);
        // Sanity bound: prevent impossible score spoofing while leaving plenty of room for streaks + exploration.
        const maxPlausibleScore =
          correctCount * 500 + Math.round(distanceKm * 10) + citiesVisited * 100 + 250;
        const score = clampInt(body.score, 0, maxPlausibleScore, 0);
        const lastCity = short(body.lastCity, 80) || null;

        const saved = await getStore().upsertRun({
          runId,
          handle,
          walletAddress,
          mode,
          dailyDate,
          score,
          durationSec,
          bestStreak,
          correctCount,
          answeredCount,
          citiesVisited,
          distanceKm,
          lastCity,
        });
        send(200, { ok: true, ...saved });
        return true;
      }

      if (path === 'game/question') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          send(405, { error: 'method_not_allowed' });
          return true;
        }
        const body = await readJsonBody(req);
        const aiQuestion = await generateAiQuestion(body, { env, fetchImpl });
        send(200, {
          source: aiQuestion ? 'ai' : 'procedural',
          question: aiQuestion,
          serverTime: new Date().toISOString(),
        });
        return true;
      }

      send(404, { error: 'not_found' });
      return true;
    } catch (error) {
      send(error.status || 503, {
        error: error.status ? error.message : 'world_quest_unavailable',
      });
      return true;
    }
  };

  handler.close = () => (store ? store.close() : Promise.resolve());
  return handler;
}
