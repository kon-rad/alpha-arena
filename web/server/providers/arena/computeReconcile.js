import { namedProvider, micros } from './providerFunding.js';
import { readResponseJsonCapped } from '../common/http.js';

/** Reconcile by exact upstream request ID only. Never apportion aggregate balance changes. */
export async function reconcileCompute(
  _db,
  callId,
  env,
  fetchImpl = fetch,
  computeStore = null,
) {
  if (!computeStore) throw Error('PostgreSQL compute store required');
  const rows = await computeStore.receipts(callId);
  for (const row of rows) {
    if (
      !row.providerId ||
      !['usage_pending', 'provider_reported'].includes(row.status)
    )
      continue;
    const p = namedProvider(row.provider, env);
    async function get(path) {
      const url = p.base + path,
        signal = AbortSignal.timeout(10000);
      const res = await fetchImpl(url, {
        headers: p.headers(url),
        redirect: 'error',
        signal,
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw Error('Provider usage reconciliation unavailable.');
      }
      return readResponseJsonCapped(res, 2 * 1024 * 1024, signal);
    }
    let amount = null;
    if (p.name === 'openrouter') {
      const d = (
        await get('/generation?id=' + encodeURIComponent(row.providerId))
      )?.data;
      if (d?.id === row.providerId) amount = micros(d.total_cost);
    } else {
      if (p.name === 'venice' && !p.wallet) continue;
      let entries = [],
        complete = false;
      for (let page = 0; page < 10; page++) {
        const path =
          p.name === 'venice'
            ? '/x402/transactions/' + p.wallet.address + '?'
            : '/billing/usage?from=' +
              encodeURIComponent(
                new Date(Date.parse(row.created) - 60000).toISOString(),
              ) +
              '&';
        const result = await get(path + 'limit=100&offset=' + page * 100);
        if (
          p.name === 'venice' &&
          result?.data?.walletAddress?.toLowerCase() !==
            p.wallet.address.toLowerCase()
        )
          break;
        const items =
          p.name === 'venice' ? result?.data?.transactions : result?.items;
        if (!Array.isArray(items)) break;
        entries.push(
          ...items.filter(
            (item) =>
              (p.name === 'venice' ? item.requestId : item.request_id) ===
              row.providerId,
          ),
        );
        const more =
          p.name === 'venice'
            ? result.data.pagination?.hasMore
            : result.has_more;
        if (more === false) {
          complete = true;
          break;
        }
        if (more !== true) break;
      }
      if (complete && entries.length) {
        if (p.name === 'morpheus' && entries.length === 1)
          amount = micros(entries[0].amount_total);
        if (
          p.name === 'venice' &&
          entries.some((e) => e.type === 'CHARGE') &&
          entries.every(
            (e) =>
              typeof e.amount === 'number' &&
              ((e.type === 'CHARGE' && e.amount <= 0) ||
                (e.type === 'REFUND' && e.amount >= 0)),
          )
        )
          amount = micros(-entries.reduce((sum, e) => sum + e.amount, 0));
      }
    }
    if (amount !== null) {
      await computeStore.updateReceipt({
        callId,
        requestId: row.requestId,
        providerId: row.providerId,
        amount,
      });
    }
  }
  return computeStore.receipts(callId);
}
