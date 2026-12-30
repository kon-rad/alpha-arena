import postgres from 'postgres';
import { setTimeout as sleep } from 'node:timers/promises';
import { reconcile } from './deposits.js';
import { postgresMarketplaceCredits } from '../providers/arena/marketplaceCredits.js';
import {
  BASE_NETWORKS,
  getVaultRuntimeConfig,
} from '../providers/arena/marketplaceCatalog.js';

async function run(env) {
  const config = getVaultRuntimeConfig(env);
  const url = new URL(env.BASE_SEPOLIA_RPC_URL);
  let from = Number(env.ARENA_BASE_DEPLOYMENT_BLOCK);
  if (
    url.protocol !== 'https:' ||
    !env.DATABASE_URL ||
    !Number.isSafeInteger(from) ||
    from < 1 ||
    Number(env.ARENA_BASE_CHAIN_ID || 84532) !== 84532 ||
    config.usdcAddress.toLowerCase() !==
      BASE_NETWORKS[84532].usdcAddress.toLowerCase() ||
    (env.ARENA_ACCOUNT_SCHEMA || 'arena_account') !== 'arena_account'
  )
    throw Error('Invalid settings');
  const sql = postgres(env.DATABASE_URL, {
    max: 2,
    connect_timeout: 5,
    onnotice() {},
    connection: { search_path: 'arena_account' },
  });
  const credits = postgresMarketplaceCredits(sql);
  let id = 0;
  async function rpc(method, params) {
    const requestId = ++id;
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error('RPC failed');
    const body = await response.json();
    if (
      body.id !== requestId ||
      body.jsonrpc !== '2.0' ||
      body.error ||
      body.result == null
    )
      throw Error('Invalid response');
    return body.result;
  }
  async function owner(address) {
    const users =
      await sql`SELECT id FROM users WHERE lower(address)=${address} LIMIT 2`;
    return users.length === 1 ? users[0].id : null;
  }
  try {
    await credits.listProducts();
    // Replay from the oldest unresolved block hourly. Restarts replay from
    // deployment, relying on the database transfer key for idempotence.
    let pending = Infinity;
    let retryAt = Date.now() + 3600000;
    for (;;) {
      const next = await reconcile({
        rpc,
        owner,
        from,
        vault: config.vaultAddress,
        treasury: config.treasuryAddress,
        confirm: credits.confirmTopup,
        defer(block) {
          if (block < pending)
            console.warn('Unregistered payer at block', block);
          pending = Math.min(pending, block);
        },
      });
      if (next > from) console.log('Scanned through finalized block', next - 1);
      const caughtUp = next - from < 1000;
      from = next;
      if (caughtUp && Date.now() >= retryAt) {
        from = Math.min(from, pending);
        pending = Infinity;
        retryAt = Date.now() + 3600000;
      }
      if (caughtUp) await sleep(30000);
    }
  } finally {
    await sql.end();
  }
}
run(process.env).catch(() => {
  console.error(
    'Deposit reconciliation stopped. Verify deployment settings, RPC, wallet ownership and migration 002.',
  );
  process.exitCode = 1;
});
