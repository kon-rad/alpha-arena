import { createHash, randomUUID } from 'node:crypto';

import { keccak_256 } from '@noble/hashes/sha3';

const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const schemas = new WeakSet();
function prepare(db) {
  if (schemas.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS arena_datasets(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, wallet TEXT NOT NULL, name TEXT NOT NULL, source TEXT NOT NULL,
    license TEXT NOT NULL, price INTEGER NOT NULL, features TEXT NOT NULL, count INTEGER NOT NULL, published TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS arena_purchases(
    dataset TEXT NOT NULL, owner TEXT NOT NULL, nonce TEXT UNIQUE NOT NULL, state TEXT NOT NULL,
    tx TEXT UNIQUE, PRIMARY KEY(dataset,owner));`);
  const columns = db.prepare('PRAGMA table_info(arena_purchases)').all();
  for (const key of ['network', 'asset', 'valid_before']) {
    if (!columns.some((column) => column.name === key))
      db.exec('ALTER TABLE arena_purchases ADD COLUMN ' + key + ' TEXT');
  }
  schemas.add(db);
}
async function json(req, max) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || ''))
    fail(415, 'JSON required');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail(413, 'Snapshot too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks));
  } catch {
    fail(400, 'Invalid JSON');
  }
}
function field(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit)
    fail(400, 'Invalid listing field');
  return value.trim();
}
export function normalizeSnapshot(input) {
  const rows = input?.features;
  if (
    input?.type !== 'FeatureCollection' ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 2000
  )
    fail(400, 'Expected 1–2,000 GeoJSON point features');
  return {
    type: 'FeatureCollection',
    features: rows.map((row, index) => {
      const coordinates = row?.geometry?.coordinates;
      if (
        row?.type !== 'Feature' ||
        row.geometry?.type !== 'Point' ||
        !Array.isArray(coordinates) ||
        coordinates.length < 2 ||
        coordinates.length > 3 ||
        !coordinates.every(Number.isFinite) ||
        Math.abs(coordinates[0]) > 180 ||
        Math.abs(coordinates[1]) > 90
      )
        fail(400, 'Invalid point at feature ' + (index + 1));
      const properties = {};
      for (const [key, value] of Object.entries(row.properties || {})) {
        if (
          !/^[\w .-]{1,50}$/.test(key) ||
          ['__proto__', 'prototype', 'constructor'].includes(key)
        )
          continue;
        if (typeof value === 'string')
          properties[key] = value.replace(/[<>]/g, '').slice(0, 300);
        else if (typeof value === 'boolean' || Number.isFinite(value))
          properties[key] = value;
      }
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates },
        properties,
      };
    }),
  };
}
const meta = 'id,wallet,name,source,license,price,count,published';
function config() {
  const url = process.env.ARENA_X402_FACILITATOR,
    asset = process.env.ARENA_X402_ASSET,
    network = process.env.ARENA_X402_NETWORK;
  if (
    !url?.startsWith('https://') ||
    !/^0x[0-9a-f]{40}$/i.test(asset || '') ||
    /^0x0{40}$/i.test(asset) ||
    !/^eip155:[1-9]\d*$/.test(network || '')
  )
    return null;
  return { url: url.replace(/\/$/, ''), asset, network };
}
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64');
const digest = (text) => createHash('sha256').update(text).digest('hex');
async function facilitator(settings, action, payload, requirements) {
  const response = await fetch(settings.url + '/' + action, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.ARENA_X402_FACILITATOR_TOKEN
        ? {
            Authorization: 'Bearer ' + process.env.ARENA_X402_FACILITATOR_TOKEN,
          }
        : {}),
    },
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
    body: JSON.stringify({
      x402Version: 2,
      paymentPayload: payload,
      paymentRequirements: requirements,
    }),
  });
  if (!response.ok) throw Error('Facilitator unavailable');
  return response.json();
}
// Keep the existing SQLite flow until the whole account owner store is moved.
// An explicitly injected repository uses the same payment verification path.
function sqliteDatasets(db) {
  prepare(db);
  return {
    async list() {
      return db
        .prepare(
          `SELECT ${meta}, (SELECT count(*) FROM arena_purchases p WHERE p.dataset=arena_datasets.id AND p.state='settled') AS purchases FROM arena_datasets ORDER BY purchases DESC,published DESC,id LIMIT 200`,
        )
        .all();
    },
    async find(id) {
      return db
        .prepare('SELECT ' + meta + ',owner FROM arena_datasets WHERE id=?')
        .get(id);
    },
    async publish({
      user,
      name,
      source,
      license,
      price,
      snapshot,
      id,
      published,
    }) {
      if (
        db
          .prepare('SELECT count(*) AS n FROM arena_datasets WHERE owner=?')
          .get(user.id).n >= 100
      )
        fail(429, 'Provider listing limit reached');
      db.prepare('INSERT INTO arena_datasets VALUES(?,?,?,?,?,?,?,?,?,?)').run(
        id,
        user.id,
        user.address,
        name,
        source,
        license,
        price,
        JSON.stringify(snapshot),
        snapshot.features.length,
        published,
      );
      return id;
    },
    async overlay(id, userId) {
      const listing = db
        .prepare('SELECT price,owner FROM arena_datasets WHERE id=?')
        .get(id);
      if (!listing) fail(404, 'Listing not found');
      if (
        listing.price &&
        listing.owner !== userId &&
        !db
          .prepare(
            "SELECT 1 FROM arena_purchases WHERE dataset=? AND owner=? AND state='settled'",
          )
          .get(id, userId || '')
      )
        fail(402, 'Purchase this overlay to open it');
      return JSON.parse(
        db.prepare('SELECT features FROM arena_datasets WHERE id=?').get(id)
          .features,
      );
    },
    async receipt(dataset, owner) {
      return db
        .prepare('SELECT * FROM arena_purchases WHERE dataset=? AND owner=?')
        .get(dataset, owner);
    },
    async claim({ dataset, owner, nonce, network, asset, validBefore }) {
      return !!db
        .prepare(
          "INSERT OR IGNORE INTO arena_purchases(dataset,owner,nonce,state,network,asset,valid_before) VALUES(?,?,?,'pending',?,?,?)",
        )
        .run(dataset, owner, nonce, network, asset, String(validBefore))
        .changes;
    },
    async releaseExpired({ nonce, validBefore }) {
      return (
        db
          .prepare(
            "DELETE FROM arena_purchases WHERE state='pending' AND nonce=? AND valid_before=?",
          )
          .run(nonce, String(validBefore)).changes === 1
      );
    },
    async markSettled({ nonce, transaction }) {
      return !!db
        .prepare(
          "UPDATE arena_purchases SET state='settled',tx=? WHERE nonce=? AND state='pending'",
        )
        .run(transaction.toLowerCase(), nonce).changes;
    },
  };
}
async function purchase({ req, res, store, user, listing, send }) {
  if (!user) fail(401, 'Sign in to purchase');
  const receipt = await store.receipt(listing.id, user.id);
  if (receipt?.state === 'settled')
    return send(200, { transaction: receipt.tx });
  if (receipt && !(await releaseExpired(store, receipt, user)))
    fail(
      409,
      'Settlement pending reconciliation. No further payment is required.',
    );
  const settings = config();
  if (!settings)
    fail(
      503,
      'Paid checkout is awaiting a configured facilitator and USD settlement asset',
    );
  const resource = {
    url: new URL(
      '/api/v1/datasets/' + listing.id + '/purchase',
      process.env.ARENA_ORIGIN || req.headers.origin,
    ).href,
    description: listing.name,
    mimeType: 'application/json',
  };
  const requirements = {
    scheme: 'exact',
    network: settings.network,
    amount: String(listing.price),
    asset: settings.asset,
    payTo: listing.wallet,
    maxTimeoutSeconds: 180,
    extra: {
      name: process.env.ARENA_X402_TOKEN_NAME || 'USD Coin',
      version: process.env.ARENA_X402_TOKEN_VERSION || '2',
    },
  };
  const nonce =
    '0x' +
    digest(
      [
        resource.url,
        user.address.toLowerCase(),
        settings.asset.toLowerCase(),
        settings.network,
        listing.price,
      ].join('|'),
    );
  if (!req.headers['payment-signature']) {
    const offer = { x402Version: 2, resource, accepts: [requirements] };
    res.setHeader('PAYMENT-REQUIRED', encode(offer));
    return send(402, { ...offer, nonce, buyer: user.address });
  }
  let proof;
  try {
    proof = JSON.parse(
      Buffer.from(req.headers['payment-signature'], 'base64').toString(),
    );
  } catch {
    fail(400, 'Malformed payment authorization');
  }
  const auth = proof?.payload?.authorization;
  const accepted = proof?.accepted;
  if (
    !accepted ||
    !['scheme', 'network', 'asset', 'amount', 'payTo'].every(
      (k) => accepted[k] === requirements[k],
    )
  )
    fail(400, 'Offer changed');
  if (
    proof?.x402Version !== 2 ||
    proof.resource?.url !== resource.url ||
    auth?.nonce !== nonce ||
    String(auth?.from).toLowerCase() !== user.address.toLowerCase() ||
    String(auth?.to).toLowerCase() !== listing.wallet.toLowerCase() ||
    String(auth.value) !== requirements.amount ||
    Number(auth.validBefore) <= Date.now() / 1000 ||
    !Number.isSafeInteger(Number(auth.validBefore)) ||
    Number(auth.validBefore) > Date.now() / 1000 + 190
  )
    fail(400, 'Authorization does not match this listing');
  const verified = await facilitator(settings, 'verify', proof, requirements);
  if (
    !verified.isValid ||
    verified.payer?.toLowerCase() !== user.address.toLowerCase()
  )
    fail(402, 'Payment authorization declined');
  const claim = await store.claim({
    dataset: listing.id,
    owner: user.id,
    nonce,
    network: settings.network,
    asset: settings.asset,
    validBefore: auth.validBefore,
  });
  if (!claim) fail(409, 'Payment already submitted');
  const settled = await facilitator(settings, 'settle', proof, requirements);
  if (
    !settled.success ||
    !/^0x[0-9a-f]{64}$/i.test(settled.transaction || '') ||
    settled.network !== settings.network ||
    settled.payer?.toLowerCase() !== user.address.toLowerCase()
  )
    fail(409, 'Settlement pending reconciliation');
  if (!(await store.markSettled({ nonce, transaction: settled.transaction }))) {
    const current = await store.receipt(listing.id, user.id);
    if (
      current?.state !== 'settled' ||
      current.tx?.toLowerCase() !== settled.transaction.toLowerCase()
    )
      fail(409, 'Settlement pending reconciliation');
  }
  res.setHeader('PAYMENT-RESPONSE', encode(settled));
  send(200, { transaction: settled.transaction });
}
const topic = (name) =>
  '0x' + Buffer.from(keccak_256(Buffer.from(name))).toString('hex');
const transferTopic = topic('Transfer(address,address,uint256)');
const usedTopic = topic('AuthorizationUsed(address,bytes32)');
const indexedAddress = (address) =>
  '0x' + address.toLowerCase().slice(2).padStart(64, '0');

async function paymentNode(pending) {
  const url = process.env.ARENA_X402_RPC_URL;
  if (!url?.startsWith('https://') || !pending.network || !pending.asset)
    fail(503, 'Receipt verification unavailable');
  async function rpc(method, params) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!r.ok) fail(503, 'Payment node unavailable');
    const result = await r.json();
    if (result.error) fail(503, 'Payment node unavailable');
    return result.result;
  }
  const chain = await rpc('eth_chainId', []);
  if ('eip155:' + BigInt(chain) !== pending.network)
    fail(503, 'Payment network mismatch');
  return rpc;
}
// Before issuing a new signature, prove the old one expired without spending.
async function releaseExpired(store, pending, user) {
  if (
    !pending.valid_before ||
    Date.now() / 1000 <= Number(pending.valid_before)
  )
    return false;
  const rpc = await paymentNode(pending);
  const block = await rpc('eth_getBlockByNumber', ['finalized', false]);
  if (
    !block?.timestamp ||
    BigInt(block.timestamp) <= BigInt(pending.valid_before)
  )
    return false;
  const data =
    topic('authorizationState(address,bytes32)').slice(0, 10) +
    indexedAddress(user.address).slice(2) +
    pending.nonce.slice(2);
  const used = await rpc('eth_call', [
    { to: pending.asset, data },
    block.number,
  ]);
  if (!/^0x0{64}$/.test(used)) return false;
  return store.releaseExpired({
    nonce: pending.nonce,
    validBefore: pending.valid_before,
  });
}

async function reconcile({ store, req, user, listing, send }) {
  if (!user) fail(401, 'Sign in to reconcile');
  const pending = await store.receipt(listing.id, user.id);
  if (!pending) fail(404, 'No purchase for this wallet');
  if (pending.state === 'settled')
    return send(200, { transaction: pending.tx });
  const { transaction } = await json(req, 1024);
  if (!/^0x[0-9a-f]{64}$/i.test(transaction)) fail(400, 'Invalid receipt hash');
  const rpc = await paymentNode(pending);
  const receipt = await rpc('eth_getTransactionReceipt', [transaction]);
  if (
    !receipt ||
    receipt.status !== '0x1' ||
    receipt.transactionHash?.toLowerCase() !== transaction.toLowerCase()
  )
    fail(409, 'Confirmed receipt required');
  const finalized = await rpc('eth_getBlockByNumber', ['finalized', false]);
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  if (
    !finalized ||
    !block ||
    BigInt(finalized.number) < BigInt(receipt.blockNumber) ||
    block.hash !== receipt.blockHash
  )
    fail(409, 'Awaiting finality');
  const logs = receipt.logs.filter(
    (log) =>
      !log.removed &&
      log.address?.toLowerCase() === pending.asset.toLowerCase(),
  );
  const buyer = indexedAddress(user.address),
    seller = indexedAddress(listing.wallet);
  if (
    !logs.some(
      (log) =>
        log.topics[0] === usedTopic &&
        log.topics[1] === buyer &&
        log.topics[2] === pending.nonce,
    ) ||
    !logs.some(
      (log) =>
        log.topics[0] === transferTopic &&
        log.topics[1] === buyer &&
        log.topics[2] === seller &&
        BigInt(log.data) === BigInt(listing.price),
    )
  )
    fail(409, 'Receipt does not match the purchase');
  if (!(await store.markSettled({ nonce: pending.nonce, transaction }))) {
    const current = await store.receipt(listing.id, user.id);
    if (
      current?.state !== 'settled' ||
      current.tx?.toLowerCase() !== transaction.toLowerCase()
    )
      fail(409, 'Settlement pending reconciliation');
  }
  return send(200, { transaction });
}
export async function datasetRoutes(ctx) {
  const { db, req, path, user, send } = ctx;
  if (!/^datasets(?:\/|$)/.test(path)) return false;
  const store = ctx.datasetStore ?? sqliteDatasets(db);
  if (path === 'datasets' && req.method === 'GET') {
    const items = await store.list();
    send(200, { items, paidCheckout: !!config() });
    return true;
  }
  if (path === 'datasets' && req.method === 'POST') {
    if (!user) fail(401, 'Sign in to publish');
    const data = await json(req, 512 * 1024);
    const name = field(data?.name, 80),
      license = field(data.license, 240),
      source = field(data.source, 300);
    let origin;
    try {
      origin = new URL(source);
    } catch {}
    if (origin?.protocol !== 'https:' || origin.username || origin.password)
      fail(400, 'Provide an HTTPS source link');
    const price = data.price;
    if (!Number.isSafeInteger(price) || price < 0 || price > 1000000000)
      fail(400, 'Invalid USD price');
    const snapshot = normalizeSnapshot(data.snapshot),
      id = randomUUID(),
      now = new Date().toISOString();
    await store.publish({
      user,
      name,
      source,
      license,
      price,
      snapshot,
      id,
      published: now,
    });
    send(201, { id });
    return true;
  }
  const match = /^datasets\/([\w-]+)\/(overlay|purchase|reconcile)$/.exec(path);
  if (!match) fail(404, 'Listing not found');
  const listing = await store.find(match[1]);
  if (!listing) fail(404, 'Listing not found');
  if (match[2] === 'overlay' && req.method === 'GET') {
    send(200, await store.overlay(listing.id, user?.id));
    return true;
  }
  if (match[2] === 'reconcile' && req.method === 'POST') {
    await reconcile({ ...ctx, store, listing });
    return true;
  }
  if (match[2] === 'purchase' && req.method === 'POST' && listing.price) {
    await purchase({ ...ctx, store, listing });
    return true;
  }
  fail(405, 'Unsupported operation');
}
