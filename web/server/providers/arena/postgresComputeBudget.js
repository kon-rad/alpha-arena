const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const safeNumber = (value) => {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0)
    throw Error('Invalid stored compute amount');
  return n;
};

/** Async PostgreSQL compute budgets. Payment settlement remains a separate
 * feature; callers must use the same account schema and trusted call identity.
 * Reserve, finish and reconciliation serialize against a global daily cap. */
export function postgresComputeBudget(sql, { schema = 'public', veniceFunding = null } = {}) {
  if (
    typeof sql !== 'function' ||
    typeof sql.begin !== 'function' ||
    typeof sql.unsafe !== 'function'
  )
    throw new TypeError('PostgreSQL client required');
  if (
    typeof schema !== 'string' ||
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw new TypeError('Invalid account schema');
  const inference = `"${schema}".compute_inference`,
    payments = `"${schema}".analyst_call_payments`,
    calls = `"${schema}".analyst_calls`;
  const lock = async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(1907761471)`;
  };
  return {
    async receipts(callId) {
      const rows = await sql.unsafe(
        `SELECT request_id AS "requestId",provider,model,status,authorized AS "authorizedUsdMicros",actual AS "providerUsdMicros",provider_id AS "providerId",input_tokens AS "inputTokens",output_tokens AS "outputTokens",created FROM ${inference} WHERE call_id=$1 ORDER BY _sqlite_rowid`,
        [callId],
      );
      return rows.map((r) => ({
        ...r,
        authorizedUsdMicros: safeNumber(r.authorizedUsdMicros),
        providerUsdMicros: safeNumber(r.providerUsdMicros),
        inputTokens: safeNumber(r.inputTokens),
        outputTokens: safeNumber(r.outputTokens),
      }));
    },
    async updateReceipt({ callId, requestId, providerId, amount }) {
      if (!Number.isSafeInteger(amount) || amount < 0)
        throw new TypeError('Invalid provider amount');
      return sql.begin(async (tx) => {
        await lock(tx);
        const result = await tx.unsafe(
          `UPDATE ${inference} SET actual=$1,status='provider_reported' WHERE call_id=$2 AND request_id=$3 AND provider_id=$4 RETURNING request_id`,
          [amount, callId, requestId, providerId],
        );
        return result.length === 1;
      });
    },
    create({ callId, requestId, digest, paid }) {
      return {
        callId,
        requestId,
        paid,
        supportsVeniceAutoTopUp: Boolean(veniceFunding),
        veniceFundingStore: veniceFunding,
        async reserve(provider, model, amount, dailyCap, sponsoredCap) {
          if (
            ![amount, dailyCap, sponsoredCap].every(
              (x) => Number.isSafeInteger(x) && x >= 0,
            ) ||
            amount === 0
          )
            fail(503, 'Invalid compute budget.');
          if (typeof paid !== 'boolean')
            fail(503, 'Compute entitlement unavailable.');
          const now = new Date().toISOString();
          await sql.begin(async (tx) => {
            await lock(tx);
            const [previous] = await tx.unsafe(
              `SELECT status,digest FROM ${inference} WHERE call_id=$1 AND request_id=$2`,
              [callId, requestId],
            );
            if (
              previous &&
              previous.digest === digest &&
              ['preflight_failed', 'rejected'].includes(previous.status)
            )
              await tx.unsafe(
                `DELETE FROM ${inference} WHERE call_id=$1 AND request_id=$2`,
                [callId, requestId],
              );
            else if (previous)
              fail(
                409,
                'This provider request was already dispatched. Check its receipt before starting another turn.',
              );
            const [day] = await tx.unsafe(
              `SELECT COALESCE(SUM(COALESCE(actual,authorized)),0)::text AS value FROM ${inference} WHERE created >= $1`,
              [now.slice(0, 10)],
            );
            const [current] = await tx.unsafe(
              `SELECT COALESCE(SUM(COALESCE(actual,authorized)),0)::text AS value FROM ${inference} WHERE call_id=$1`,
              [callId],
            );
            let cap = BigInt(sponsoredCap);
            if (paid) {
              const [row] = await tx.unsafe(
                `SELECT COALESCE(SUM(amount),0)::text AS total FROM ${payments} WHERE call_id=$1 AND state='settled'`,
                [callId],
              );
              cap = BigInt(row.total) / 2n;
            }
            if (
              BigInt(current.value) + BigInt(amount) > cap ||
              BigInt(day.value) + BigInt(amount) > BigInt(dailyCap)
            )
              fail(
                402,
                'Compute reserve or daily provider budget is insufficient.',
              );
            await tx.unsafe(
              `INSERT INTO ${inference}(call_id,request_id,digest,provider,model,authorized,created) VALUES($1,$2,$3,$4,$5,$6,$7)`,
              [callId, requestId, digest, provider, model, amount, now],
            );
          });
        },
        async finish({
          id = null,
          actual = null,
          input = null,
          output = null,
          status,
        } = {}) {
          for (const value of [actual, input, output])
            if (value !== null && (!Number.isSafeInteger(value) || value < 0))
              throw new TypeError('Invalid compute usage');
          await sql.begin(async (tx) => {
            await lock(tx);
            await tx.unsafe(
              `UPDATE ${inference} SET status=$1,provider_id=$2,actual=$3,input_tokens=$4,output_tokens=$5 WHERE call_id=$6 AND request_id=$7`,
              [
                status ||
                  (actual === null ? 'usage_pending' : 'provider_reported'),
                id,
                actual,
                input,
                output,
                callId,
                requestId,
              ],
            );
          });
        },
        async settledSalesByNetwork() {
          const rows = await sql.unsafe(
            `SELECT p.network,SUM(p.amount) AS "grossUsdMicros" FROM ${payments} p JOIN ${calls} c ON c.id=p.call_id WHERE p.state='settled' AND c.persona=(SELECT persona FROM ${calls} WHERE id=$1) GROUP BY p.network ORDER BY p.network`,
            [callId],
          );
          return rows.map((row) => ({
            ...row,
            grossUsdMicros: safeNumber(row.grossUsdMicros),
          }));
        },
        async recordOwned(model, usage) {
          const tokens = (value) =>
            Number.isSafeInteger(value) && value >= 0 ? value : null;
          await sql.unsafe(
            `INSERT INTO ${inference}(call_id,request_id,digest,provider,model,authorized,actual,status,input_tokens,output_tokens,created) VALUES($1,$2,$3,'owned',$4,0,0,'operator_owned',$5,$6,$7) ON CONFLICT(call_id,request_id) DO NOTHING`,
            [
              callId,
              requestId,
              digest,
              model,
              tokens(usage?.prompt_tokens),
              tokens(usage?.completion_tokens),
              new Date().toISOString(),
            ],
          );
        },
        async persona() {
          const [row] = await sql.unsafe(
            `SELECT persona FROM ${calls} WHERE id=$1`,
            [callId],
          );
          return row?.persona;
        },
      };
    },
  };
}
