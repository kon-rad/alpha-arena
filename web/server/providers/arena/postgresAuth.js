/**
 * PostgreSQL wallet authentication persistence. This repository is not yet
 * wired into the account handler: its callers must first move the other
 * account stores and their transactions to PostgreSQL too.
 *
 * sql is a postgres.js client. Transaction ownership stays here so a consumed
 * challenge and the resulting session either both commit or neither does.
 */
export function postgresAuth(sql) {
  if (!sql || typeof sql.begin !== 'function') throw new TypeError('PostgreSQL client required');
  const safeTime = (value) => {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0) throw new TypeError('Invalid timestamp');
    return number;
  };
  return {
    async createChallenge({ id, address, origin, message, expiry, now }) {
      now = safeTime(now);
      expiry = safeTime(expiry);
      if (expiry <= now) throw new TypeError('Challenge must expire in the future');
      return sql.begin(async (tx) => {
        // Serialize the limit across API processes, not just within one Node instance.
        await tx`SELECT pg_advisory_xact_lock(1907761452)`;
        await tx`DELETE FROM challenges WHERE expiry <= ${now}`;
        const [{ n }] = await tx`SELECT count(*)::integer AS n FROM challenges`;
        if (n >= 1024) return false;
        await tx`INSERT INTO challenges (id, address, origin, message, expiry)
          VALUES (${id}, ${address}, ${origin}, ${message}, ${expiry})`;
        return true;
      });
    },
    async findChallenge(id, origin, now) {
      const [row] = await sql`SELECT id, address, origin, message, expiry FROM challenges
        WHERE id = ${id} AND origin = ${origin} AND expiry > ${safeTime(now)}`;
      return row ? { ...row, expiry: safeTime(row.expiry) } : null;
    },
    async consumeChallenge({ challenge, now, userId, previousToken, sessionToken, sessionExpiry, chainId }) {
      now = safeTime(now);
      sessionExpiry = safeTime(sessionExpiry);
      if (sessionExpiry <= now) throw new TypeError('Session must expire in the future');
      return sql.begin(async (tx) => {
        // The caller has verified this exact challenge's signature. DELETE is
        // the single-use claim, including origin and content to prevent races.
        const claimed = await tx`DELETE FROM challenges WHERE id = ${challenge.id}
          AND origin = ${challenge.origin} AND address = ${challenge.address}
          AND message = ${challenge.message} AND expiry > ${now} RETURNING id`;
        if (!claimed.length) return false;
        await tx`INSERT INTO users (id, address) VALUES (${userId}, ${challenge.address})
          ON CONFLICT (address) DO NOTHING`;
        const [user] = await tx`SELECT id FROM users WHERE address = ${challenge.address}`;
        if (!user) throw new Error('Session owner unavailable');
        await tx`DELETE FROM sessions WHERE token = ${previousToken} OR expiry <= ${now}`;
        await tx`INSERT INTO sessions (token, owner, origin, expiry, chain_id)
          VALUES (${sessionToken}, ${user.id}, ${challenge.origin}, ${sessionExpiry}, ${chainId})`;
        return true;
      });
    },
    async userForSession(token, origin, now) {
      const [row] = await sql`SELECT users.*, sessions.chain_id AS "chainId"
        FROM sessions JOIN users ON sessions.owner = users.id
        WHERE sessions.token = ${token} AND sessions.origin = ${origin} AND sessions.expiry > ${safeTime(now)}`;
      return row ? { ...row, public: safeTime(row.public), revision: safeTime(row.revision) } : null;
    },
    async isSessionActive(token, owner, now) {
      const rows = await sql`SELECT 1 FROM sessions WHERE token = ${token}
        AND owner = ${owner} AND expiry > ${safeTime(now)}`;
      return rows.length > 0;
    },
    async deleteSession(token) {
      await sql`DELETE FROM sessions WHERE token = ${token}`;
    },
  };
}
