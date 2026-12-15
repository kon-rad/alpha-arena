import postgres from 'postgres';
import { postgresComputeBudget } from '../providers/arena/postgresComputeBudget.js';
import { reconcileCompute } from '../providers/arena/computeReconcile.js';
import { postgresMorpheusFunding } from '../providers/arena/postgresMorpheusFunding.js';
import { morpheusCheckout } from '../providers/arena/morpheusFunding.js';
import { postgresVeniceFunding } from '../providers/arena/postgresVeniceFunding.js';
import { topUpVenice } from '../providers/arena/providerFunding.js';
import { postgresPersonas } from '../providers/arena/personaStore.js';
import { postgresResearch } from '../providers/arena/researchStore.js';
import { researchAdvisor } from '../providers/arena/advisorResearch.js';
import { curatedSources } from '../providers/arena/curatedSources.js';

function resolveSchema(env, purpose) {
  const schema =
    env.ARENA_COMPUTE_POSTGRES_SCHEMA !== undefined
      ? env.ARENA_COMPUTE_POSTGRES_SCHEMA
      : env.ARENA_ACCOUNT_SCHEMA || 'public';
  if (!schema || !/^[a-z][a-z0-9_]{0,39}$/.test(schema) || schema.startsWith('pg_') || schema === 'information_schema')
    throw new Error('A valid ARENA_COMPUTE_POSTGRES_SCHEMA is required');
  if (!env.DATABASE_URL) throw new Error(`DATABASE_URL is required for PostgreSQL ${purpose}`);
  return schema;
}

/** Explicit operator-only reconciliation against an already-migrated schema. */
export async function reconcilePostgresCompute(callId, {
  env = process.env,
  connect = postgres,
  fetchImpl = fetch,
  reconcile = reconcileCompute,
} = {}) {
  const schema = resolveSchema(env, 'reconciliation');
  if (typeof callId !== 'string' || !callId.trim() || callId.length > 160)
    throw new Error('A valid call ID is required');
  const sql = connect(env.DATABASE_URL, { max: 2, connect_timeout: 5, onnotice() {} });
  try {
    const store = postgresComputeBudget(sql, { schema });
    return await reconcile(null, callId, env, fetchImpl, store);
  } finally {
    await sql.end();
  }
}

/** Fund Morpheus using a previously migrated PostgreSQL funding ledger. */
export async function morpheusPostgresCheckout({ id, amount, recoverId, provider, env = process.env, connect = postgres, fetchImpl = fetch }) {
  const schema = resolveSchema(env, 'funding');
  const sql = connect(env.DATABASE_URL, { max: 2, connect_timeout: 5, onnotice() {} });
  try {
    return await morpheusCheckout({ id, amount, recoverId, provider, env, fetchImpl, store: postgresMorpheusFunding(sql, { schema }) });
  } finally { await sql.end(); }
}

/** Submit or reconcile the same Venice intent using the migrated ledger. */
export async function venicePostgresTopUp({ id, provider, env = process.env, connect = postgres, fetchImpl = fetch }) {
  const schema = resolveSchema(env, 'funding');
  const sql = connect(env.DATABASE_URL, { max: 2, connect_timeout: 5, onnotice() {} });
  try { return await topUpVenice({ id, provider, env, fetchImpl, store: postgresVeniceFunding(sql, { schema }) }); }
  finally { await sql.end(); }
}

/** Run operator advisor research against a migrated PostgreSQL account schema. */
export async function researchPostgresAdvisor(personaId, {
  env = process.env,
  connect = postgres,
  fetchImpl = fetch,
  readSources,
} = {}) {
  const schema = resolveSchema(env, 'research');
  if (typeof personaId !== 'string' || !personaId.trim() || personaId.length > 120)
    throw new Error('Unknown advisor.');
  const sql = connect(env.DATABASE_URL, { max: 2, connect_timeout: 5, onnotice() {}, connection: { search_path: schema } });
  try {
    const personas = postgresPersonas(sql, { schema });
    const persona = (await personas.list()).find((item) => item.id === personaId);
    if (!persona) throw new Error('Unknown advisor.');
    let sources = readSources;
    if (!sources) {
      const { fetchSource } = await import('../providers/arena.js');
      sources = curatedSources(fetchSource, { budgetMs: 10000 });
    }
    return await researchAdvisor({
      persona,
      readSources: sources,
      env,
      fetchImpl,
      researchStore: postgresResearch(sql),
    });
  } finally {
    await sql.end();
  }
}
