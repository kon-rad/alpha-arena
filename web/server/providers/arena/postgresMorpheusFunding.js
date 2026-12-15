/** Transactional Morpheus funding intents; provider verification is external. */
export function postgresMorpheusFunding(sql, { schema = 'public' } = {}) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function' || typeof sql.unsafe !== 'function') throw new TypeError('PostgreSQL client required');
  if (typeof schema !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(schema) || schema.startsWith('pg_') || schema === 'information_schema') throw new TypeError('Invalid account schema');
  const table = `"${schema}".morpheus_funding`;
  const safe = (value) => { const n = Number(value); if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid funding amount'); return n; };
  return {
    async begin({ id, amount, cap, dailyCap, recoverId, now }) {
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(1907761473)`;
        const [row] = await tx.unsafe(`SELECT * FROM ${table} WHERE id=$1`, [id]);
        if (row) {
          if (safe(row.amount) !== amount) throw Object.assign(Error('Funding amount changed.'), { status: 409 });
          return { ...row, amount: safe(row.amount) };
        }
        const [spent] = await tx.unsafe(`SELECT COALESCE(SUM(amount),0)::text AS spent FROM ${table} WHERE created >= $1 AND status NOT IN ('EXPIRED','DEACTIVATED')`, [now.slice(0,10)]);
        if (BigInt(amount) > BigInt(cap) || BigInt(spent.spent) + BigInt(amount) > BigInt(dailyCap)) throw Object.assign(Error('Morpheus checkout budget exceeded.'), { status: 402 });
        if (recoverId) throw Object.assign(Error('First create a funding intent.'), { status: 400 });
        await tx.unsafe(`INSERT INTO ${table}(id,amount,status,created) VALUES($1,$2,'dispatched',$3)`, [id,amount,now]);
        return null;
      });
    },
    async finish({ id, linkId, status, checkout }) {
      const rows = await sql.unsafe(`UPDATE ${table} SET link_id=$1,status=$2,checkout=$3 WHERE id=$4 RETURNING id`, [linkId,status,checkout,id]);
      if (rows.length !== 1) throw Error('Funding intent unavailable');
    },
  };
}
