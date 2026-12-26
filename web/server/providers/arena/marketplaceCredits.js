import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  DATA_PRODUCTS_CATALOG,
  FREE_RESOURCE_KEYS,
  findPackForResource,
  findProductById,
  getVaultRuntimeConfig,
} from './marketplaceCatalog.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const QUOTE_TTL_MS = 15 * 60 * 1000;

function makeError(status, message, code = 'MARKETPLACE_ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function assertPositiveInt(value, field) {
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw makeError(
      400,
      `${field} must be a positive integer in USDC micro-units`,
    );
  }
  return num;
}

function assertIdempotencyKey(key) {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9._:-]{8,120}$/.test(key)) {
    throw makeError(400, 'Valid idempotencyKey (8-120 chars) is required');
  }
  return key;
}

/**
 * Phase 3 Marketplace Credits, Base USDC Top-up Quotes, and 30-day Pack Entitlements store.
 * Maintains an append-only balanced double-entry ledger in integer USDC micro-units.
 * SQLite for local use and tests. The account pool uses postgresMarketplaceCredits below.
 */
export function createMarketplaceCreditsStore({
  dbPath = ':memory:',
  now = () => Date.now(),
  env = process.env,
} = {}) {
  if (env.NODE_ENV === 'production' && (!dbPath || dbPath === ':memory:')) {
    throw makeError(503, 'Persistent marketplace storage required');
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS credit_accounts (
      owner TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USDC',
      available_micros INTEGER NOT NULL DEFAULT 0 CHECK (available_micros >= 0),
      reserved_micros INTEGER NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner, currency)
    );

    CREATE TABLE IF NOT EXISTS credit_ledger_transactions (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      kind TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USDC',
      amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      UNIQUE (owner, operation_id)
    );

    CREATE TABLE IF NOT EXISTS credit_ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_id TEXT NOT NULL REFERENCES credit_ledger_transactions(id),
      account_code TEXT NOT NULL,
      owner TEXT NOT NULL,
      delta_micros INTEGER NOT NULL CHECK (delta_micros <> 0),
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_topup_quotes (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      asset TEXT NOT NULL,
      vault_address TEXT NOT NULL,
      recipient TEXT NOT NULL,
      amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
      state TEXT NOT NULL DEFAULT 'offered',
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (owner, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS credit_topups (
      id TEXT PRIMARY KEY,
      quote_id TEXT REFERENCES credit_topup_quotes(id),
      owner TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      transfer_id TEXT NOT NULL,
      tx_hash TEXT NOT NULL,
      payer TEXT NOT NULL,
      amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
      state TEXT NOT NULL DEFAULT 'confirmed',
      ledger_tx_id TEXT REFERENCES credit_ledger_transactions(id),
      confirmed_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (chain_id, transfer_id)
    );

    CREATE TABLE IF NOT EXISTS data_purchases (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      product_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      price_micros INTEGER NOT NULL CHECK (price_micros > 0),
      currency TEXT NOT NULL DEFAULT 'USDC',
      ledger_tx_id TEXT NOT NULL REFERENCES credit_ledger_transactions(id),
      entitlement_starts_at INTEGER NOT NULL,
      entitlement_expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (owner, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS data_entitlements (
      owner TEXT NOT NULL,
      product_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      starts_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner, product_id)
    );
  `);

  function ensureAccount(owner, ts) {
    db.prepare(
      `INSERT OR IGNORE INTO credit_accounts (owner, currency, available_micros, reserved_micros, updated_at)
       VALUES (?, 'USDC', 0, 0, ?)`,
    ).run(owner, ts);
  }

  function getAccountSummary(owner) {
    if (!owner) throw makeError(401, 'Sign in required');
    const ts = now();
    const acct = db
      .prepare(
        `SELECT available_micros, reserved_micros, updated_at
         FROM credit_accounts WHERE owner = ? AND currency = 'USDC'`,
      )
      .get(owner);

    const entitlements = db
      .prepare(
        `SELECT product_id, revision, starts_at, expires_at, status, updated_at
         FROM data_entitlements WHERE owner = ? ORDER BY expires_at DESC`,
      )
      .all(owner);

    const purchases = db
      .prepare(
        `SELECT id, product_id, revision, price_micros, currency, ledger_tx_id,
                entitlement_starts_at, entitlement_expires_at, created_at
         FROM data_purchases WHERE owner = ? ORDER BY created_at DESC LIMIT 25`,
      )
      .all(owner);

    const topups = db
      .prepare(
        `SELECT id, quote_id, chain_id, transfer_id, tx_hash, amount_micros, state, confirmed_at
         FROM credit_topups WHERE owner = ? ORDER BY confirmed_at DESC LIMIT 25`,
      )
      .all(owner);

    return formatSummary(env, ts, acct, entitlements, purchases, topups);
  }

  function createTopupQuote(
    owner,
    { amountMicros, idempotencyKey, chainId } = {},
  ) {
    if (!owner) throw makeError(401, 'Sign in required');
    const amount = assertPositiveInt(amountMicros, 'amountMicros');
    const key = assertIdempotencyKey(idempotencyKey);
    const vault = getVaultRuntimeConfig(env);
    const selectedChain = Number(chainId || vault.chainId);
    if (selectedChain !== vault.chainId) {
      throw makeError(
        400,
        `Unsupported chainId ${selectedChain}; expected ${vault.chainId}`,
      );
    }

    const existing = db
      .prepare(
        `SELECT * FROM credit_topup_quotes WHERE owner = ? AND idempotency_key = ?`,
      )
      .get(owner, key);
    if (existing) {
      if (existing.amount_micros !== amount) {
        throw makeError(
          409,
          'Idempotency key already used with different amount',
        );
      }
      return formatQuote(existing);
    }

    const ts = now();
    const id = `qt_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const expiresAt = ts + QUOTE_TTL_MS;
    db.prepare(
      `INSERT INTO credit_topup_quotes
       (id, owner, idempotency_key, chain_id, asset, vault_address, recipient, amount_micros, state, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'offered', ?, ?)`,
    ).run(
      id,
      owner,
      key,
      vault.chainId,
      vault.usdcAddress,
      vault.vaultAddress || 'unconfigured-base-sepolia-vault',
      vault.treasuryAddress || 'unconfigured-treasury',
      amount,
      expiresAt,
      ts,
    );

    const row = db
      .prepare(`SELECT * FROM credit_topup_quotes WHERE id = ?`)
      .get(id);
    return formatQuote(row);
  }

  function confirmTopup(
    owner,
    { quoteId = null, chainId, transferId, txHash, payer, amountMicros } = {},
  ) {
    if (!owner) throw makeError(401, 'Sign in required');
    const amount = assertPositiveInt(amountMicros, 'amountMicros');
    const vault = getVaultRuntimeConfig(env);
    const resolvedChain = Number(chainId || vault.chainId);
    if (!transferId || typeof transferId !== 'string') {
      throw makeError(400, 'transferId is required');
    }
    if (!txHash || typeof txHash !== 'string') {
      throw makeError(400, 'txHash is required');
    }

    const existing = db
      .prepare(
        `SELECT * FROM credit_topups WHERE chain_id = ? AND transfer_id = ?`,
      )
      .get(resolvedChain, transferId);
    if (existing) {
      if (existing.owner !== owner) {
        throw makeError(409, 'Transfer already claimed by another account');
      }
      const acct = db
        .prepare(
          `SELECT available_micros FROM credit_accounts WHERE owner = ? AND currency = 'USDC'`,
        )
        .get(owner);
      return {
        id: existing.id,
        duplicate: true,
        amountMicros: String(existing.amount_micros),
        availableMicros: String(acct ? acct.available_micros : 0),
        ledgerTxId: existing.ledger_tx_id,
      };
    }

    const ts = now();
    const topupId = `tp_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const ledgerTxId = `ltx_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

    db.exec('BEGIN IMMEDIATE');
    try {
      ensureAccount(owner, ts);
      db.prepare(
        `INSERT INTO credit_ledger_transactions (id, owner, kind, operation_id, currency, amount_micros, metadata_json, created_at)
         VALUES (?, ?, 'topup', ?, 'USDC', ?, ?, ?)`,
      ).run(
        ledgerTxId,
        owner,
        `topup:${resolvedChain}:${transferId}`,
        amount,
        JSON.stringify({ txHash, quoteId, payer: payer || owner }),
        ts,
      );

      // Balanced double-entry postings: sum(delta_micros) === 0
      db.prepare(
        `INSERT INTO credit_ledger_entries (tx_id, account_code, owner, delta_micros, created_at)
         VALUES (?, 'platform_clearing', 'platform', ?, ?)`,
      ).run(ledgerTxId, -amount, ts);
      db.prepare(
        `INSERT INTO credit_ledger_entries (tx_id, account_code, owner, delta_micros, created_at)
         VALUES (?, 'user_available', ?, ?, ?)`,
      ).run(ledgerTxId, owner, amount, ts);

      db.prepare(
        `UPDATE credit_accounts SET available_micros = available_micros + ?, updated_at = ?
         WHERE owner = ? AND currency = 'USDC'`,
      ).run(amount, ts, owner);

      db.prepare(
        `INSERT INTO credit_topups
         (id, quote_id, owner, chain_id, transfer_id, tx_hash, payer, amount_micros, state, ledger_tx_id, confirmed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`,
      ).run(
        topupId,
        quoteId,
        owner,
        resolvedChain,
        transferId,
        txHash,
        payer || owner,
        amount,
        ledgerTxId,
        ts,
        ts,
      );

      if (quoteId) {
        db.prepare(
          `UPDATE credit_topup_quotes SET state = 'confirmed' WHERE id = ? AND owner = ?`,
        ).run(quoteId, owner);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const acct = db
      .prepare(
        `SELECT available_micros FROM credit_accounts WHERE owner = ? AND currency = 'USDC'`,
      )
      .get(owner);
    return {
      id: topupId,
      duplicate: false,
      amountMicros: String(amount),
      availableMicros: String(acct.available_micros),
      ledgerTxId,
    };
  }

  function purchasePack(owner, { productId, idempotencyKey } = {}) {
    if (!owner) throw makeError(401, 'Sign in required');
    const key = assertIdempotencyKey(idempotencyKey);
    const product = findProductById(productId);
    if (!product) throw makeError(404, `Unknown data product: ${productId}`);
    if (
      product.status !== 'published' ||
      !product.pilotCleared ||
      product.components.length === 0
    ) {
      throw makeError(
        409,
        `Pack "${product.name}" is not yet cleared for commercial sale`,
        'PACK_NOT_CLEARED',
      );
    }

    const existing = db
      .prepare(
        `SELECT * FROM data_purchases WHERE owner = ? AND idempotency_key = ?`,
      )
      .get(owner, key);
    if (existing) {
      if (existing.product_id !== product.id) {
        throw makeError(
          409,
          'Idempotency key already used for a different product',
        );
      }
      return {
        id: existing.id,
        duplicate: true,
        productId: existing.product_id,
        revision: existing.revision,
        priceMicros: String(existing.price_micros),
        currency: existing.currency,
        ledgerTxId: existing.ledger_tx_id,
        startsAt: new Date(existing.entitlement_starts_at).toISOString(),
        expiresAt: new Date(existing.entitlement_expires_at).toISOString(),
      };
    }

    const ts = now();
    const purchaseId = `pur_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const ledgerTxId = `ltx_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

    db.exec('BEGIN IMMEDIATE');
    try {
      ensureAccount(owner, ts);
      const acct = db
        .prepare(
          `SELECT available_micros FROM credit_accounts WHERE owner = ? AND currency = 'USDC'`,
        )
        .get(owner);

      if (!acct || acct.available_micros < product.priceMicros) {
        throw makeError(
          402,
          `Insufficient USDC credits: need ${product.priceMicros}, have ${acct ? acct.available_micros : 0}`,
          'INSUFFICIENT_CREDITS',
        );
      }

      const prevEnt = db
        .prepare(
          `SELECT starts_at, expires_at FROM data_entitlements WHERE owner = ? AND product_id = ?`,
        )
        .get(owner, product.id);

      const baseTime =
        prevEnt && prevEnt.expires_at > ts ? prevEnt.expires_at : ts;
      const startsAt =
        prevEnt && prevEnt.expires_at > ts ? prevEnt.starts_at : ts;
      const expiresAt = baseTime + product.termDays * DAY_MS;

      db.prepare(
        `INSERT INTO credit_ledger_transactions (id, owner, kind, operation_id, currency, amount_micros, metadata_json, created_at)
         VALUES (?, ?, 'pack_purchase', ?, 'USDC', ?, ?, ?)`,
      ).run(
        ledgerTxId,
        owner,
        `purchase:${key}`,
        product.priceMicros,
        JSON.stringify({ productId: product.id, revision: product.revision }),
        ts,
      );

      db.prepare(
        `INSERT INTO credit_ledger_entries (tx_id, account_code, owner, delta_micros, created_at)
         VALUES (?, 'user_available', ?, ?, ?)`,
      ).run(ledgerTxId, owner, -product.priceMicros, ts);
      db.prepare(
        `INSERT INTO credit_ledger_entries (tx_id, account_code, owner, delta_micros, created_at)
         VALUES (?, 'platform_revenue', 'platform', ?, ?)`,
      ).run(ledgerTxId, product.priceMicros, ts);

      db.prepare(
        `UPDATE credit_accounts SET available_micros = available_micros - ?, updated_at = ?
         WHERE owner = ? AND currency = 'USDC'`,
      ).run(product.priceMicros, ts, owner);

      db.prepare(
        `INSERT INTO data_purchases
         (id, owner, product_id, revision, idempotency_key, price_micros, currency, ledger_tx_id, entitlement_starts_at, entitlement_expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'USDC', ?, ?, ?, ?)`,
      ).run(
        purchaseId,
        owner,
        product.id,
        product.revision,
        key,
        product.priceMicros,
        ledgerTxId,
        startsAt,
        expiresAt,
        ts,
      );

      db.prepare(
        `INSERT INTO data_entitlements (owner, product_id, revision, starts_at, expires_at, status, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?)
         ON CONFLICT(owner, product_id) DO UPDATE SET
           revision = excluded.revision,
           starts_at = excluded.starts_at,
           expires_at = excluded.expires_at,
           status = 'active',
           updated_at = excluded.updated_at`,
      ).run(owner, product.id, product.revision, startsAt, expiresAt, ts);

      db.exec('COMMIT');

      const updatedAcct = db
        .prepare(
          `SELECT available_micros FROM credit_accounts WHERE owner = ? AND currency = 'USDC'`,
        )
        .get(owner);

      return {
        id: purchaseId,
        duplicate: false,
        productId: product.id,
        revision: product.revision,
        priceMicros: String(product.priceMicros),
        currency: 'USDC',
        ledgerTxId,
        availableMicros: String(updatedAcct.available_micros),
        startsAt: new Date(startsAt).toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
      };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function authorizeResource(owner, resourceKey) {
    return authorize(owner, resourceKey, now(), (productId) =>
      db
        .prepare(
          `SELECT product_id, expires_at, status FROM data_entitlements
         WHERE owner = ? AND product_id IN (?, 'all-access')
         ORDER BY expires_at DESC LIMIT 1`,
        )
        .get(owner, productId),
    );
  }

  function verifyLedgerBalanced() {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(delta_micros), 0) AS net FROM credit_ledger_entries`,
      )
      .get();
    return row.net === 0;
  }

  return {
    listProducts: (options) => marketplaceCatalog(env, true, options),
    getAccountSummary,
    createTopupQuote,
    confirmTopup,
    purchasePack,
    authorizeResource,
    verifyLedgerBalanced,
    close: () => db.close(),
  };
}

export function marketplaceCatalog(
  env,
  enabled,
  { includePreview = true } = {},
) {
  const vault = getVaultRuntimeConfig(env);
  const items = DATA_PRODUCTS_CATALOG.filter(
    (p) => includePreview || p.status === 'published',
  ).map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    kind: p.kind,
    revision: p.revision,
    priceMicros: String(p.priceMicros),
    priceUsdc: Number((p.priceMicros / 1_000_000).toFixed(6)),
    termDays: p.termDays,
    currency: p.currency,
    status: p.status,
    pilotCleared: p.pilotCleared,
    purchasable:
      enabled &&
      p.status === 'published' &&
      p.pilotCleared &&
      p.components.length > 0,
    components: p.components,
  }));
  return { products: items, vault };
}

function formatQuote(row) {
  return {
    id: row.id,
    chainId: Number(row.chain_id),
    asset: row.asset,
    vaultAddress: row.vault_address,
    recipient: row.recipient,
    amountMicros: String(row.amount_micros),
    currency: 'USDC',
    state: row.state,
    expiresAt: new Date(row.expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function authorize(owner, resourceKey, ts, lookup) {
  if (!resourceKey || typeof resourceKey !== 'string') {
    throw makeError(400, 'resource parameter is required');
  }
  if (FREE_RESOURCE_KEYS.has(resourceKey)) {
    return { allowed: true, reason: 'free', resourceKey };
  }
  const pack = findPackForResource(resourceKey);
  if (!pack) {
    return { allowed: false, reason: 'rights_unavailable', resourceKey };
  }
  if (pack.status !== 'published' || !pack.pilotCleared) {
    return {
      allowed: false,
      reason: 'rights_unavailable',
      resourceKey,
      productId: pack.id,
    };
  }
  if (!owner) {
    return {
      allowed: false,
      reason: 'sign_in_required',
      resourceKey,
      productId: pack.id,
    };
  }

  const result = lookup(pack.id);
  const decide = (ent) => {
    if (!ent) {
      return {
        allowed: false,
        reason: 'pack_required',
        resourceKey,
        productId: pack.id,
      };
    }
    if (ent.status !== 'active' || ent.expires_at <= ts) {
      return {
        allowed: false,
        reason: 'expired',
        resourceKey,
        productId: ent.product_id,
        expiresAt: new Date(ent.expires_at).toISOString(),
      };
    }
    return {
      allowed: true,
      reason: 'entitled',
      resourceKey,
      productId: ent.product_id,
      expiresAt: new Date(ent.expires_at).toISOString(),
    };
  };
  return result instanceof Promise ? result.then(decide) : decide(result);
}

function formatSummary(
  env,
  ts,
  acct,
  entitlementsRows,
  purchasesRows,
  topupsRows,
) {
  const entitlements = entitlementsRows.map((row) => ({
    productId: row.product_id,
    revision: row.revision,
    startsAt: new Date(row.starts_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    active: row.status === 'active' && row.expires_at > ts,
    status:
      row.status === 'active' && row.expires_at <= ts ? 'expired' : row.status,
  }));
  const purchases = purchasesRows.map((row) => ({
    id: row.id,
    productId: row.product_id,
    revision: row.revision,
    priceMicros: String(row.price_micros),
    currency: row.currency,
    ledgerTxId: row.ledger_tx_id,
    startsAt: new Date(row.entitlement_starts_at).toISOString(),
    expiresAt: new Date(row.entitlement_expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  }));
  const topups = topupsRows.map((row) => ({
    id: row.id,
    quoteId: row.quote_id,
    chainId: Number(row.chain_id),
    transferId: row.transfer_id,
    txHash: row.tx_hash,
    amountMicros: String(row.amount_micros),
    state: row.state,
    confirmedAt: new Date(row.confirmed_at).toISOString(),
  }));
  return {
    currency: 'USDC',
    availableMicros: String(acct ? acct.available_micros : 0),
    reservedMicros: String(acct ? acct.reserved_micros : 0),
    entitlements,
    purchases,
    topups,
    vault: getVaultRuntimeConfig(env),
  };
}

// Uses the account pool's fixed search_path. Only the migration runner owns DDL.
export function postgresMarketplaceCredits(
  sql,
  { now = Date.now, env = process.env } = {},
) {
  function configured() {
    const vault = getVaultRuntimeConfig(env);
    return (
      Number(env.ARENA_BASE_CHAIN_ID || vault.chainId) === vault.chainId &&
      [vault.usdcAddress, vault.vaultAddress, vault.treasuryAddress].every(
        (address) =>
          /^0x[0-9a-f]{40}$/i.test(address) && !/^0x0{40}$/i.test(address),
      )
    );
  }
  function requireVault() {
    if (!configured()) throw makeError(503, 'Marketplace payments unavailable');
    return getVaultRuntimeConfig(env);
  }
  async function listProducts(options) {
    // Verify the pool and purchase tables even after initial readiness.
    await sql`SELECT 1 FROM credit_accounts, credit_ledger_transactions, credit_ledger_entries,
      data_products, data_purchases, data_entitlements, credit_topups, credit_topup_quotes LIMIT 0`;
    const catalog = marketplaceCatalog(env, configured(), options);
    const rows =
      await sql`SELECT id, status, active_revision FROM data_products`;
    for (const product of catalog.products) {
      const stored = rows.find((row) => row.id === product.id);
      if (
        stored &&
        (stored.status !== 'published' ||
          stored.active_revision !== product.revision)
      )
        product.purchasable = false;
    }
    return catalog;
  }

  async function getAccountSummary(owner) {
    if (!owner) throw makeError(401, 'Sign in required');
    return sql.begin(
      'isolation level repeatable read read only',
      async (tx) => {
        const [acct] =
          await tx`SELECT available_micros, reserved_micros FROM credit_accounts
        WHERE owner = ${owner} AND currency = 'USDC'`;
        const entitlements =
          await tx`SELECT * FROM data_entitlements WHERE owner = ${owner} ORDER BY expires_at DESC`;
        const purchases =
          await tx`SELECT * FROM data_purchases WHERE owner = ${owner} ORDER BY created_at DESC LIMIT 25`;
        const topups =
          await tx`SELECT * FROM credit_topups WHERE owner = ${owner} ORDER BY confirmed_at DESC LIMIT 25`;
        return formatSummary(env, now(), acct, entitlements, purchases, topups);
      },
    );
  }

  async function createTopupQuote(
    owner,
    { amountMicros, idempotencyKey, chainId } = {},
  ) {
    if (!owner) throw makeError(401, 'Sign in required');
    const vault = requireVault();
    const amount = assertPositiveInt(amountMicros, 'amountMicros');
    const key = assertIdempotencyKey(idempotencyKey);
    if (Number(chainId ?? vault.chainId) !== vault.chainId)
      throw makeError(400, 'Unsupported chainId');
    const ts = now();
    const [row] = await sql`INSERT INTO credit_topup_quotes
      (id, owner, idempotency_key, chain_id, asset, vault_address, recipient, amount_micros, expires_at, created_at)
      VALUES (${'qt_' + randomUUID()}, ${owner}, ${key}, ${vault.chainId}, ${vault.usdcAddress},
        ${vault.vaultAddress}, ${vault.treasuryAddress}, ${amount}, ${new Date(ts + QUOTE_TTL_MS)}, ${new Date(ts)})
      ON CONFLICT (owner, idempotency_key) DO UPDATE SET idempotency_key = excluded.idempotency_key
      RETURNING *`;
    if (
      String(row.amount_micros) !== String(amount) ||
      Number(row.chain_id) !== vault.chainId
    )
      throw makeError(409, 'Idempotency key already used with different quote');
    return formatQuote(row);
  }

  // Serialize all mutations for an owner before checking retries, funds or renewal dates.
  async function lockAccount(tx, owner) {
    await tx`INSERT INTO credit_accounts (owner) VALUES (${owner}) ON CONFLICT DO NOTHING`;
    const [account] = await tx`SELECT available_micros FROM credit_accounts
      WHERE owner = ${owner} AND currency = 'USDC' FOR UPDATE`;
    return account.available_micros;
  }
  async function post(tx, owner, operation, delta, metadata, timestamp) {
    const id = 'ltx_' + randomUUID();
    const kind = delta > 0 ? 'topup' : 'pack_purchase';
    const counter = delta > 0 ? 'platform_clearing' : 'platform_revenue';
    await tx`INSERT INTO credit_ledger_transactions (id,owner,kind,operation_id,amount_micros,metadata,created_at)
      VALUES (${id},${owner},${kind},${operation},${Math.abs(delta)},${tx.json(metadata)},${timestamp})`;
    await tx`INSERT INTO credit_ledger_entries (tx_id,account_code,owner,delta_micros,created_at)
      VALUES (${id},'user_available',${owner},${delta},${timestamp}),
             (${id},${counter},'platform',${-delta},${timestamp})`;
    const [account] =
      await tx`UPDATE credit_accounts SET available_micros = available_micros + ${delta},
      updated_at = ${timestamp} WHERE owner = ${owner} AND currency = 'USDC' RETURNING available_micros`;
    return {
      ledgerTxId: id,
      availableMicros: String(account.available_micros),
    };
  }

  // Internal settlement only. A trusted reconciler supplies verified transfers.
  async function confirmTopup(
    owner,
    { quoteId = null, chainId, transferId, txHash, payer, amountMicros } = {},
  ) {
    if (!owner) throw makeError(401, 'Sign in required');
    const amount = assertPositiveInt(amountMicros, 'amountMicros');
    const chain = getVaultRuntimeConfig(env).chainId;
    if (Number(chainId ?? chain) !== chain)
      throw makeError(400, 'Unsupported chainId');
    if (
      !transferId ||
      typeof transferId !== 'string' ||
      !txHash ||
      typeof txHash !== 'string'
    )
      throw makeError(400, 'transferId and txHash are required');
    return sql.begin(async (tx) => {
      // A transfer is globally unique even when two different owners race.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'topup:' + chain + ':' + transferId},0))`;
      const balance = await lockAccount(tx, owner);
      const [existing] =
        await tx`SELECT * FROM credit_topups WHERE chain_id=${chain} AND transfer_id=${transferId}`;
      if (existing) {
        if (
          existing.owner !== owner ||
          String(existing.amount_micros) !== String(amount) ||
          existing.tx_hash !== txHash ||
          existing.quote_id !== quoteId
        )
          throw makeError(
            409,
            'Transfer already claimed with different details',
          );
        return {
          id: existing.id,
          duplicate: true,
          amountMicros: String(amount),
          availableMicros: String(balance),
          ledgerTxId: existing.ledger_tx_id,
        };
      }
      const timestamp = new Date(now());
      if (quoteId !== null) {
        const [quote] =
          await tx`UPDATE credit_topup_quotes SET state='confirmed' WHERE id=${quoteId}
          AND owner=${owner} AND chain_id=${chain} AND amount_micros=${amount} AND state='offered' RETURNING id`;
        if (!quote)
          throw makeError(409, 'Top-up quote mismatch or already claimed');
      }
      const id = 'tp_' + randomUUID();
      const posting = await post(
        tx,
        owner,
        'topup:' + chain + ':' + transferId,
        amount,
        { txHash, quoteId, payer: payer || owner },
        timestamp,
      );
      await tx`INSERT INTO credit_topups (id,quote_id,owner,chain_id,transfer_id,tx_hash,payer,amount_micros,ledger_tx_id,confirmed_at,created_at)
        VALUES (${id},${quoteId},${owner},${chain},${transferId},${txHash},${payer || owner},${amount},${posting.ledgerTxId},${timestamp},${timestamp})`;
      return { id, duplicate: false, amountMicros: String(amount), ...posting };
    });
  }

  async function purchasePack(owner, { productId, idempotencyKey } = {}) {
    if (!owner) throw makeError(401, 'Sign in required');
    requireVault();
    const key = assertIdempotencyKey(idempotencyKey);
    const p = findProductById(productId);
    if (!p) throw makeError(404, 'Unknown data product');
    if (p.status !== 'published' || !p.pilotCleared || !p.components.length)
      throw makeError(
        409,
        'Pack not yet cleared for commercial sale',
        'PACK_NOT_CLEARED',
      );
    return sql.begin(async (tx) => {
      const balance = await lockAccount(tx, owner);
      const [prior] =
        await tx`SELECT * FROM data_purchases WHERE owner=${owner} AND idempotency_key=${key}`;
      if (prior) {
        if (prior.product_id !== productId)
          throw makeError(
            409,
            'Idempotency key already used for a different product',
          );
        return {
          id: prior.id,
          duplicate: true,
          productId,
          revision: prior.revision,
          priceMicros: String(prior.price_micros),
          currency: prior.currency,
          ledgerTxId: prior.ledger_tx_id,
          startsAt: prior.entitlement_starts_at.toISOString(),
          expiresAt: prior.entitlement_expires_at.toISOString(),
        };
      }
      if (BigInt(balance) < BigInt(p.priceMicros))
        throw makeError(
          402,
          'Insufficient USDC credits',
          'INSUFFICIENT_CREDITS',
        );
      // Migration 002 creates an empty catalog. Materialize the canonical pack for both foreign keys.
      await tx`INSERT INTO data_products (id,slug,name,description,kind,active_revision,status)
        VALUES (${p.id},${p.slug},${p.name},${p.description},${p.kind},${p.revision},${p.status}) ON CONFLICT (id) DO NOTHING`;
      const [product] =
        await tx`SELECT status,active_revision FROM data_products WHERE id=${productId} FOR SHARE`;
      if (
        product.status !== 'published' ||
        product.active_revision !== p.revision
      )
        throw makeError(409, 'Pack unavailable', 'PACK_NOT_CLEARED');
      const [prev] =
        await tx`SELECT * FROM data_entitlements WHERE owner=${owner} AND product_id=${productId} FOR UPDATE`;
      const ts = new Date(now());
      const renew = prev?.status === 'active' && prev.expires_at > ts;
      const start = renew ? prev.starts_at : ts;
      const end = new Date(
        (renew ? prev.expires_at : ts).getTime() + p.termDays * DAY_MS,
      );
      const posting = await post(
        tx,
        owner,
        'purchase:' + key,
        -p.priceMicros,
        { productId, revision: p.revision },
        ts,
      );
      const id = 'pur_' + randomUUID();
      await tx`INSERT INTO data_purchases (id,owner,product_id,revision,idempotency_key,price_micros,ledger_tx_id,entitlement_starts_at,entitlement_expires_at,created_at)
        VALUES (${id},${owner},${productId},${p.revision},${key},${p.priceMicros},${posting.ledgerTxId},${start},${end},${ts})`;
      await tx`INSERT INTO data_entitlements (owner,product_id,revision,starts_at,expires_at,updated_at)
        VALUES (${owner},${productId},${p.revision},${start},${end},${ts})
        ON CONFLICT(owner,product_id) DO UPDATE SET revision=excluded.revision,starts_at=excluded.starts_at,
          expires_at=excluded.expires_at,status='active',updated_at=excluded.updated_at`;
      return {
        id,
        duplicate: false,
        productId,
        revision: p.revision,
        priceMicros: String(p.priceMicros),
        currency: p.currency,
        ...posting,
        startsAt: start.toISOString(),
        expiresAt: end.toISOString(),
      };
    });
  }
  async function authorizeResource(owner, resourceKey) {
    return authorize(owner, resourceKey, now(), async (productId) => {
      const [ent] =
        await sql`SELECT product_id,status,expires_at FROM data_entitlements WHERE owner=${owner}
        AND product_id IN (${productId},'all-access') ORDER BY (status='active') DESC,expires_at DESC LIMIT 1`;
      return ent;
    });
  }
  async function verifyLedgerBalanced() {
    const [row] =
      await sql`SELECT NOT EXISTS (SELECT tx_id FROM credit_ledger_entries GROUP BY tx_id HAVING sum(delta_micros)<>0) AS balanced`;
    return row.balanced;
  }
  return {
    listProducts,
    getAccountSummary,
    createTopupQuote,
    confirmTopup,
    purchasePack,
    authorizeResource,
    verifyLedgerBalanced,
  };
}
