/** PostgreSQL wallet-owned profile and agent-draft operations.
 * The caller supplies validated fields and a postgres.js connection. This store
 * deliberately does not change routing until all account consumers share it.
 */
export function postgresProfiles(sql) {
  if (typeof sql !== 'function')
    throw new TypeError('PostgreSQL client required');
  const number = (value) => {
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < 0)
      throw new Error('Invalid stored revision');
    return result;
  };
  const record = (row) =>
    row && {
      ...JSON.parse(row.body),
      id: row.id,
      revision: number(row.revision),
    };
  let avatarTableReady = null;
  function ensureAvatarTable() {
    avatarTableReady ??= sql`
      CREATE TABLE IF NOT EXISTS user_avatars (
        owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        mime_type TEXT NOT NULL,
        data BYTEA NOT NULL,
        etag TEXT NOT NULL,
        updated_at BIGINT NOT NULL
      )
    `.catch((error) => {
      avatarTableReady = null;
      throw error;
    });
    return avatarTableReady;
  }
  return {
    async findUser(id) { const [row] = await sql`SELECT id,address FROM users WHERE id=${id}`; return row ?? null; },
    async publicProfile(id) {
      const [profile] =
        await sql`SELECT id, name, bio FROM users WHERE id = ${id} AND public = 1`;
      return profile ?? null;
    },
    async getAvatarMeta(owner) {
      await ensureAvatarTable();
      const [row] =
        await sql`SELECT etag, updated_at AS "updatedAt" FROM user_avatars WHERE owner = ${owner}`;
      return row ? { etag: row.etag, updatedAt: number(row.updatedAt) } : null;
    },
    async getAvatar(owner) {
      await ensureAvatarTable();
      const [row] =
        await sql`SELECT mime_type AS "mimeType", data, etag, updated_at AS "updatedAt" FROM user_avatars WHERE owner = ${owner}`;
      if (!row) return null;
      const data = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
      return {
        mimeType: row.mimeType,
        data,
        etag: row.etag,
        updatedAt: number(row.updatedAt),
      };
    },
    async setAvatar({ owner, mimeType, data, etag, updatedAt }) {
      if (typeof owner !== 'string' || !owner)
        throw new TypeError('Avatar owner required');
      if (typeof mimeType !== 'string' || !mimeType)
        throw new TypeError('Avatar MIME type required');
      if (!Buffer.isBuffer(data) || !data.length)
        throw new TypeError('Avatar image data required');
      if (typeof etag !== 'string' || !etag)
        throw new TypeError('Avatar etag required');
      updatedAt = number(updatedAt);
      await ensureAvatarTable();
      await sql`
        INSERT INTO user_avatars (owner, mime_type, data, etag, updated_at)
        VALUES (${owner}, ${mimeType}, ${data}, ${etag}, ${updatedAt})
        ON CONFLICT (owner) DO UPDATE SET
          mime_type = EXCLUDED.mime_type,
          data = EXCLUDED.data,
          etag = EXCLUDED.etag,
          updated_at = EXCLUDED.updated_at
      `;
    },
    async deleteAvatar(owner) {
      await ensureAvatarTable();
      await sql`DELETE FROM user_avatars WHERE owner = ${owner}`;
    },
    async updateProfile({ owner, revision, name, bio, visible }) {
      revision = number(revision);
      if (typeof visible !== 'boolean')
        throw new TypeError('Invalid visibility');
      const rows =
        await sql`UPDATE users SET name = ${name}, bio = ${bio}, public = ${Number(visible)}, revision = revision + 1
        WHERE id = ${owner} AND revision = ${revision} RETURNING revision`;
      return rows.length ? number(rows[0].revision) : null;
    },
    async listDrafts(owner) {
      const rows =
        await sql`SELECT id, body, revision FROM drafts WHERE owner = ${owner} ORDER BY _sqlite_rowid DESC`;
      return rows.map(record);
    },
    async getDraft(owner, id) {
      const [row] =
        await sql`SELECT id, body, revision FROM drafts WHERE owner = ${owner} AND id = ${id}`;
      return record(row) ?? null;
    },
    async createDraft({ id, owner, body, requestId, requestHash }) {
      // One statement claims the idempotency key. PostgreSQL waits for any
      // competing insert before returning, then the following read sees it.
      const rows =
        await sql`INSERT INTO drafts(id, owner, body, request_id, request_hash)
        VALUES (${id}, ${owner}, ${JSON.stringify(body)}, ${requestId}, ${requestHash})
        ON CONFLICT (owner, request_id) DO NOTHING RETURNING id, revision`;
      if (rows.length)
        return {
          created: true,
          id: rows[0].id,
          revision: number(rows[0].revision),
        };
      const [previous] =
        await sql`SELECT id, revision, request_hash FROM drafts WHERE owner = ${owner} AND request_id = ${requestId}`;
      if (!previous) throw new Error('Draft creation outcome unavailable');
      if (previous.request_hash !== requestHash) return { conflict: true };
      // Existing API returns revision 1 for an idempotent create replay.
      return { created: false, id: previous.id, revision: 1 };
    },
    async updateDraft({ owner, id, revision, body }) {
      revision = number(revision);
      const rows =
        await sql`UPDATE drafts SET body = ${JSON.stringify(body)}, revision = revision + 1
        WHERE id = ${id} AND owner = ${owner} AND revision = ${revision} RETURNING revision`;
      return rows.length ? number(rows[0].revision) : null;
    },
  };
}
