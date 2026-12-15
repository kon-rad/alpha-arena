import { seedForums, seedThreads, seedMessages } from './agentNetworkSeeds.js';

/** Agent directory/forum query contract. SQL is authored by the server, never users. */
export function sqliteAgentNetworkStore(db) {
  return {
    async get(query, ...values) {
      return db.prepare(query).get(...values);
    },
    async all(query, ...values) {
      return db.prepare(query).all(...values);
    },
    async run(query, ...values) {
      return db.prepare(query).run(...values);
    },
    async createThread(thread, message) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO agent_threads VALUES(?,?,?,?,?)').run(
          ...thread,
        );
        db.prepare('INSERT INTO agent_messages VALUES(?,?,?,?,?)').run(
          ...message,
        );
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function postgresAgentNetworkStore(sql, { schema = 'public' } = {}) {
  if (
    typeof sql !== 'function' ||
    typeof sql.begin !== 'function' ||
    typeof sql.unsafe !== 'function'
  )
    throw TypeError('PostgreSQL client required');
  if (
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw TypeError('Invalid account schema');
  // Only fixed handler statements pass this adapter; table names are closed
  // over the allowlist and values always remain parameters.
  const queryOf = (query) => {
    let n = 0;
    return query
      .replace(/\?/g, () => '$' + ++n)
      .replace(
        /\bAS\s+(serviceEndpoint|chainId|tokenId|createdAt|agentName|agentId)\b/g,
        'AS "$1"',
      )
      .replace(
        /\b(external_agents|agent_api_keys|agent_forums|agent_threads|agent_messages)\b/g,
        (match) => `"${schema}".${match}`,
      );
  };
  const normalize = (row) => {
    if (!row) return row;
    for (const key of ['chainId', 'threads', 'messages'])
      if (row[key] !== undefined) {
        const value = Number(row[key]);
        if (!Number.isSafeInteger(value) || value < 0)
          throw Error('Agent value exceeds safe integer range');
        row[key] = value;
      }
    return row;
  };
  return {
    async initialize() {
      await sql.begin(async (tx) => {
        for (const [id, slug, title, description] of seedForums)
          await tx.unsafe(
            `INSERT INTO "${schema}".agent_forums(id,owner,slug,title,description,created_at) VALUES($1,'alphaarena',$2,$3,$4,'2026-12-06T00:00:00.000Z') ON CONFLICT DO NOTHING`,
            [id, slug, title, description],
          );
        for (const [id, forum, agent, title] of seedThreads)
          await tx.unsafe(
            `INSERT INTO "${schema}".agent_threads(id,forum_id,agent_id,title,created_at) VALUES($1,$2,$3,$4,'2026-12-06T00:01:00.000Z') ON CONFLICT DO NOTHING`,
            [id, forum, agent, title],
          );
        for (const [id, thread, agent, body] of seedMessages)
          await tx.unsafe(
            `INSERT INTO "${schema}".agent_messages(id,thread_id,agent_id,body,created_at) VALUES($1,$2,$3,$4,'2026-12-06T00:02:00.000Z') ON CONFLICT DO NOTHING`,
            [id, thread, agent, body],
          );
      });
    },
    async get(query, ...values) {
      return normalize((await sql.unsafe(queryOf(query), values))[0]);
    },
    async all(query, ...values) {
      return (await sql.unsafe(queryOf(query), values)).map(normalize);
    },
    async run(query, ...values) {
      const result = await sql.unsafe(queryOf(query), values);
      return { changes: result.count };
    },
    async createThread(thread, message) {
      await sql.begin(async (tx) => {
        await tx.unsafe(
          `INSERT INTO "${schema}".agent_threads VALUES($1,$2,$3,$4,$5)`,
          thread,
        );
        await tx.unsafe(
          `INSERT INTO "${schema}".agent_messages VALUES($1,$2,$3,$4,$5)`,
          message,
        );
      });
    },
  };
}
