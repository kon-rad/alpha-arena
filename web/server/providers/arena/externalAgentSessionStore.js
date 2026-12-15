/** Storage for external-agent sessions. All owner/agent predicates stay server-side. */
const conflict = (code) => {
  throw Object.assign(Error(code), { status: 409 });
};
const INTEGER_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const sequence = (value) => {
  const n = BigInt(value);
  if (n < 0n || n > INTEGER_MAX)
    throw Error('Event sequence exceeds safe cursor range');
  return Number(n);
};

export function sqliteExternalAgentSessions(db) {
  return {
    async create(row) {
      db.prepare(
        'INSERT INTO external_agent_sessions(id,owner,agent_id,request_id,request_hash,context,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(owner,request_id) DO NOTHING',
      ).run(
        row.id,
        row.owner,
        row.agent_id,
        row.request_id,
        row.request_hash,
        row.context,
        row.created_at,
        row.updated_at,
      );
      return db
        .prepare(
          'SELECT * FROM external_agent_sessions WHERE owner=? AND request_id=?',
        )
        .get(row.owner, row.request_id);
    },
    async byOwner(id, owner) {
      return db
        .prepare('SELECT * FROM external_agent_sessions WHERE id=? AND owner=?')
        .get(id, owner);
    },
    async byAgent(id, agent) {
      return db
        .prepare(
          'SELECT * FROM external_agent_sessions WHERE id=? AND agent_id=?',
        )
        .get(id, agent);
    },
    async listOwner(owner) {
      return db
        .prepare(
          'SELECT * FROM external_agent_sessions WHERE owner=? ORDER BY updated_at DESC LIMIT 100',
        )
        .all(owner);
    },
    async listAgent(agent) {
      return db
        .prepare(
          "SELECT * FROM external_agent_sessions WHERE agent_id=? AND status='active' ORDER BY updated_at LIMIT 100",
        )
        .all(agent);
    },
    async events(id, after) {
      return db
        .prepare(
          'SELECT sequence,sender,request_id AS requestId,payload,created_at AS createdAt FROM external_agent_events WHERE session_id=? AND sequence>? ORDER BY sequence LIMIT 500',
        )
        .all(id, after);
    },
    async append({ id, actor, sender, requestId, encoded, now }) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const column = sender === 'user' ? 'owner' : 'agent_id';
        const row = db
          .prepare(
            `SELECT status FROM external_agent_sessions WHERE id=? AND ${column}=?`,
          )
          .get(id, actor);
        if (!row)
          throw Object.assign(Error('session_not_found'), { status: 404 });
        if (row.status !== 'active') conflict('session_ended');
        const prior = db
          .prepare(
            'SELECT sequence,payload FROM external_agent_events WHERE session_id=? AND sender=? AND request_id=?',
          )
          .get(id, sender, requestId);
        if (prior) {
          if (prior.payload !== encoded) conflict('request_id_already_used');
          db.exec('COMMIT');
          return { replayed: true, sequence: prior.sequence };
        }
        const latest = db
          .prepare(
            'SELECT sender FROM external_agent_events WHERE session_id=? ORDER BY sequence DESC LIMIT 1',
          )
          .get(id);
        if (sender === 'user' && latest?.sender === 'user')
          conflict('agent_response_pending');
        if (sender === 'agent' && latest?.sender !== 'user')
          conflict('no_pending_user_message');
        const result = db
          .prepare(
            'INSERT INTO external_agent_events(session_id,sender,request_id,payload,created_at) VALUES(?,?,?,?,?)',
          )
          .run(id, sender, requestId, encoded, now);
        db.prepare(
          'UPDATE external_agent_sessions SET updated_at=? WHERE id=?',
        ).run(now, id);
        db.exec('COMMIT');
        return { replayed: false, sequence: sequence(result.lastInsertRowid) };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    async end(id, owner, now) {
      db.prepare(
        "UPDATE external_agent_sessions SET status='ended',updated_at=?,ended_at=? WHERE id=? AND owner=? AND status='active'",
      ).run(now, now, id, owner);
    },
  };
}

export function postgresExternalAgentSessions(sql, { schema = 'public' } = {}) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function')
    throw TypeError('PostgreSQL client required');
  if (
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw TypeError('Invalid account schema');
  const sessions = `"${schema}".external_agent_sessions`,
    events = `"${schema}".external_agent_events`;
  const one = async (query, args) => (await sql.unsafe(query, args))[0];
  return {
    async create(row) {
      await sql.unsafe(
        `INSERT INTO ${sessions}(id,owner,agent_id,request_id,request_hash,context,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(owner,request_id) DO NOTHING`,
        [
          row.id,
          row.owner,
          row.agent_id,
          row.request_id,
          row.request_hash,
          row.context,
          row.created_at,
          row.updated_at,
        ],
      );
      return one(`SELECT * FROM ${sessions} WHERE owner=$1 AND request_id=$2`, [
        row.owner,
        row.request_id,
      ]);
    },
    async byOwner(id, owner) {
      return one(`SELECT * FROM ${sessions} WHERE id=$1 AND owner=$2`, [
        id,
        owner,
      ]);
    },
    async byAgent(id, agent) {
      return one(`SELECT * FROM ${sessions} WHERE id=$1 AND agent_id=$2`, [
        id,
        agent,
      ]);
    },
    async listOwner(owner) {
      return sql.unsafe(
        `SELECT * FROM ${sessions} WHERE owner=$1 ORDER BY updated_at DESC LIMIT 100`,
        [owner],
      );
    },
    async listAgent(agent) {
      return sql.unsafe(
        `SELECT * FROM ${sessions} WHERE agent_id=$1 AND status='active' ORDER BY updated_at LIMIT 100`,
        [agent],
      );
    },
    async events(id, after) {
      const rows = await sql.unsafe(
        `SELECT sequence,sender,request_id AS "requestId",payload,created_at AS "createdAt" FROM ${events} WHERE session_id=$1 AND sequence>$2 ORDER BY sequence LIMIT 500`,
        [id, after],
      );
      return rows.map((row) => ({ ...row, sequence: sequence(row.sequence) }));
    },
    async append({ id, actor, sender, requestId, encoded, now }) {
      return sql.begin(async (tx) => {
        const column = sender === 'user' ? 'owner' : 'agent_id';
        const [row] = await tx.unsafe(
          `SELECT status FROM ${sessions} WHERE id=$1 AND ${column}=$2 FOR UPDATE`,
          [id, actor],
        );
        if (!row)
          throw Object.assign(Error('session_not_found'), { status: 404 });
        if (row.status !== 'active') conflict('session_ended');
        const [prior] = await tx.unsafe(
          `SELECT sequence,payload FROM ${events} WHERE session_id=$1 AND sender=$2 AND request_id=$3`,
          [id, sender, requestId],
        );
        if (prior) {
          if (prior.payload !== encoded) conflict('request_id_already_used');
          return { replayed: true, sequence: sequence(prior.sequence) };
        }
        const [latest] = await tx.unsafe(
          `SELECT sender FROM ${events} WHERE session_id=$1 ORDER BY sequence DESC LIMIT 1`,
          [id],
        );
        if (sender === 'user' && latest?.sender === 'user')
          conflict('agent_response_pending');
        if (sender === 'agent' && latest?.sender !== 'user')
          conflict('no_pending_user_message');
        const [inserted] = await tx.unsafe(
          `INSERT INTO ${events}(session_id,sender,request_id,payload,created_at) VALUES($1,$2,$3,$4,$5) RETURNING sequence`,
          [id, sender, requestId, encoded, now],
        );
        await tx.unsafe(`UPDATE ${sessions} SET updated_at=$1 WHERE id=$2`, [
          now,
          id,
        ]);
        return { replayed: false, sequence: sequence(inserted.sequence) };
      });
    },
    async end(id, owner, now) {
      await sql.unsafe(
        `UPDATE ${sessions} SET status='ended',updated_at=$1,ended_at=$1 WHERE id=$2 AND owner=$3 AND status='active'`,
        [now, id, owner],
      );
    },
  };
}
