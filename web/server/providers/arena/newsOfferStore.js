/** Persistence for news price offers. Payment verification and entitlement
 * settlement remain with their existing handlers. */
export function sqliteNewsOffers(db) {
  return {
    async pending(owner, source) {
      return Boolean(db.prepare("SELECT 1 FROM news_demo_payments WHERE owner=? AND source=? AND state='pending'").get(owner, source));
    },
    async find(owner, source, requestId) {
      return db.prepare('SELECT * FROM news_demo_payments WHERE owner=? AND source=? AND request_id=?').get(owner, source, requestId) ?? null;
    },
    async create(row) {
      db.prepare(`INSERT INTO news_demo_payments(id,owner,source,request_id,network,payer,recipient,asset,amount,resource,requirements,state,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'offered',?) ON CONFLICT(owner,source,request_id) DO NOTHING`).run(row.id,row.owner,row.source,row.requestId,row.network,row.payer,row.recipient,row.asset,row.amount,row.resource,row.requirements,row.createdAt);
      return this.find(row.owner, row.source, row.requestId);
    },
  };
}

export function postgresNewsOffers(sql) {
  if (typeof sql !== 'function') throw new TypeError('PostgreSQL client required');
  return {
    async pending(owner, source) {
      const rows = await sql`SELECT 1 FROM news_demo_payments WHERE owner=${owner} AND source=${source} AND state='pending'`;
      return rows.length > 0;
    },
    async find(owner, source, requestId) {
      const [row] = await sql`SELECT * FROM news_demo_payments WHERE owner=${owner} AND source=${source} AND request_id=${requestId}`;
      return row ?? null;
    },
    async create(row) {
      await sql`INSERT INTO news_demo_payments(id,owner,source,request_id,network,payer,recipient,asset,amount,resource,requirements,state,created_at)
        VALUES(${row.id},${row.owner},${row.source},${row.requestId},${row.network},${row.payer},${row.recipient},${row.asset},${row.amount},${row.resource},${row.requirements},'offered',${row.createdAt})
        ON CONFLICT(owner,source,request_id) DO NOTHING`;
      return this.find(row.owner, row.source, row.requestId);
    },
  };
}
