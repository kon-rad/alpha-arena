import {
  CHARACTER_DATA_CANDIDATES,
  characterDirectory,
  characterList,
  initializeCharacters,
  materializeCharacters,
  projectCharacterDirectory,
} from './personas.js';

/** Async contract while existing call sites are migrated. */
export function sqlitePersonas(db) {
  return {
    async initialize() {
      initializeCharacters(db);
    },
    async list() {
      return characterList(db);
    },
    async directory(revenue) {
      return characterDirectory(db, revenue);
    },
    async ownedCharacterIds(owner) {
      return db.prepare('SELECT id FROM published_characters WHERE owner=?').all(owner).map((row) => row.id);
    },
  };
}

function integer(value, field) {
  if (value === null || value === undefined) return value;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw Error(`Out-of-range character ${field}`);
  return n;
}
function fields(rows, names) {
  return rows.map((row) => {
    const result = { ...row };
    for (const name of names) result[name] = integer(row[name], name);
    return result;
  });
}

/** Uses the same migrated schema as account and call records. */
export function postgresPersonas(sql, { schema = 'public' } = {}) {
  if (
    typeof sql !== 'function' ||
    typeof sql.begin !== 'function' ||
    typeof sql.unsafe !== 'function'
  )
    throw new TypeError('PostgreSQL client required');
  if (
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw new TypeError('Invalid account schema');
  const table = (name) => `"${schema}"."${name}"`;
  const records = async (tx) =>
    materializeCharacters(
      await tx.unsafe(
        `SELECT * FROM ${table('published_characters')} ORDER BY _sqlite_rowid`,
      ),
    );
  return {
    async initialize() {
      await sql.begin(async (tx) => {
        for (const [id, persona, name] of CHARACTER_DATA_CANDIDATES)
          await tx.unsafe(
            `INSERT INTO ${table('agent_data_candidates')} (source_id, persona, name) VALUES ($1,$2,$3) ON CONFLICT (source_id) DO NOTHING`,
            [id, persona, name],
          );
      });
    },
    async list() {
      return records(sql);
    },
    async ownedCharacterIds(owner) {
      const rows = await sql.unsafe(`SELECT id FROM ${table('published_characters')} WHERE owner=$1`, [owner]);
      return rows.map((row) => row.id);
    },
    async directory(revenue, network = process.env.ARENA_CALL_NETWORK) {
      return sql.begin(async (tx) => {
        await tx.unsafe(
          'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
        );
        const characters = await records(tx);
        const candidateRows = await tx.unsafe(
          `SELECT source_id AS id, persona, name FROM ${table('agent_data_candidates')} ORDER BY name`,
        );
        const totalsRows = fields(
          await tx.unsafe(
            `SELECT persona,COUNT(*) AS count FROM ${table('analyst_calls')} WHERE status='completed' GROUP BY persona`,
          ),
          ['count'],
        );
        const localRows = ['hedera:testnet', 'hedera:mainnet'].includes(network)
          ? fields(
              await tx.unsafe(
                `SELECT c.persona,SUM(p.amount) AS amount,SUM(p.seconds) AS seconds,MAX(p.settled) AS "asOf",COUNT(*) AS receipts FROM ${table('analyst_call_payments')} p JOIN ${table('analyst_calls')} c ON c.id=p.call_id WHERE p.state='settled' AND p.tx IS NOT NULL AND p.network=$1 GROUP BY c.persona`,
                [network],
              ),
              ['amount', 'seconds', 'asOf', 'receipts'],
            )
          : [];
        const costRows = localRows.length
          ? fields(
              await tx.unsafe(
                `WITH paid AS (SELECT DISTINCT call_id FROM ${table('analyst_call_payments')} WHERE network=$1 AND state='settled' AND tx IS NOT NULL)
          SELECT c.persona, SUM(COALESCE(i.actual,0)) AS cost,
          MAX(CASE WHEN i.request_id IS NOT NULL AND i.actual IS NULL THEN 1 ELSE 0 END) AS pending,
          MAX(CASE WHEN EXISTS(SELECT 1 FROM ${table('analyst_turns')} t WHERE t.call_id=c.id AND NOT EXISTS (SELECT 1 FROM ${table('compute_inference')} r WHERE r.call_id=t.call_id AND r.request_id=t.request_id)) THEN 1 ELSE 0 END) AS missing
          FROM paid JOIN ${table('analyst_calls')} c ON c.id=paid.call_id LEFT JOIN ${table('compute_inference')} i ON i.call_id=c.id GROUP BY c.persona`,
                [network],
              ),
              ['cost', 'pending', 'missing'],
            )
          : [];
        const ratingRows = (
          await tx.unsafe(
            `SELECT persona,AVG(stars) AS stars,COUNT(*) AS count,MIN(verified_at) AS "asOf" FROM ${table('analyst_reviews')} WHERE verified_at IS NOT NULL AND revoked=0 GROUP BY persona`,
          )
        ).map((row) => ({
          ...row,
          stars: Number(row.stars),
          count: integer(row.count, 'rating count'),
        }));
        return projectCharacterDirectory(characters, revenue, {
          candidateRows,
          totalsRows,
          localRows,
          costRows,
          ratingRows,
          network,
        });
      });
    },
  };
}
