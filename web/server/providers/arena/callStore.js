/** Call lifecycle operations. Both implementations have the same async contract. */
export function sqliteCalls(db) {
  return {
    async list(owner) { return db.prepare('SELECT * FROM analyst_calls WHERE owner=? ORDER BY started_at DESC').all(owner); },
    async create({ id, owner, persona, requestId, startedAt }) {
      const inserted = db.prepare('INSERT INTO analyst_calls(id,owner,persona,request_id,started_at) VALUES(?,?,?,?,?) ON CONFLICT(owner,request_id) DO NOTHING').run(id, owner, persona, requestId, startedAt);
      return { inserted: Boolean(inserted.changes), row: db.prepare('SELECT * FROM analyst_calls WHERE owner=? AND request_id=?').get(owner, requestId) };
    },
    async find(id, owner) { return db.prepare('SELECT * FROM analyst_calls WHERE id=? AND owner=?').get(id, owner) ?? null; },
    async end(id) { db.prepare("UPDATE analyst_calls SET status=CASE WHEN EXISTS(SELECT 1 FROM analyst_turns WHERE call_id=?) THEN 'completed' ELSE 'ended' END, ended_at=? WHERE id=? AND status='active'").run(id, new Date().toISOString(), id); },
    async active(id, owner) { return Boolean(db.prepare("SELECT 1 FROM analyst_calls WHERE id=? AND owner=? AND status='active'").get(id, owner)); },
    async initialSettled(id, requestId) { return Boolean(db.prepare("SELECT 1 FROM analyst_call_payments WHERE call_id=? AND request_id=? AND state='settled'").get(id, requestId)); },
    async hasReply(id, reply) { return Boolean(db.prepare('SELECT 1 FROM analyst_turns WHERE call_id=? AND reply=?').get(id, reply)); },
    async findTurn(id, requestId) { return db.prepare('SELECT digest,reply FROM analyst_turns WHERE call_id=? AND request_id=?').get(id, requestId) ?? null; },
    async insertTurn({ id, owner, requestId, digest, text, reply, createdAt }) { return Boolean(db.prepare("INSERT INTO analyst_turns SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM analyst_calls WHERE id=? AND owner=? AND status='active')").run(id, requestId, digest, text, reply, createdAt, id, owner).changes); },
  };
}

export function postgresCalls(sql) {
  if (typeof sql !== 'function') throw new TypeError('PostgreSQL client required');
  return {
    async list(owner) { return sql`SELECT * FROM analyst_calls WHERE owner=${owner} ORDER BY started_at DESC`; },
    async create({ id, owner, persona, requestId, startedAt }) {
      const inserted = await sql`INSERT INTO analyst_calls(id,owner,persona,request_id,started_at) VALUES(${id},${owner},${persona},${requestId},${startedAt}) ON CONFLICT(owner,request_id) DO NOTHING RETURNING id`;
      const [row] = await sql`SELECT * FROM analyst_calls WHERE owner=${owner} AND request_id=${requestId}`;
      return { inserted: inserted.length > 0, row };
    },
    async find(id, owner) { const [row] = await sql`SELECT * FROM analyst_calls WHERE id=${id} AND owner=${owner}`; return row ?? null; },
    async end(id) { await sql`UPDATE analyst_calls SET status=CASE WHEN EXISTS(SELECT 1 FROM analyst_turns WHERE call_id=${id}) THEN 'completed' ELSE 'ended' END, ended_at=${new Date().toISOString()} WHERE id=${id} AND status='active'`; },
    async active(id, owner) { const rows = await sql`SELECT 1 FROM analyst_calls WHERE id=${id} AND owner=${owner} AND status='active'`; return rows.length > 0; },
    async initialSettled(id, requestId) { const rows = await sql`SELECT 1 FROM analyst_call_payments WHERE call_id=${id} AND request_id=${requestId} AND state='settled'`; return rows.length > 0; },
    async hasReply(id, reply) { const rows = await sql`SELECT 1 FROM analyst_turns WHERE call_id=${id} AND reply=${reply}`; return rows.length > 0; },
    async findTurn(id, requestId) { const [row] = await sql`SELECT digest,reply FROM analyst_turns WHERE call_id=${id} AND request_id=${requestId}`; return row ?? null; },
    async insertTurn({ id, owner, requestId, digest, text, reply, createdAt }) { const rows = await sql`INSERT INTO analyst_turns(call_id,request_id,digest,question,reply,created_at) SELECT ${id},${requestId},${digest},${text},${reply},${createdAt} WHERE EXISTS(SELECT 1 FROM analyst_calls WHERE id=${id} AND owner=${owner} AND status='active' FOR UPDATE) RETURNING call_id`; return rows.length > 0; },
  };
}
