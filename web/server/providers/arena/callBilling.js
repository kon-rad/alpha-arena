import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readResponseJsonCapped } from '../common/http.js';

export const networks = {
  'hedera:testnet': {
    chainId: 296,
    asset: '0.0.429274',
    mirror: 'https://testnet.mirrornode.hedera.com',
  },
  'hedera:mainnet': {
    chainId: 295,
    asset: '0.0.456858',
    mirror: 'https://mainnet-public.mirrornode.hedera.com',
  },
};
const accountId = /^0\.0\.[1-9][0-9]{0,17}$/;
const evm = /^0x[0-9a-f]{40}$/i;
const txPattern = /^(0\.0\.[1-9][0-9]{0,17})@(\d{9,11})\.(\d{9})$/;
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64');
export function splitSettings(env) {
  const network = env.ARENA_CALL_NETWORK;
  const net = networks[network];
  if (!net) return null;
  try {
    const records = JSON.parse(env.ARENA_CALL_SPLITS_JSON);
    if (!Array.isArray(records)) return null;
    const splits = new Map();
    for (const record of records) {
      if (
        !record ||
        !/^[\w-]{1,80}$/.test(record.personaId) ||
        splits.has(record.personaId) ||
        Number(record.chainId) !== net.chainId ||
        record.tokenId !== net.asset ||
        !accountId.test(record.payTo) ||
        !/^0x[0-9a-f]{64}$/i.test(record.codeHash) ||
        !['evmAddress', 'reserve', 'owner', 'treasury'].every(
          (k) => evm.test(record[k]) && !/^0x0{40}$/i.test(record[k]),
        )
      )
        throw Error();
      splits.set(record.personaId, record);
    }
    if (!splits.size) throw Error();
    return { ...net, network, splits };
  } catch {
    return null;
  }
}
function settings(env) {
  const mode = env.ARENA_CALL_BILLING || 'disabled';
  if (mode === 'free') return { mode };
  const net = networks[env.ARENA_CALL_NETWORK];
  if (mode !== 'x402' || !net) return { mode: 'disabled' };
  try {
    const url = new URL(
      env.ARENA_CALL_FACILITATOR ||
        (net.chainId === 296 ? 'https://www.x402.org/facilitator' : ''),
    );
    const seconds = Number(env.ARENA_CALL_SECONDS || 30);
    const node = env.ARENA_CALL_NODE_ID || '0.0.3';
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !accountId.test(node) ||
      !Number.isInteger(seconds) ||
      seconds < 5 ||
      seconds > 120
    )
      throw Error();
    const { splits } = splitSettings(env);
    return {
      ...net,
      mode,
      node,
      seconds,
      splits,
      network: env.ARENA_CALL_NETWORK,
      facilitator: url.href.replace(/\/$/, ''),
      token: env.ARENA_CALL_FACILITATOR_TOKEN,
      walletConnectProjectId: env.ARENA_CALL_WALLETCONNECT_PROJECT_ID || null,
    };
  } catch {
    return { mode: 'disabled' };
  }
}
export function initializeBilling(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS analyst_call_access(call_id TEXT PRIMARY KEY, mode TEXT NOT NULL, network TEXT, paid_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS analyst_call_payments(id TEXT PRIMARY KEY,call_id TEXT NOT NULL,request_id TEXT NOT NULL,amount INTEGER NOT NULL,seconds INTEGER NOT NULL,network TEXT NOT NULL,buyer TEXT NOT NULL,
    resource TEXT NOT NULL,requirements TEXT NOT NULL,node TEXT NOT NULL,state TEXT NOT NULL,tx TEXT,proof_digest TEXT,valid_until INTEGER,retry_after INTEGER,created INTEGER NOT NULL,settled INTEGER,
    UNIQUE(call_id,request_id),UNIQUE(network,tx)); CREATE INDEX IF NOT EXISTS call_payments_state ON analyst_call_payments(call_id,state);`);
}
export function createCallBilling({
  env = process.env,
  fetchImpl = (...args) => fetch(...args),
  clock = Date.now,
  decodeTransfer,
  store = null,
} = {}) {
  const cfg = settings(env);
  const matchesMode = (access) =>
    access?.mode === cfg.mode &&
    (access.mode === 'free' ||
      (access.mode === 'x402' && access.network === cfg.network));
  const storage = () => {
    if (!store) throw new Error('PostgreSQL call billing store required');
    return store;
  };
  const memo = (p) => 'AA-call:' + p.id;
  async function view(db, id) {
    const backend = storage(db);
    const [access, totals] = await Promise.all([backend.access(id), backend.view(id)]);
    return {
      mode: access?.mode || 'unavailable',
      paidUntil: access?.paid_until ? new Date(access.paid_until).toISOString() : null,
      seconds: cfg.seconds || 0,
      totalUsdMicros: totals.total,
      pendingPayments: totals.pending,
      network: access?.network || null,
    };
  }
  async function allowed(db, id) {
    const access = await storage(db).access(id);
    return matchesMode(access) && (cfg.mode === 'free' || (cfg.mode === 'x402' && access.paid_until > clock()));
  }
  async function read(url, options = {}, allowMissing = false) {
    const signal = AbortSignal.timeout(16000);
    let r;
    try {
      r = await fetchImpl(url, { ...options, signal, redirect: 'error' });
    } catch {
      fail(503, 'Payment service unavailable');
    }
    if (allowMissing && r.status === 404) return null;
    if (!r.ok) fail(503, 'Payment service unavailable');
    try {
      return await readResponseJsonCapped(r, 384 * 1024, signal);
    } catch {
      fail(502, 'Invalid payment service response');
    }
  }
  const relayHeaders = () => ({
    'Content-Type': 'application/json',
    ...(cfg.token ? { Authorization: 'Bearer ' + cfg.token } : {}),
  });
  async function receiver(persona) {
    const split = cfg.splits.get(persona.id);
    if (!split) fail(503, 'No verified split receiver for this character');
    if (persona.owner?.kind === 'creator') {
      const { assertCurrentSplitOwner } = await import('./registry.js');
      await assertCurrentSplitOwner(persona, split.owner);
    }
    return split;
  }
  async function build(db, row, user, persona, requestId, url) {
    const split = await receiver(persona);
    const rate = persona.rateUsdMicrosPerSecond ?? split.rateUsdMicrosPerSecond;
    if (!Number.isSafeInteger(rate) || rate <= 0 || rate > 1_000_000)
      fail(503, 'No verified rate for this character');
    const [supported, account] = await Promise.all([
      read(cfg.facilitator + '/supported', { headers: relayHeaders() }),
      read(cfg.mirror + '/api/v1/accounts/' + user.address),
    ]);
    const kind = supported.kinds?.find(
      (k) =>
        k.x402Version === 2 &&
        k.scheme === 'exact' &&
        k.network === cfg.network &&
        accountId.test(k.extra?.feePayer) &&
        (!k.extra.assetTransferMethods ||
          k.extra.assetTransferMethods.includes('cryptoTransfer')),
    );
    if (!kind)
      fail(
        503,
        'Facilitator does not support native Hedera transfers on this network',
      );
    if (
      account.deleted ||
      !accountId.test(account.account) ||
      account.evm_address?.toLowerCase() !== user.address.toLowerCase()
    )
      fail(403, 'Sign in using the Hedera payer’s EVM address');
    if (
      account.account === kind.extra.feePayer ||
      account.account === split.payTo
    )
      fail(400, 'Invalid payer');
    const amount = cfg.seconds * rate;
    const requirements = {
      scheme: 'exact',
      network: cfg.network,
      asset: cfg.asset,
      amount: String(amount),
      payTo: split.payTo,
      maxTimeoutSeconds: 180,
      extra: { feePayer: kind.extra.feePayer },
    };
    const resource = {
      url,
      description: persona.name,
      mimeType: 'application/json',
    };
    return storage(db).offer({ id: randomUUID(), callId: row.id, requestId, amount,
      seconds: cfg.seconds, network: cfg.network, buyer: account.account,
      resource: JSON.stringify(resource), requirements: JSON.stringify(requirements),
      node: cfg.node, created: clock() });
  }
  async function reconcile(db, p) {
    const requirements = JSON.parse(p.requirements);
    const match = txPattern.exec(p.tx);
    const mirrorId = match[1] + '-' + match[2] + '-' + match[3];
    const data = await read(
      networks[p.network].mirror + '/api/v1/transactions/' + mirrorId,
      {},
      true,
    );
    const found = data?.transactions?.find(
      (r) =>
        r.transaction_id === mirrorId &&
        !r.scheduled &&
        !r.nonce &&
        r.result === 'SUCCESS' &&
        r.name === 'CRYPTOTRANSFER',
    );
    if (!found) {
      // A mirror may lag consensus. Only retire an ambiguous charge after valid expiry
      // and the mirror's latest complete block has indexed past that deadline.
      if (clock() > p.valid_until + 60000) {
        const blocks = await read(
          networks[p.network].mirror + '/api/v1/blocks?order=desc&limit=1',
        );
        if (
          Number(blocks?.blocks?.[0]?.timestamp?.to) * 1000 >
          p.valid_until + 60000
        ) {
          await storage(db).expire(p.id);
          fail(
            410,
            'Payment expired without confirmation. Start a new payment.',
          );
        }
      }
      return false;
    }
    const transfers = found.token_transfers;
    if (
      Buffer.from(found.memo_base64 || '', 'base64').toString() !== memo(p) ||
      !Array.isArray(transfers) ||
      transfers.length !== 2 ||
      !transfers.every(
        (t) => t.token_id === requirements.asset && t.is_approval !== true,
      ) ||
      !transfers.some((t) => t.account === p.buyer && t.amount === -p.amount) ||
      !transfers.some(
        (t) => t.account === requirements.payTo && t.amount === p.amount,
      )
    )
      fail(409, 'Ledger transfer does not match this call payment');
    await storage(db).settle({ callId: p.call_id, id: p.id, seconds: p.seconds, now: clock() });
    return true;
  }
  async function pay({
    db,
    row,
    user,
    persona,
    requestId,
    req,
    res,
    send,
    body,
    url,
    stillSignedIn,
    providerReady,
  }) {
    if (cfg.mode === 'disabled') fail(503, 'Call billing is not configured');
    const access = await storage(db).access(row.id);
    if (!matchesMode(access))
      fail(409, 'Start a new call for the current billing mode');
    if (cfg.mode === 'free') return true;
    const requireProvider = () => {
      if (!providerReady())
        fail(503, 'The call language model is unavailable.');
    };
    let p = await storage(db).payment(row.id, requestId);
    if (!p) {
      requireProvider();
      p = await build(db, row, user, persona, requestId, url);
    }
    const requirements = JSON.parse(p.requirements),
      resource = JSON.parse(p.resource);
    if (requirements.network !== cfg.network)
      fail(409, 'Payment network changed');
    if (p.state === 'settled') {
      res.setHeader(
        'PAYMENT-RESPONSE',
        encode({
          success: true,
          network: p.network,
          transaction: p.tx,
          payer: p.buyer,
        }),
      );
      return true;
    }
    if (p.state === 'expired')
      fail(410, 'Payment expired without confirmation. Start a new payment.');
    if (p.state === 'pending') {
      if (body.transactionId && body.transactionId !== p.tx)
        fail(409, 'This payment already has a transaction');
      let found = await reconcile(db, p);
      const header = req.headers['payment-signature'];
      if (
        !found &&
        providerReady() &&
        header &&
        p.valid_until > clock() &&
        p.retry_after <= clock() &&
        typeof header === 'string' &&
        header.length <= 21000 &&
        createHash('sha256').update(header).digest('hex') === p.proof_digest &&
        (await stillSignedIn())
      ) {
        const lease = await storage(db).lease(p.id, clock());
        if (lease) {
          const msg = {
            method: 'POST',
            headers: relayHeaders(),
            body: JSON.stringify({
              x402Version: 2,
              paymentPayload: JSON.parse(
                Buffer.from(header, 'base64').toString(),
              ),
              paymentRequirements: requirements,
            }),
          };
          try {
            await read(cfg.facilitator + '/settle', msg);
          } catch {}
          found = await reconcile(db, p);
        }
      }
      if (!found)
        fail(
          409,
          'Settlement pending. Retry this same request to check its receipt.',
        );
    } else {
      // One outstanding authorization per call prevents concurrent renewals and lost confirmations.
      const pending = await storage(db).pending(row.id);
      if (pending) fail(409, 'A previous payment is awaiting its receipt');
      const currentSplit = await receiver(persona);
      if (
        currentSplit.payTo !== requirements.payTo ||
        p.amount !==
          p.seconds *
            (persona.rateUsdMicrosPerSecond ??
              currentSplit.rateUsdMicrosPerSecond)
      )
        fail(
          409,
          'Character price or payout destination changed. Start a new payment.',
        );
      requireProvider();
      const header = req.headers['payment-signature'];
      if (!header) {
        const offer = { x402Version: 2, resource, accepts: [requirements] };
        res.setHeader('PAYMENT-REQUIRED', encode(offer));
        send(402, {
          ...offer,
          callId: row.id,
          seconds: p.seconds,
          memo: memo(p),
          buyer: p.buyer,
          nodeAccountId: p.node,
        });
        return false;
      }
      let proof, tx;
      try {
        if (typeof header !== 'string' || header.length > 21000) throw Error();
        proof = JSON.parse(Buffer.from(header, 'base64').toString());
        if (
          !isDeepStrictEqual(proof.accepted, requirements) ||
          proof.x402Version !== 2 ||
          proof.resource?.url !== resource.url
        )
          throw Error();
        const decode =
          decodeTransfer ||
          (await import('../../../src/arena/hederaTransfer.js'))
            .decodeCallTransfer;
        tx = decode(proof.payload.transaction);
      } catch {
        fail(400, 'Invalid native x402 authorization');
      }
      const match = txPattern.exec(tx.transactionId);
      const start = match
        ? Number(match[2]) * 1000 + Math.floor(Number(match[3]) / 1e6)
        : 0;
      if (
        !match ||
        tx.transactionId !== body.transactionId ||
        tx.feePayer !== requirements.extra.feePayer ||
        match[1] !== tx.feePayer ||
        tx.memo !== memo(p) ||
        tx.buyer !== p.buyer ||
        tx.node !== p.node ||
        tx.payTo !== requirements.payTo ||
        tx.asset !== requirements.asset ||
        tx.amount !== requirements.amount ||
        !Number.isInteger(tx.validSeconds) ||
        tx.validSeconds < 5 ||
        tx.validSeconds > 180 ||
        start > clock() + 1000 ||
        start + tx.validSeconds * 1000 <= clock() ||
        !/^\d{1,12}$/.test(tx.fee) ||
        BigInt(tx.fee) > 200000000n
      )
        fail(400, 'Authorization does not match this call');
      const msg = {
        method: 'POST',
        headers: relayHeaders(),
        body: JSON.stringify({
          x402Version: 2,
          paymentPayload: proof,
          paymentRequirements: requirements,
        }),
      };
      const verified = await read(cfg.facilitator + '/verify', msg);
      if (verified.isValid !== true)
        fail(400, 'Facilitator rejected the signed payment');
      await receiver(persona);
      requireProvider();
      if (
        !(await stillSignedIn()) ||
        !(await storage(db).active(row.id))
      )
        fail(409, 'Session ended');
      // Durable claim before settlement. An ambiguous response is reconciled from the mirror,
      // never settled again with a fresh transaction.
      const claimed = await storage(db).claim({
        transaction: tx.transactionId,
        proofDigest: createHash('sha256').update(header).digest('hex'),
        validUntil: start + tx.validSeconds * 1000,
        retryAfter: clock() + 25000,
        id: p.id,
        callId: row.id,
      });
      if (!claimed)
        fail(409, 'Another payment is in progress; retry the same request');
      p = await storage(db).payment(row.id, requestId);
      try {
        await read(cfg.facilitator + '/settle', msg);
      } catch {
        /* A timeout may occur after consensus. */
      }
      if (!(await reconcile(db, p)))
        fail(
          409,
          'Settlement pending. Retry this same request to check its receipt.',
        );
    }
    res.setHeader(
      'PAYMENT-RESPONSE',
      encode({
        success: true,
        network: p.network,
        transaction: p.tx,
        payer: p.buyer,
      }),
    );
    return true;
  }
  return {
    mode: cfg.mode,
    async supportsCharacter(persona) {
      if (cfg.mode !== 'x402' || !cfg.splits.has(persona.id)) return false;
      const split = await receiver(persona);
      const rate =
        persona.rateUsdMicrosPerSecond ?? split.rateUsdMicrosPerSecond;
      return Number.isSafeInteger(rate) && rate > 0 && rate <= 1_000_000;
    },
    capabilities: () => ({
      mode: cfg.mode,
      seconds: cfg.seconds || 0,
      network: cfg.network || null,
      walletConnectProjectId: cfg.walletConnectProjectId || null,
    }),
    view,
    allowed,
    pay,
    async recover(db, id, requestId) {
      const p = await storage(db).payment(id, requestId);
      if (!p || p.state === 'offered')
        fail(404, 'No submitted payment with that request ID');
      if (p.state === 'expired')
        fail(410, 'Payment expired without confirmation.');
      if (p.state === 'pending' && !(await reconcile(db, p)))
        fail(
          409,
          'Settlement pending. Retry this same request to check its receipt.',
        );
    },
    async initialize(db, id) {
      if (cfg.mode === 'disabled') fail(503, 'Call billing is not configured');
      await storage(db).initialize(id, cfg.mode, cfg.network || null);
    },
    async expires(db, id) {
      const a = await storage(db).access(id);
      return a?.mode === 'x402' ? a.paid_until : undefined;
    },
  };
}
