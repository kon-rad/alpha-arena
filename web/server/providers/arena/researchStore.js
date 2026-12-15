import postgres from 'postgres';
import { initializeResearch, latestResearch } from './advisorResearch.js';

/** Research can be moved independently: it is shared public evidence, not a
 * wallet-owned record and is never written in a transaction with call data.
 * A nonempty schema opts in explicitly after import; missing DB fails closed.
 */
export function createResearchStore({
  db,
  env = process.env,
  connect = postgres,
}) {
  const schema = env.ARENA_RESEARCH_POSTGRES_SCHEMA;
  if (!schema) {
    return {
      async latest(persona) {
        return latestResearch(db, persona);
      },
      async save({ persona, created, model, note, evidence }) {
        initializeResearch(db);
        db.prepare(
          'INSERT INTO advisor_research(persona,created,model,note,evidence) VALUES(?,?,?,?,?)',
        ).run(persona, created, model, note, JSON.stringify(evidence));
      },
    };
  }
  if (
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw Error('Invalid research PostgreSQL schema');
  if (!env.DATABASE_URL)
    throw Error('Research PostgreSQL backend requires DATABASE_URL');
  // Short-lived connections are intentionally closed even on failure. Do not
  // create a table here: a missing import must fail, not silently erase history.
  async function withSql(operation) {
    const sql = connect(env.DATABASE_URL, { max: 1, connect_timeout: 5 });
    try {
      return await operation(sql);
    } finally {
      await sql.end();
    }
  }
  return {
    async latest(persona) {
      return withSql(async (sql) => {
        const [row] =
          await sql`SELECT created,model,note,evidence FROM ${sql(schema)}.advisor_research WHERE persona=${persona} ORDER BY id DESC LIMIT 1`;
        return row ? { ...row, evidence: JSON.parse(row.evidence) } : null;
      });
    },
    async save({ persona, created, model, note, evidence }) {
      return withSql(async (sql) => {
        await sql`INSERT INTO ${sql(schema)}.advisor_research(persona,created,model,note,evidence) VALUES(${persona},${created},${model},${note},${JSON.stringify(evidence)})`;
      });
    },
  };
}

/** Research on the already schema-bound account pool; caller owns its lifetime. */
export function postgresResearch(sql) {
  if (typeof sql !== 'function') throw new TypeError('PostgreSQL client required');
  return {
    async latest(persona) {
      const [row] = await sql`SELECT created,model,note,evidence FROM advisor_research WHERE persona=${persona} ORDER BY id DESC LIMIT 1`;
      return row ? { ...row, evidence: JSON.parse(row.evidence) } : null;
    },
    async save({ persona, created, model, note, evidence }) {
      await sql`INSERT INTO advisor_research(persona,created,model,note,evidence) VALUES(${persona},${created},${model},${note},${JSON.stringify(evidence)})`;
    },
  };
}
