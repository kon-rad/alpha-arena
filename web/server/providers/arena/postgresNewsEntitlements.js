/** PostgreSQL persistence for the testnet news entitlement flow.
 * Payment verification must happen before settlement is invoked. */
export function postgresNewsEntitlements(sql) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function')
    throw new TypeError('PostgreSQL client required');
  const safe = (value) => {
    if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'bigint') throw new TypeError('Invalid timestamp');
    if (typeof value === 'string' && !/^\d+$/.test(value)) throw new TypeError('Invalid timestamp');
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('Invalid timestamp');
    return n;
  };
  return {
    async entitlement(owner, source, now = Date.now()) {
      now = safe(now);
      const [row] = await sql`SELECT expires_at, payment_id FROM news_demo_entitlements WHERE owner=${owner} AND source=${source}`;
      if (!row) return { active: false, expiresAt: null, paymentId: null };
      const expiresAt = safe(row.expires_at);
      return { active: expiresAt > now, expiresAt, paymentId: row.payment_id };
    },
    async settle(paymentId, now, durationMs) {
      now = safe(now);
      durationMs = safe(durationMs);
      if (!durationMs || !Number.isSafeInteger(now + durationMs)) throw new TypeError('Invalid entitlement duration');
      return sql.begin(async (tx) => {
        // Global transaction lock preserves the SQLite writer serialization,
        // including distinct payments racing for an entitlement absent so far.
        await tx`SELECT pg_advisory_xact_lock(1907761454)`;
        const [payment] = await tx`SELECT owner, source, network, state, transaction_id FROM news_demo_payments WHERE id=${paymentId} FOR UPDATE`;
        if (!payment || payment.network !== 'hedera:testnet' || !payment.transaction_id) throw Error('Invalid payment');
        if (payment.state === 'settled') return false;
        if (payment.state !== 'pending') throw Error('Payment is not pending');
        const [existing] = await tx`SELECT expires_at FROM news_demo_entitlements WHERE owner=${payment.owner} AND source=${payment.source} FOR UPDATE`;
        const expires = Math.max(now, existing ? safe(existing.expires_at) : 0) + durationMs;
        if (!Number.isSafeInteger(expires)) throw Error('Invalid entitlement expiry');
        await tx`UPDATE news_demo_payments SET state='settled', settled_at=${now} WHERE id=${paymentId} AND state='pending'`;
        await tx`INSERT INTO news_demo_entitlements(owner,source,expires_at,payment_id,updated_at)
          VALUES(${payment.owner},${payment.source},${expires},${paymentId},${now})
          ON CONFLICT(owner,source) DO UPDATE SET expires_at=excluded.expires_at,payment_id=excluded.payment_id,updated_at=excluded.updated_at`;
        return true;
      });
    },
  };
}
