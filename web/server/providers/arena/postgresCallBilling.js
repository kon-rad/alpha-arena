/** PostgreSQL billing persistence. Verify provider responses and payment proof
 * before calling these methods. Every payment claim and its call entitlement is
 * scoped to one call and serialized across application instances. */
export function postgresCallBilling(sql, { schema = 'public' } = {}) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function' || typeof sql.unsafe !== 'function') throw new TypeError('PostgreSQL client required');
  if (typeof schema !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(schema) || schema.startsWith('pg_') || schema === 'information_schema') throw new TypeError('Invalid account schema');
  const payments = `"${schema}".analyst_call_payments`;
  const access = `"${schema}".analyst_call_access`;
  const calls = `"${schema}".analyst_calls`;
  const safe = (value) => {
    if (value == null) return value;
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0) throw Error('Invalid stored billing amount');
    return number;
  };
  const payment = (row) => row && Object.fromEntries(Object.entries(row).map(([key, value]) => [key, ['amount', 'seconds', 'valid_until', 'retry_after', 'created', 'settled'].includes(key) ? safe(value) : value]));
  const lock = (tx, callId) => tx`SELECT pg_advisory_xact_lock(hashtextextended(${callId}, 1907761472))`;
  return {
    async access(callId) {
      const [row] = await sql.unsafe(`SELECT * FROM ${access} WHERE call_id=$1`, [callId]);
      return row && { ...row, paid_until: safe(row.paid_until) };
    },
    async payment(callId, requestId) {
      const [row] = await sql.unsafe(`SELECT * FROM ${payments} WHERE call_id=$1 AND request_id=$2`, [callId, requestId]);
      return payment(row);
    },
    async view(callId) {
      const [row] = await sql.unsafe(`SELECT COALESCE(SUM(amount),0) AS total FROM ${payments} WHERE call_id=$1 AND state='settled'`, [callId]);
      const pending = await sql.unsafe(`SELECT request_id AS "requestId",tx AS "transactionId",seconds,amount AS "amountUsdMicros",network FROM ${payments} WHERE call_id=$1 AND state='pending' ORDER BY created,id`, [callId]);
      return { total: safe(row.total), pending: pending.map((r) => ({ ...r, seconds: safe(r.seconds), amountUsdMicros: safe(r.amountUsdMicros) })) };
    },
    async initialize(callId, mode, network) {
      await sql.unsafe(`INSERT INTO ${access}(call_id,mode,network) VALUES($1,$2,$3) ON CONFLICT(call_id) DO NOTHING`, [callId, mode, network]);
    },
    async offer(row) {
      await sql.unsafe(`INSERT INTO ${payments}(id,call_id,request_id,amount,seconds,network,buyer,resource,requirements,node,state,created) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'offered',$11) ON CONFLICT(call_id,request_id) DO NOTHING`, [row.id,row.callId,row.requestId,row.amount,row.seconds,row.network,row.buyer,row.resource,row.requirements,row.node,row.created]);
      return this.payment(row.callId, row.requestId);
    },
    async expire(id) {
      const rows = await sql.unsafe(`UPDATE ${payments} SET state='expired' WHERE id=$1 AND state='pending' RETURNING id`, [id]);
      return rows.length === 1;
    },
    async lease(id, now) {
      const rows = await sql.unsafe(`UPDATE ${payments} SET retry_after=$1 WHERE id=$2 AND state='pending' AND retry_after<=$3 RETURNING id`, [now + 25000, id, now]);
      return rows.length === 1;
    },
    async pending(callId) {
      const rows = await sql.unsafe(`SELECT 1 FROM ${payments} WHERE call_id=$1 AND state='pending' LIMIT 1`, [callId]);
      return rows.length !== 0;
    },
    async active(callId) {
      const [row] = await sql.unsafe(`SELECT status FROM ${calls} WHERE id=$1`, [callId]);
      return row?.status === 'active';
    },
    async claim({ callId, id, transaction, proofDigest, validUntil, retryAfter }) {
      return sql.begin(async (tx) => {
        await lock(tx, callId);
        // Verify the call again inside the transaction and lock its status so
        // an ending call cannot grant a fresh pending authorization.
        const [call] = await tx.unsafe(`SELECT status FROM ${calls} WHERE id=$1 FOR UPDATE`, [callId]);
        if (call?.status !== 'active') return false;
        const conflict = await tx.unsafe(`SELECT id FROM ${payments} WHERE call_id=$1 AND state='pending' LIMIT 1`, [callId]);
        if (conflict.length) return false;
        try {
          // A uniqueness violation aborts a PostgreSQL transaction; isolate it
          // in a savepoint before translating the collision to a rejected claim.
          return await tx.savepoint(async (sp) => {
            const rows = await sp.unsafe(`UPDATE ${payments} SET state='pending',tx=$1,proof_digest=$2,valid_until=$3,retry_after=$4 WHERE id=$5 AND call_id=$6 AND state='offered' RETURNING id`, [transaction, proofDigest, validUntil, retryAfter, id, callId]);
            return rows.length === 1;
          });
        } catch (error) {
          if (error?.code === '23505') return false;
          throw error;
        }
      });
    },
    async settle({ callId, id, seconds, now }) {
      if (!Number.isSafeInteger(seconds) || seconds <= 0 || !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + seconds * 1000)) throw new TypeError('Invalid payment time');
      return sql.begin(async (tx) => {
        await lock(tx, callId);
        const updated = await tx.unsafe(`UPDATE ${payments} SET state='settled',settled=$1 WHERE id=$2 AND call_id=$3 AND state='pending' RETURNING seconds`, [now,id,callId]);
        if (!updated.length) return false;
        if (safe(updated[0].seconds) !== seconds) throw Error('Payment duration mismatch');
        await tx.unsafe(`SELECT id FROM ${calls} WHERE id=$1 FOR UPDATE`, [callId]);
        await tx.unsafe(`UPDATE ${access} AS a SET paid_until=GREATEST(a.paid_until,$1)+$2 WHERE a.call_id=$3 AND EXISTS(SELECT 1 FROM ${calls} c WHERE c.id=a.call_id AND c.status='active')`, [now,seconds * 1000,callId]);
        return true;
      });
    },
  };
}
