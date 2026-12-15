import test from 'node:test';
import assert from 'node:assert/strict';
import { postgresComputeBudget } from './postgresComputeBudget.js';

function fixture({
  day = '0',
  current = '0',
  paid = '0',
  duplicate = null,
} = {}) {
  const events = [];
  const sql = async () => [];
  sql.unsafe = async () => [];
  sql.begin = async (fn) => {
    const tx = async (strings) => {
      events.push(strings.join('?'));
      return [];
    };
    tx.unsafe = async (query) => {
      events.push(query);
      if (query.includes('SELECT status,digest'))
        return duplicate ? [duplicate] : [];
      if (query.includes('created >=')) return [{ value: day }];
      if (query.includes('WHERE call_id=$1') && query.includes('COALESCE'))
        return [{ value: current }];
      if (query.includes('SUM(amount)')) return [{ total: paid }];
      return [];
    };
    return fn(tx);
  };
  return { sql, events };
}
test('compute budgets reject unsafe configuration before touching storage', async () => {
  const { sql, events } = fixture();
  assert.throws(
    () => postgresComputeBudget(sql, { schema: 'bad;drop' }),
    /schema/,
  );
  const budget = postgresComputeBudget(sql).create({
    callId: 'c',
    requestId: 'r',
    digest: 'd',
    paid: false,
  });
  await assert.rejects(
    budget.reserve('p', 'm', -1, 10, 10),
    /Invalid compute budget/,
  );
  assert.equal(events.length, 0);
});
test('reserve locks shared budget and refuses excessive or duplicate work before dispatch', async () => {
  const { sql, events } = fixture({ day: '9' });
  const budget = postgresComputeBudget(sql).create({
    callId: 'c',
    requestId: 'r',
    digest: 'd',
    paid: false,
  });
  await assert.rejects(
    budget.reserve('p', 'm', 2, 10, 100),
    (error) => error.status === 402,
  );
  assert.ok(events[0].includes('pg_advisory_xact_lock'));
  assert.ok(!events.some((query) => query.startsWith('INSERT INTO')));
  const second = fixture({ duplicate: { status: 'dispatched', digest: 'd' } });
  await assert.rejects(
    postgresComputeBudget(second.sql)
      .create({ callId: 'c', requestId: 'r', digest: 'd', paid: false })
      .reserve('p', 'm', 1, 10, 10),
    (error) => error.status === 409,
  );
});
test(
  'PostgreSQL compute caps serialize independent simultaneous calls',
  { skip: !process.env.ARENA_TEST_POSTGRES_URL },
  async () => {
    const { default: postgres } = await import('postgres');
    const { randomBytes } = await import('node:crypto');
    const { migrateAccounts } =
      await import('../../arena/migration/accountMigrations.js');
    const schema = `arena_budget_${randomBytes(8).toString('hex')}`;
    const sql = postgres(process.env.ARENA_TEST_POSTGRES_URL, {
      max: 3,
      onnotice() {},
    });
    let created = false;
    try {
      await sql.unsafe(`CREATE SCHEMA "${schema}"`);
      created = true;
      await migrateAccounts(sql, { schema });
      const store = postgresComputeBudget(sql, { schema });
      const budgets = ['a', 'b'].map((requestId) =>
        store.create({
          callId: 'c',
          requestId,
          digest: requestId,
          paid: false,
        }),
      );
      const results = await Promise.allSettled(
        budgets.map((budget) => budget.reserve('p', 'm', 6, 10, 10)),
      );
      assert.deepEqual(results.map((r) => r.status).sort(), [
        'fulfilled',
        'rejected',
      ]);
      assert.equal((await store.receipts('c')).length, 1);
    } finally {
      if (created) await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await sql.end();
    }
  },
);
