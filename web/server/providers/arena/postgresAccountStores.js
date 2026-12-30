import { eventStories } from './eventStories.js';
import postgres from 'postgres';
import { createHash } from 'node:crypto';
import { migrations } from '../../arena/migration/accountMigrations.js';
import { postgresMarketplaceCredits } from './marketplaceCredits.js';
import { postgresAuth } from './postgresAuth.js';
import { postgresProfiles } from './postgresProfiles.js';
import { postgresDatasets } from './postgresDatasets.js';
import { postgresCallBilling } from './postgresCallBilling.js';
import { postgresComputeBudget } from './postgresComputeBudget.js';
import { postgresVeniceFunding } from './postgresVeniceFunding.js';
import { postgresMorpheusFunding } from './postgresMorpheusFunding.js';
import { postgresCalls } from './callStore.js';
import { postgresCallMemory } from './callMemoryStore.js';
import { postgresNewsEntitlements } from './postgresNewsEntitlements.js';
import { postgresNewsOffers } from './newsOfferStore.js';
import { postgresPersonas } from './personaStore.js';
import { postgresExternalAgentSessions } from './externalAgentSessionStore.js';
import { postgresAgentDirectory } from './postgresAgentDirectory.js';
import { postgresAgentNetworkStore } from './agentNetworkStore.js';
import { postgresRegistry } from './registryStore.js';
import { postgresResearch } from './researchStore.js';

/**
 * Construct all currently ported stores against one pool and one account
 * schema. The experimental account backend uses this bundle as one unit;
 * callers must not split wallet state between SQLite and PostgreSQL.
 * The caller owns the pool and must call close() during shutdown.
 */
export function postgresAccountStores({ url, schema, connect = postgres } = {}) {
  if (typeof url !== 'string' || !url) throw new TypeError('PostgreSQL URL required');
  if (typeof schema !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(schema) || schema.startsWith('pg_') || schema === 'information_schema')
    throw new TypeError('Invalid account schema');
  if (typeof connect !== 'function') throw new TypeError('PostgreSQL connector required');
  // Auth, calls and memory use unqualified identifiers. search_path must be
  // fixed at connection setup, not changed for a single pooled request.
  const sql = connect(url, { max: 8, connect_timeout: 5, onnotice() {}, connection: { search_path: schema } });
  const expected = migrations.map(({ version, name, sql }) => ({
    version, name, checksum: createHash('sha256').update(sql).digest('hex'),
  }));
  const credits = postgresMarketplaceCredits(sql);
  let creditsReady = false;
  const veniceFunding = postgresVeniceFunding(sql, { schema });
  const morpheusFunding = postgresMorpheusFunding(sql, { schema });
  const events = eventStories(sql);
  let eventsReady = false;
  let closed = false;
  return {
    get eventStories() { return eventsReady && !closed ? events : null; },
    get marketplaceCredits() { return creditsReady && !closed ? credits : null; },
    auth: postgresAuth(sql),
    profiles: postgresProfiles(sql),
    personas: postgresPersonas(sql, { schema }),
    externalAgentSessions: postgresExternalAgentSessions(sql, { schema }),
    agentDirectory: postgresAgentDirectory(sql, { schema }),
    agentNetwork: postgresAgentNetworkStore(sql, { schema }),
    registry: postgresRegistry(sql, { schema }),
    research: postgresResearch(sql),
    datasets: postgresDatasets(sql, { schema }),
    calls: postgresCalls(sql),
    memory: postgresCallMemory(sql),
    billing: postgresCallBilling(sql, { schema }),
    compute: postgresComputeBudget(sql, { schema, veniceFunding }),
    veniceFunding,
    morpheusFunding,
    newsEntitlements: postgresNewsEntitlements(sql),
    newsOffers: postgresNewsOffers(sql),
    async ready() {
      if (closed) throw Error('PostgreSQL account store is closed');
      const [where] = await sql`SELECT current_schema() AS schema`;
      if (where?.schema !== schema) {
        creditsReady = false;
        throw Error('PostgreSQL account schema unavailable');
      }
      const rows = await sql`SELECT version, name, checksum FROM arena_schema_migrations ORDER BY version`;
      if (!rows.length || rows.some(({ version, name, checksum }, i) =>
        version !== expected[i]?.version || name !== expected[i]?.name || checksum !== expected[i]?.checksum)) {
        creditsReady = false;
        throw Error('PostgreSQL account schema is not compatible');
      }
      eventsReady = rows.some(row => row.version === 3);
      if (eventsReady) events.start();
      creditsReady = rows.some((row) => row.version === 2);
    },
    async close() {
      if (closed) return;
      closed = true;
      events.stop();
      await sql.end();
    },
  };
}
