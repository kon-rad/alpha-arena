import { randomUUID } from 'node:crypto';
import { normalizeSnapshot } from './datasets.js';

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const text = (value, max) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    fail(400, 'Invalid listing field');
  return value.trim();
};
const integer = (value, name) => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw Error(`Invalid stored ${name}`);
  return n;
};
const rowNumbers = (row) =>
  row && {
    ...row,
    ...(row.price !== undefined ? { price: integer(row.price, 'price') } : {}),
    ...(row.count !== undefined ? { count: integer(row.count, 'count') } : {}),
    ...(row.purchases !== undefined
      ? { purchases: integer(row.purchases, 'purchases') }
      : {}),
  };

/**
 * PostgreSQL snapshot marketplace persistence. The caller owns wallet/session
 * verification and payment validation. This repository does not settle money.
 * It is intentionally not wired into the SQLite account handler: account and
 * marketplace data must share the same migrated owner identities first.
 */
export function postgresDatasets(sql, { schema = 'public' } = {}) {
  if (
    typeof sql !== 'function' ||
    typeof sql.begin !== 'function' ||
    typeof sql.unsafe !== 'function'
  )
    throw new TypeError('PostgreSQL client required');
  if (
    typeof schema !== 'string' ||
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw new TypeError('Invalid account schema');
  const datasets = `"${schema}".arena_datasets`;
  const purchases = `"${schema}".arena_purchases`;
  const meta = 'id,wallet,name,source,license,price,count,published';
  return {
    async list() {
      const rows = await sql.unsafe(`SELECT ${meta},
        (SELECT count(*) FROM ${purchases} p WHERE p.dataset=d.id AND p.state='settled') AS purchases
        FROM ${datasets} d ORDER BY purchases DESC,published DESC,id LIMIT 200`);
      return rows.map(rowNumbers);
    },
    async find(id) {
      const [row] = await sql.unsafe(
        `SELECT ${meta},owner FROM ${datasets} WHERE id=$1`,
        [id],
      );
      return rowNumbers(row);
    },
    async publish({
      user,
      name,
      source,
      license,
      price,
      snapshot,
      id = randomUUID(),
      published = new Date().toISOString(),
    }) {
      if (!user?.id || !user?.address) fail(401, 'Sign in to publish');
      name = text(name, 80);
      source = text(source, 300);
      license = text(license, 240);
      let url;
      try {
        url = new URL(source);
      } catch {}
      if (url?.protocol !== 'https:' || url.username || url.password)
        fail(400, 'Provide an HTTPS source link');
      if (!Number.isSafeInteger(price) || price < 0 || price > 1000000000)
        fail(400, 'Invalid USD price');
      const normalized = normalizeSnapshot(snapshot);
      // The listing limit is per owner across all API processes. Serialize only
      // publication for this owner, without holding a lock over network calls.
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${user.id}, 1907761470))`;
        const [{ n }] = await tx.unsafe(
          `SELECT count(*) AS n FROM ${datasets} WHERE owner=$1`,
          [user.id],
        );
        if (integer(n, 'listing count') >= 100)
          fail(429, 'Provider listing limit reached');
        await tx.unsafe(
          `INSERT INTO ${datasets} (id,owner,wallet,name,source,license,price,features,count,published)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            id,
            user.id,
            user.address,
            name,
            source,
            license,
            price,
            JSON.stringify(normalized),
            normalized.features.length,
            published,
          ],
        );
        return id;
      });
    },
    async overlay(id, userId = null) {
      const [row] = await sql.unsafe(
        `SELECT d.features FROM ${datasets} d WHERE d.id=$1 AND
        (d.price=0 OR d.owner=$2 OR EXISTS(SELECT 1 FROM ${purchases} p WHERE p.dataset=d.id AND p.owner=$2 AND p.state='settled'))`,
        [id, userId],
      );
      if (row) return JSON.parse(row.features);
      const [listing] = await sql.unsafe(
        `SELECT id FROM ${datasets} WHERE id=$1`,
        [id],
      );
      if (!listing) fail(404, 'Listing not found');
      fail(402, 'Purchase this overlay to open it');
    },
    async receipt(dataset, owner) {
      const [row] = await sql.unsafe(
        `SELECT * FROM ${purchases} WHERE dataset=$1 AND owner=$2`,
        [dataset, owner],
      );
      return row ?? null;
    },
    async claim({ dataset, owner, nonce, network, asset, validBefore }) {
      if (
        !dataset ||
        !owner ||
        !/^0x[0-9a-f]{64}$/i.test(nonce ?? '') ||
        !/^eip155:[1-9]\d*$/.test(network ?? '') ||
        !/^0x[0-9a-f]{40}$/i.test(asset ?? '') ||
        !Number.isSafeInteger(Number(validBefore)) ||
        Number(validBefore) <= 0
      )
        throw new TypeError('Invalid purchase claim');
      const rows = await sql.unsafe(
        `INSERT INTO ${purchases} (dataset,owner,nonce,state,network,asset,valid_before)
        VALUES($1,$2,$3,'pending',$4,$5,$6) ON CONFLICT DO NOTHING RETURNING nonce`,
        [dataset, owner, nonce, network, asset, String(validBefore)],
      );
      return rows.length === 1;
    },
    async releaseExpired({ nonce, validBefore }) {
      // Caller must prove the authorization expired unused on the finalized
      // chain before calling; exact terms prevent deleting a newer claim.
      const rows = await sql.unsafe(
        `DELETE FROM ${purchases} WHERE state='pending' AND nonce=$1 AND valid_before=$2 RETURNING nonce`,
        [nonce, String(validBefore)],
      );
      return rows.length === 1;
    },
    async markSettled({ nonce, transaction }) {
      if (!/^0x[0-9a-f]{64}$/i.test(transaction ?? ''))
        throw new TypeError('Invalid transaction');
      const rows = await sql.unsafe(
        `UPDATE ${purchases} SET state='settled',tx=$1
        WHERE nonce=$2 AND state='pending' RETURNING nonce`,
        [transaction.toLowerCase(), nonce],
      );
      return rows.length === 1;
    },
  };
}
