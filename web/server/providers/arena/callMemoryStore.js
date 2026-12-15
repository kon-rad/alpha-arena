/** Store contracts for private analyst memory and conversation context.
 * The SQLite adapter is wired today; PostgreSQL uses the same interface after
 * all call and wallet state is moved together.
 */
export function sqliteCallMemory(db) {
  return {
    async enabled(owner) {
      return Boolean(
        db
          .prepare('SELECT memory FROM analyst_preferences WHERE owner=?')
          .get(owner)?.memory,
      );
    },
    async setEnabled(owner, enabled) {
      db.prepare(
        'INSERT INTO analyst_preferences VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET memory=excluded.memory',
      ).run(owner, Number(enabled));
    },
    async recentTurns(callId) {
      return db
        .prepare(
          'SELECT question,reply FROM analyst_turns WHERE call_id=? ORDER BY rowid DESC LIMIT 12',
        )
        .all(callId)
        .reverse();
    },
    async turns(callId) {
      return db
        .prepare(
          'SELECT question,reply FROM analyst_turns WHERE call_id=? ORDER BY rowid',
        )
        .all(callId);
    },
    async earlierQuestions(owner, callId, persona) {
      return db
        .prepare(
          'SELECT t.question FROM analyst_turns t JOIN analyst_calls c ON c.id=t.call_id WHERE c.owner=? AND c.id<>? AND c.persona=? ORDER BY t.rowid DESC LIMIT 4',
        )
        .all(owner, callId, persona)
        .reverse();
    },
  };
}

export function postgresCallMemory(sql) {
  if (typeof sql !== 'function')
    throw new TypeError('PostgreSQL client required');
  return {
    async enabled(owner) {
      const [row] =
        await sql`SELECT memory FROM analyst_preferences WHERE owner=${owner}`;
      return row != null && Number(row.memory) !== 0;
    },
    async setEnabled(owner, enabled) {
      await sql`INSERT INTO analyst_preferences(owner,memory) VALUES(${owner},${Number(enabled)}) ON CONFLICT(owner) DO UPDATE SET memory=excluded.memory`;
    },
    async recentTurns(callId) {
      const rows =
        await sql`SELECT question,reply FROM analyst_turns WHERE call_id=${callId} ORDER BY _sqlite_rowid DESC LIMIT 12`;
      return rows.reverse();
    },
    async turns(callId) {
      return sql`SELECT question,reply FROM analyst_turns WHERE call_id=${callId} ORDER BY _sqlite_rowid`;
    },
    async earlierQuestions(owner, callId, persona) {
      const rows =
        await sql`SELECT t.question FROM analyst_turns t JOIN analyst_calls c ON c.id=t.call_id WHERE c.owner=${owner} AND c.id<>${callId} AND c.persona=${persona} ORDER BY t._sqlite_rowid DESC LIMIT 4`;
      return rows.reverse();
    },
  };
}
