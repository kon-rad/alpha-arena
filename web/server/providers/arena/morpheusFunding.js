import { readResponseJsonCapped } from '../common/http.js';
import { positiveCap, micros } from './providerFunding.js';
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
export async function morpheusCheckout({
  db,
  id,
  amount,
  provider,
  env,
  recoverId,
  fetchImpl = fetch,
  store = null,
}) {
  amount = positiveCap(amount);
  if (
    provider?.name !== 'morpheus' ||
    !amount ||
    !/^[a-zA-Z0-9-]{16,96}$/.test(id)
  )
    fail(400, 'Invalid Morpheus funding amount or intent.');
  let row;
  if (store) {
    row = await store.begin({ id, amount,
      cap: positiveCap(env.ARENA_MORPHEUS_TOPUP_LIMIT_MICROS),
      dailyCap: positiveCap(env.ARENA_MORPHEUS_TOPUP_DAILY_MICROS),
      recoverId, now: new Date().toISOString() });
  } else {
    db.exec(
      `CREATE TABLE IF NOT EXISTS morpheus_funding(id TEXT PRIMARY KEY,amount INTEGER NOT NULL,link_id TEXT UNIQUE,status TEXT NOT NULL,checkout TEXT,created TEXT NOT NULL)`,
    );
    db.exec('BEGIN IMMEDIATE');
      try {
      row = db.prepare('SELECT * FROM morpheus_funding WHERE id=?').get(id);
      if (row && row.amount !== amount) fail(409, 'Funding amount changed.');
      if (!row) {
        const now = new Date().toISOString();
        const daily = db
          .prepare(
            "SELECT COALESCE(SUM(amount),0) AS spent FROM morpheus_funding WHERE created>=? AND status NOT IN ('EXPIRED','DEACTIVATED')",
          )
          .get(now.slice(0, 10)).spent;
        if (
          amount > positiveCap(env.ARENA_MORPHEUS_TOPUP_LIMIT_MICROS) ||
          daily + amount > positiveCap(env.ARENA_MORPHEUS_TOPUP_DAILY_MICROS)
        )
          fail(402, 'Morpheus checkout budget exceeded.');
        if (recoverId) fail(400, 'First create a funding intent.');
        db.prepare(
          "INSERT INTO morpheus_funding(id,amount,status,created) VALUES(?,?,'dispatched',?)",
        ).run(id, amount, now);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  const checkoutId = row?.link_id || recoverId;
  if (row && !checkoutId)
    fail(
      409,
      'Find the original checkout ID in Morpheus Billing and supply it when recovering this intent.',
    );
  if (checkoutId && !/^[a-f\d]{24}$/i.test(checkoutId))
    fail(400, 'Invalid checkout ID.');
  const url =
    provider.base +
    '/billing/coinbase/payment-links' +
    (checkoutId ? '/' + checkoutId : '');
  const signal = AbortSignal.timeout(15000);
  const res = await fetchImpl(url, {
    method: checkoutId ? 'GET' : 'POST',
    headers: { ...provider.headers(url), 'Content-Type': 'application/json' },
    redirect: 'error',
    signal,
    body: checkoutId
      ? undefined
      : JSON.stringify({
          currency: 'USDC',
          amount: (amount / 1e6).toFixed(6),
          metadata: { arenaIntent: id },
        }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    fail(502, 'Morpheus checkout lookup is unresolved.');
  }
  const response = await readResponseJsonCapped(res, 32768, signal);
  const { id: linkId, status, currency } = response;
  if (
    !/^[a-f\d]{24}$/i.test(linkId) ||
    (checkoutId && checkoutId !== linkId) ||
    currency !== 'USDC' ||
    micros(response.amount) !== amount ||
    !['ACTIVE', 'COMPLETED', 'EXPIRED', 'DEACTIVATED'].includes(status) ||
    (recoverId && response.metadata?.arenaIntent !== id)
  )
    fail(502, 'Morpheus checkout evidence did not match this intent.');
  let checkout = null;
  if (status === 'ACTIVE') {
    const target = new URL(response.url);
    if (
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      !(
        target.hostname === 'coinbase.com' ||
        target.hostname.endsWith('.coinbase.com')
      )
    )
      fail(502, 'Invalid Coinbase checkout URL.');
    checkout = target.href;
  }
  if (store) await store.finish({ id, linkId, status, checkout });
  else db.prepare(
    'UPDATE morpheus_funding SET link_id=?,status=?,checkout=? WHERE id=?',
  ).run(linkId, status, checkout, id);
  return {
    provider: 'morpheus',
    state: status,
    linkId,
    amountUsdMicros: amount,
    checkout,
  };
}
