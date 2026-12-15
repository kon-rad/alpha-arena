/** Transactional Venice reserve top-up ledger; caller verifies all provider data. */
export function postgresVeniceFunding(sql, { schema = 'public' } = {}) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function' || typeof sql.unsafe !== 'function') throw new TypeError('PostgreSQL client required');
  if (typeof schema !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(schema) || schema.startsWith('pg_') || schema === 'information_schema') throw new TypeError('Invalid account schema');
  const funding = `"${schema}".compute_funding`, payments = `"${schema}".analyst_call_payments`, calls = `"${schema}".analyst_calls`, inference = `"${schema}".compute_inference`;
  const fail = (status, message) => { throw Object.assign(Error(message), { status }); };
  const record = (row) => {
    if (!row) return row;
    const amount = Number(row.amount);
    if (!Number.isSafeInteger(amount) || amount < 0) throw Error('Invalid funding amount');
    return { ...row, amount };
  };
  return {
    async find(id) { const [row] = await sql.unsafe(`SELECT * FROM ${funding} WHERE id=$1`, [id]); return record(row); },
    async claim({ id, wallet, persona, amount, daily, rail, now }) {
      return sql.begin(async (tx) => {
        // Share the inference reservation lock so character reserves cannot be
        // spent simultaneously on another provider and a Venice top-up.
        await tx`SELECT pg_advisory_xact_lock(1907761471)`;
        await tx`SELECT pg_advisory_xact_lock(1907761474)`;
        let [row] = await tx.unsafe(`SELECT * FROM ${funding} WHERE id=$1`, [id]);
        if (row && (row.wallet !== wallet.address || row.persona !== persona)) fail(409, 'Funding intent mismatch.');
        if (row) return record(row);
        const [open] = await tx.unsafe(`SELECT 1 FROM ${funding} WHERE wallet=$1 AND receipt IS NULL`, [wallet.address]);
        if (open) fail(409, 'Reconcile the pending reserve top-up first.');
        const [spent] = await tx.unsafe(`SELECT COALESCE(SUM(amount),0)::text AS total FROM ${funding} WHERE created >= $1`, [now.slice(0,10)]);
        if (BigInt(amount) + BigInt(spent.total) > BigInt(daily)) fail(402, 'Reserve funding daily limit reached.');
        if (persona) {
          const [earned] = await tx.unsafe(`SELECT COALESCE(SUM(p.share),0)::text AS total FROM (SELECT FLOOR(SUM(f.amount)/2) AS share FROM ${payments} f JOIN ${calls} c ON c.id=f.call_id WHERE f.state='settled' AND c.persona=$1 GROUP BY f.call_id) p`, [persona]);
          const [already] = await tx.unsafe(`SELECT COALESCE(SUM(amount),0)::text AS total FROM ${funding} WHERE persona=$1`, [persona]);
          const [elsewhere] = await tx.unsafe(`SELECT COALESCE(SUM(COALESCE(i.actual,i.authorized)),0)::text AS total FROM ${inference} i JOIN ${calls} c ON c.id=i.call_id WHERE c.persona=$1 AND i.provider<>'venice'`, [persona]);
          if (BigInt(amount) > BigInt(earned.total) - BigInt(already.total) - BigInt(elsewhere.total)) fail(402, 'Confirmed character compute reserve is insufficient for a Venice top-up.');
        }
        const header = wallet.payment(rail);
        const rows = await tx.unsafe(`INSERT INTO ${funding}(id,wallet,persona,amount,header,created) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [id,wallet.address,persona,amount,header,now]);
        return record(rows[0]);
      });
    },
    async finish({ id, receipt, transaction }) {
      const rows = await sql.unsafe(`UPDATE ${funding} SET receipt=$1,tx=$2,header='' WHERE id=$3 AND receipt IS NULL RETURNING id`, [receipt,transaction,id]);
      if (rows.length) return;
      const [current] = await sql.unsafe(`SELECT receipt,tx FROM ${funding} WHERE id=$1`, [id]);
      if (!current || current.receipt !== receipt || current.tx !== transaction) throw Error('Funding intent changed; reconcile before retrying.');
    },
  };
}
