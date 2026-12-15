import { randomUUID } from 'node:crypto';

// The gate opts into this coordinator only after explicit provisioning.
// The caller owns the postgres pool and the installation namespace.
const RECLAIM_MS = 10 * 60_000;
const MAX_NAMESPACE = 200;
function namespaceKey(namespace) {
  if (
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > MAX_NAMESPACE
  )
    throw new TypeError(
      'A stable Nominatim installation namespace is required',
    );
  return namespace;
}
function safeInteger(value, name) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0)
    throw new Error(`Invalid ${name}`);
  return number;
}
function stateOf(row) {
  if (!row) throw new Error('Nominatim usage state has not been provisioned');
  const day = row.day;
  if (typeof day !== 'string' || (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)))
    throw new Error('Invalid Nominatim usage day');
  const token = row.dispatch_token;
  const since = row.dispatch_since_ms;
  if ((token == null) !== (since == null))
    throw new Error('Invalid Nominatim dispatch marker');
  return {
    day,
    count: safeInteger(row.count, 'usage count'),
    pausedUntil: safeInteger(row.paused_until_ms, 'pause deadline'),
    nextStartAt: safeInteger(row.next_start_ms, 'start deadline'),
    dispatchToken: token,
    dispatchSince: since == null ? null : safeInteger(since, 'dispatch time'),
  };
}

/** Explicitly create the table and initial state; never reset an existing row.
 * Only call while old coordinators are stopped and legacy state has been merged. */
export async function provisionNominatimPostgres(sql, namespace, seed) {
  namespaceKey(namespace);
  if (
    !seed ||
    typeof seed.day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(seed.day)
  )
    throw new TypeError('A validated legacy UTC day is required');
  const count = safeInteger(seed.count, 'usage count');
  const paused = safeInteger(seed.pausedUntil, 'pause deadline');
  const next = safeInteger(seed.nextStartAt, 'start deadline');
  const dispatchToken = seed.dispatchToken ?? null;
  const since = seed.dispatchSince ?? null;
  if (
    (dispatchToken == null) !== (since == null) ||
    (dispatchToken != null && typeof dispatchToken !== 'string')
  )
    throw new TypeError('A complete legacy dispatch marker is required');
  if (since != null) safeInteger(since, 'dispatch time');
  await sql.begin(async (tx) => {
    await tx`CREATE TABLE IF NOT EXISTS nominatim_usage (
      namespace text PRIMARY KEY, day text NOT NULL, count bigint NOT NULL CHECK (count >= 0),
      paused_until_ms bigint NOT NULL CHECK (paused_until_ms >= 0),
      next_start_ms bigint NOT NULL CHECK (next_start_ms >= 0),
      dispatch_token text, dispatch_since_ms bigint,
      CHECK ((dispatch_token IS NULL) = (dispatch_since_ms IS NULL)))`;
    // A second provision attempt must not reset counters or a pending marker.
    const inserted = await tx`INSERT INTO nominatim_usage
      (namespace, day, count, paused_until_ms, next_start_ms, dispatch_token, dispatch_since_ms)
      VALUES (${namespace}, ${seed.day}, ${count}, ${paused}, ${next}, ${dispatchToken}, ${since})
      ON CONFLICT DO NOTHING RETURNING namespace`;
    if (!inserted.length) throw new Error('Nominatim namespace already exists');
  });
}

/** Shared PostgreSQL coordinator; methods are asynchronous and fail closed.
 * dispatch invokes start under a session lock only after committing a marker. */
export function createNominatimPostgresState({
  sql,
  namespace,
  lockWaitMs = 500,
} = {}) {
  namespaceKey(namespace);
  if (!sql?.reserve) throw new TypeError('A postgres pool is required');
  const timeout = safeInteger(lockWaitMs, 'lock timeout');
  let lastError = null;
  let unpersistedPause = null;
  async function inspect() {
    const [row] =
      await sql`SELECT * FROM nominatim_usage WHERE namespace=${namespace}`;
    return stateOf(row);
  }
  async function pauseUntil(at) {
    const deadline = safeInteger(at, 'pause deadline');
    unpersistedPause = Math.max(unpersistedPause ?? 0, deadline);
    try {
      const rows =
        await sql`UPDATE nominatim_usage SET paused_until_ms=GREATEST(paused_until_ms, ${unpersistedPause})
        WHERE namespace=${namespace} RETURNING paused_until_ms`;
      if (!rows.length)
        throw new Error('Nominatim usage state has not been provisioned');
      const stored = safeInteger(rows[0].paused_until_ms, 'pause deadline');
      // A second refusal may have happened while the write was in flight.
      if (stored >= unpersistedPause) unpersistedPause = null;
      lastError = null;
      return stored;
    } catch (error) {
      lastError = error;
      throw error;
    }
  }
  async function dispatch(
    day,
    {
      clock,
      dailyCap,
      minSpacingMs,
      latestStartAt = Infinity,
      shouldAbandon = () => false,
    },
    start,
  ) {
    let reserved,
      locked = false,
      reusable = true,
      started;
    try {
      if (unpersistedPause !== null)
        throw new Error('Nominatim pause has not been persisted');
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        typeof clock !== 'function' ||
        typeof start !== 'function'
      )
        throw new Error('Invalid Nominatim dispatch arguments');
      safeInteger(dailyCap, 'daily cap');
      safeInteger(minSpacingMs, 'spacing');
      reserved = await sql.reserve();
      // set_config avoids SQL interpolation into SET and prevents a hung lock.
      await reserved`SELECT set_config('lock_timeout', ${String(Math.max(1, timeout)) + 'ms'}, false)`;
      await reserved`SELECT pg_advisory_lock(hashtextextended(${namespace}, 84167142))`;
      locked = true;
      const [row] =
        await reserved`SELECT * FROM nominatim_usage WHERE namespace=${namespace}`;
      const state = stateOf(row);
      let at = safeInteger(clock(), 'clock');
      if (state.dispatchToken != null) {
        if (at - state.dispatchSince < RECLAIM_MS)
          throw new Error('unfinished durable Nominatim dispatch');
        state.nextStartAt = Math.max(state.nextStartAt, at + minSpacingMs);
        await reserved`UPDATE nominatim_usage SET dispatch_token=NULL,dispatch_since_ms=NULL,
          next_start_ms=GREATEST(next_start_ms, ${state.nextStartAt}) WHERE namespace=${namespace}`;
      }
      if (at > latestStartAt || shouldAbandon()) return { status: 'abandoned' };
      if (state.pausedUntil > at)
        return { status: 'paused', retryAfterMs: state.pausedUntil - at };
      // Do not reset the quota if the host clock moves backwards across a day.
      const nextDay = day < state.day ? state.day : day;
      const count = nextDay === state.day ? state.count : 0;
      if (count >= dailyCap) return { status: 'cap' };
      if (state.nextStartAt > at)
        return state.nextStartAt > latestStartAt
          ? { status: 'abandoned' }
          : { status: 'wait', waitMs: state.nextStartAt - at };
      const token = randomUUID();
      safeInteger(count + 1, 'usage count');
      safeInteger(at + minSpacingMs, 'start deadline');
      await reserved`UPDATE nominatim_usage SET day=${nextDay},count=${count + 1},
        next_start_ms=GREATEST(next_start_ms, ${at + minSpacingMs}),dispatch_token=${token},dispatch_since_ms=${at}
        WHERE namespace=${namespace}`;
      const [rechecked] =
        await reserved`SELECT paused_until_ms FROM nominatim_usage WHERE namespace=${namespace}`;
      at = safeInteger(clock(), 'clock');
      const pause = safeInteger(rechecked?.paused_until_ms, 'pause deadline');
      let result;
      if (at > latestStartAt || shouldAbandon())
        result = { status: 'abandoned' };
      else if (pause > at)
        result = { status: 'paused', retryAfterMs: pause - at };
      else {
        try {
          started = Promise.resolve(start());
        } catch (error) {
          started = Promise.reject(error);
        }
        result = { status: 'started', value: started };
      }
      const after = safeInteger(
        safeInteger(clock(), 'clock') + minSpacingMs,
        'start deadline',
      );
      const cleared =
        await reserved`UPDATE nominatim_usage SET next_start_ms=GREATEST(next_start_ms, ${after}),
        dispatch_token=NULL,dispatch_since_ms=NULL WHERE namespace=${namespace} AND dispatch_token=${token} RETURNING namespace`;
      if (!cleared.length)
        throw new Error('Nominatim dispatch marker changed unexpectedly');
      lastError = null;
      return result;
    } catch (error) {
      if (started) started.catch(() => {});
      lastError = error;
      return { status: 'unavailable', error };
    } finally {
      if (locked) {
        try {
          await reserved`SELECT pg_advisory_unlock(hashtextextended(${namespace}, 84167142))`;
        } catch (error) {
          lastError = error;
          reusable = false;
        }
      }
      if (reserved) {
        // Reset session state before handing this connection back to the pool.
        try {
          await reserved`RESET lock_timeout`;
        } catch (error) {
          lastError = error;
          reusable = false;
        }
        // Never return a possibly locked or modified session to the pool.
        if (reusable) reserved.release();
      }
    }
  }
  return {
    async: true,
    inspect,
    pauseUntil,
    dispatch,
    status: () => ({ durable: true, error: lastError?.message ?? null }),
  };
}
