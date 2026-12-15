import { readResponseJsonCapped } from '../common/http.js';
import { baseUsdc, veniceBase, veniceWallet } from './veniceWallet.js';
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
export const providers = {
  openrouter: {
    base: 'https://openrouter.ai/api/v1',
    checkout: 'https://openrouter.ai/settings/credits',
    balance: '/credits',
  },
  morpheus: {
    base: 'https://api.mor.org/api/v1',
    checkout: 'https://app.mor.org',
    balance: '/billing/balance',
  },
  venice: { base: veniceBase },
};
export function micros(value) {
  if (!(
    typeof value === 'number' ||
    (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))
  ))
    return null;
  const usd = Number(value);
  if (!Number.isFinite(usd) || usd < 0) return null;
  const result = usd === 0 ? 0 : Math.max(1, Math.ceil(usd * 1e6 - 1e-8));
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}
export function positiveCap(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= 100000000000 ? n : 0;
}
export function namedProvider(name, env) {
  if (!Object.hasOwn(providers, name)) return null;
  const wallet =
    name === 'venice' && env.ARENA_VENICE_RESERVE_KEY
      ? veniceWallet(env.ARENA_VENICE_RESERVE_KEY)
      : null;
  const key =
    env['ARENA_' + name.toUpperCase() + '_API_KEY'] ||
    (env.ARENA_LLM_PROVIDER === name ? env.ARENA_LLM_API_KEY : null);
  return {
    ...providers[name],
    name,
    wallet,
    headers(url) {
      if (!url.startsWith(providers[name].base + '/'))
        throw Error('Provider origin mismatch.');
      if (
        name === 'openrouter' &&
        url === providers.openrouter.base + '/credits' &&
        env.ARENA_OPENROUTER_MANAGEMENT_KEY
      )
        return {
          Authorization: 'Bearer ' + env.ARENA_OPENROUTER_MANAGEMENT_KEY,
        };
      if (wallet) return { 'SIGN-IN-WITH-X': wallet.siwx(url) };
      if (!key) fail(503, 'Provider credentials are unavailable.');
      return { Authorization: 'Bearer ' + key };
    },
  };
}
const timeout = (signal) =>
  signal
    ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
    : AbortSignal.timeout(15000);
async function requestJson(fetchImpl, url, options) {
  const signal = timeout(options.signal);
  const r = await fetchImpl(url, { ...options, signal, redirect: 'error' });
  if (!r.ok) {
    await r.body?.cancel();
    fail(502, 'Provider account request failed.');
  }
  return readResponseJsonCapped(r, 1024 * 1024, signal);
}
export async function fundingStatus(provider, fetchImpl = fetch, signal) {
  const { base, name, wallet } = provider;
  if (name === 'venice' && !wallet)
    return {
      provider: name,
      method: 'api-key',
      checkout: 'https://venice.ai/settings/api',
    };
  const url =
    base + (wallet ? '/x402/balance/' + wallet.address : provider.balance);
  const d = await requestJson(fetchImpl, url, {
    headers: provider.headers(url),
    signal,
  });
  if (
    name === 'venice' &&
    (d?.success !== true ||
      d?.data?.walletAddress?.toLowerCase() !== wallet.address.toLowerCase())
  )
    fail(502, 'Invalid provider balance.');
  const amount =
    name === 'venice'
      ? d.data.balanceUsd
      : name === 'morpheus'
        ? d.currency === 'USD'
          ? d.total_available
          : null
        : Number.isFinite(d?.data?.total_credits) &&
            Number.isFinite(d?.data?.total_usage)
          ? d.data.total_credits - d.data.total_usage
          : null;
  const balance = micros(amount);
  if (balance === null)
    fail(502, 'Provider did not report a usable credit balance.');
  return {
    provider: name,
    balanceUsdMicros: balance,
    asOf: new Date().toISOString(),
    method: wallet ? 'x402-base-usdc' : 'hosted-checkout',
    checkout: provider.checkout || null,
  };
}

function initialize(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS compute_funding(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,persona TEXT,amount INTEGER NOT NULL,header TEXT NOT NULL,created TEXT NOT NULL,receipt TEXT,tx TEXT UNIQUE);
    CREATE UNIQUE INDEX IF NOT EXISTS compute_funding_open ON compute_funding(wallet) WHERE receipt IS NULL`);
}
/** This path is server/operator-only. Retry an uncertain payment with the identical signed nonce. */
export async function topUpVenice({
  db,
  id,
  env,
  provider,
  fetchImpl = fetch,
  persona = null,
  signal,
  store = null,
}) {
  const wallet = provider.wallet;
  if (
    !wallet ||
    provider.name !== 'venice' ||
    !/^[a-zA-Z0-9-]{16,96}$/.test(id)
  )
    fail(400, 'Venice reserve and a stable request ID are required.');
  if (!store) initialize(db);
  let row = store ? await store.find(id) : db.prepare('SELECT * FROM compute_funding WHERE id=?').get(id);
  if (row && (row.wallet !== wallet.address || row.persona !== persona))
    fail(409, 'Funding intent mismatch.');
  if (row?.receipt) return JSON.parse(row.receipt);
  const url = veniceBase + '/x402/top-up';
  if (!row) {
    const cap = positiveCap(env.ARENA_VENICE_TOPUP_LIMIT_MICROS),
      daily = positiveCap(env.ARENA_VENICE_TOPUP_DAILY_MICROS);
    if (!cap || !daily) fail(503, 'Set explicit reserve top-up limits.');
    const status = await fundingStatus(provider, fetchImpl, signal);
    if (
      status.balanceUsdMicros >=
      Math.max(100000, positiveCap(env.ARENA_VENICE_LOW_BALANCE_MICROS))
    )
      return { state: 'sufficient', balanceUsdMicros: status.balanceUsdMicros };
    const res = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      signal: timeout(signal),
    });
    if (res.status !== 402) {
      await res.body?.cancel();
      fail(502, 'Provider returned no top-up requirements.');
    }
    const details = await readResponseJsonCapped(res, 32768);
    const rail = details?.accepts?.find(
      (r) =>
        r.network === 'eip155:8453' &&
        r.scheme === 'exact' &&
        r.asset?.toLowerCase() === baseUsdc,
    );
    const amount =
      typeof rail?.amount === 'string' ? positiveCap(rail.amount) : 0;
    if (
      details.x402Version !== 2 ||
      !amount ||
      amount > cap ||
      amount < 5000000 ||
      !/^0x[0-9a-f]{40}$/i.test(rail.payTo) ||
      /^0x0{40}$/i.test(rail.payTo)
    )
      fail(402, 'Top-up requirements exceed the configured USDC policy.');
    if (
      env.ARENA_VENICE_RECIPIENT &&
      env.ARENA_VENICE_RECIPIENT.toLowerCase() !== rail.payTo.toLowerCase()
    )
      fail(402, 'Venice payment recipient changed.');
    signal?.throwIfAborted();
    if (store) {
      row = await store.claim({ id, wallet, persona, amount, daily, rail, now: new Date().toISOString() });
    } else {
      db.exec('BEGIN IMMEDIATE');
      try {
        // Another caller may have completed the same discovery concurrently.
        row = db.prepare('SELECT * FROM compute_funding WHERE id=?').get(id);
        if (row && (row.wallet !== wallet.address || row.persona !== persona))
          fail(409, 'Funding intent mismatch.');
        if (!row) {
          const now = new Date().toISOString();
          if (
            db
              .prepare(
                'SELECT 1 FROM compute_funding WHERE wallet=? AND receipt IS NULL',
              )
              .get(wallet.address)
          )
            fail(409, 'Reconcile the pending reserve top-up first.');
          const spent = db
            .prepare(
              'SELECT COALESCE(SUM(amount),0) AS total FROM compute_funding WHERE created>=?',
            )
            .get(now.slice(0, 10)).total;
          if (amount + spent > daily)
            fail(402, 'Reserve funding daily limit reached.');
          if (persona) {
            const earned = db
              .prepare(
                "SELECT COALESCE(SUM(p.share),0) AS total FROM (SELECT SUM(f.amount)/2 AS share FROM analyst_call_payments f JOIN analyst_calls c ON c.id=f.call_id WHERE f.state='settled' AND c.persona=? GROUP BY f.call_id) p",
              )
              .get(persona).total;
            const already = db
              .prepare(
                'SELECT COALESCE(SUM(amount),0) AS total FROM compute_funding WHERE persona=?',
              )
              .get(persona).total;
            const elsewhere = db
              .prepare(
                "SELECT COALESCE(SUM(COALESCE(i.actual,i.authorized)),0) AS total FROM compute_inference i JOIN analyst_calls c ON c.id=i.call_id WHERE c.persona=? AND i.provider<>'venice'",
              )
              .get(persona).total;
            if (amount > earned - already - elsewhere)
              fail(
                402,
                'Confirmed character compute reserve is insufficient for a Venice top-up.',
              );
          }
          const header = wallet.payment(rail);
          db.prepare(
            'INSERT INTO compute_funding(id,wallet,persona,amount,header,created) VALUES(?,?,?,?,?,?)',
          ).run(id, wallet.address, persona, amount, header, now);
          row = db.prepare('SELECT * FROM compute_funding WHERE id=?').get(id);
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  }
  if (row.receipt) return JSON.parse(row.receipt);
  const proof = JSON.parse(Buffer.from(row.header, 'base64'));
  if (Number(proof.payload.authorization.validBefore) * 1000 <= Date.now())
    fail(
      409,
      'This authorization expired. Reconcile its nonce and Venice ledger before funding again.',
    );
  signal?.throwIfAborted();
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'PAYMENT-SIGNATURE': row.header },
    redirect: 'error',
    signal: timeout(signal),
  });
  if (!res.ok) {
    await res.body?.cancel();
    fail(
      503,
      'Funding is unresolved. Retry this funding ID or inspect the provider ledger.',
    );
  }
  const result = await readResponseJsonCapped(res, 65536);
  let receipt;
  try {
    receipt = JSON.parse(
      Buffer.from(res.headers.get('PAYMENT-RESPONSE'), 'base64'),
    );
  } catch {}
  const d = result?.data;
  if (
    !result?.success ||
    d?.walletAddress?.toLowerCase() !== wallet.address.toLowerCase() ||
    micros(d.amountCredited) !== row.amount ||
    typeof d.paymentId !== 'string' ||
    d.paymentId.length > 200 ||
    !d.paymentId ||
    receipt?.success !== true ||
    receipt.network !== 'eip155:8453' ||
    receipt.payer?.toLowerCase() !== wallet.address.toLowerCase() ||
    !/^0x[0-9a-f]{64}$/i.test(receipt.transaction)
  )
    fail(502, 'Venice funding receipt is incomplete. Reconcile this intent.');
  const out = {
    state: 'provider_reported',
    provider: 'venice',
    network: 'eip155:8453',
    amountUsdMicros: row.amount,
    paymentId: d.paymentId,
    transaction: receipt.transaction,
  };
  if (store) await store.finish({ id, receipt: JSON.stringify(out), transaction: receipt.transaction });
  else db.prepare(
    "UPDATE compute_funding SET receipt=?,tx=?,header='' WHERE id=?",
  ).run(JSON.stringify(out), receipt.transaction, id);
  return out;
}
