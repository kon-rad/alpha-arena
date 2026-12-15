import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import postgres from 'postgres';
import {
  provisionNominatimPostgres,
  createNominatimPostgresState,
} from './nominatimPostgresState.js';

const url = process.env.ARENA_TEST_POSTGRES_URL;
const stateModuleUrl = new URL('./nominatimPostgresState.js', import.meta.url).href;

function runWorker(env) {
  const script = `
    import postgres from 'postgres';
    import { createNominatimPostgresState } from ${JSON.stringify(stateModuleUrl)};
    const sql = postgres(process.env.DATABASE_URL, { max: 3, connect_timeout: 5, onnotice() {} });
    const store = createNominatimPostgresState({ sql, namespace: process.env.NS, lockWaitMs: 4000 });
    const starts = [];
    let capped = 0;
    const day = '2026-12-08';
    const minSpacingMs = 1100;
    const dailyCap = Number(process.env.CAP);
    const attempts = Number(process.env.ATTEMPTS);
    for (let i = 0; i < attempts; i++) {
      while (true) {
        const res = await store.dispatch(day, { clock: Date.now, dailyCap, minSpacingMs }, () => {
          starts.push(Date.now());
          return 'ok';
        });
        if (res.status === 'started') break;
        if (res.status === 'cap') { capped++; break; }
        if (res.status === 'wait') {
          await new Promise((r) => setTimeout(r, Math.max(20, res.waitMs)));
          continue;
        }
        throw new Error('Unexpected status: ' + res.status + ' ' + (res.error?.message || ''));
      }
    }
    await sql.end();
    process.stdout.write(JSON.stringify({ starts, capped }));
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.dirname(fileURLToPath(import.meta.url)),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('exit', (code) => {
      if (code !== 0) reject(new Error(`Worker exited ${code}: ${err}`));
      else resolve(JSON.parse(out));
    });
  });
}

test(
  'Nominatim PostgreSQL coordinator enforces multi-process spacing, shared cap, monotonic pauses and crash reclaim',
  { skip: !url && 'set ARENA_TEST_POSTGRES_URL to an isolated test database' },
  async () => {
    const namespace = 'arena-nominatim-test-' + randomUUID();
    const sql = postgres(url, { max: 4, connect_timeout: 5, onnotice() {} });
    try {
      await provisionNominatimPostgres(sql, namespace, {
        day: '2026-12-08',
        count: 0,
        pausedUntil: 0,
        nextStartAt: 0,
      });

      // Second provision attempt must fail without resetting state
      await assert.rejects(
        provisionNominatimPostgres(sql, namespace, {
          day: '2026-12-08',
          count: 0,
          pausedUntil: 0,
          nextStartAt: 0,
        }),
        /already exists/,
      );

      // 1. Two independent Node processes sharing one namespace:
      //    total attempts = 4 (2 each), shared daily cap = 3 -> exactly 3 starts, 1 cap, >= 1050ms apart
      const [w1, w2] = await Promise.all([
        runWorker({ DATABASE_URL: url, NS: namespace, CAP: '3', ATTEMPTS: '2' }),
        runWorker({ DATABASE_URL: url, NS: namespace, CAP: '3', ATTEMPTS: '2' }),
      ]);
      const allStarts = [...w1.starts, ...w2.starts].sort((a, b) => a - b);
      assert.equal(allStarts.length, 3, 'shared daily cap must allow exactly 3 requests');
      assert.equal(w1.capped + w2.capped, 1, 'remaining request must hit shared cap');
      for (let i = 1; i < allStarts.length; i++) {
        assert.ok(
          allStarts[i] - allStarts[i - 1] >= 1050,
          `spacing between starts must be >= 1.1s (got ${allStarts[i] - allStarts[i - 1]}ms)`,
        );
      }

      // 2. Monotonic pause persistence across instances
      const storeA = createNominatimPostgresState({ sql, namespace });
      const storeB = createNominatimPostgresState({ sql, namespace });
      const farPause = Date.now() + 60_000;
      await storeA.pauseUntil(farPause);
      const shorter = await storeB.pauseUntil(farPause - 30_000);
      assert.equal(shorter, farPause, 'shorter pause must never reduce an existing pause');
      const pausedDispatch = await storeB.dispatch(
        '2026-12-09',
        { clock: Date.now, dailyCap: 50, minSpacingMs: 1100 },
        () => 'should-not-run',
      );
      assert.equal(pausedDispatch.status, 'paused');

      // 3. Unfinished dispatch marker blocks admission until 10-minute reclaim, then reclaims cleanly
      const crashedAt = farPause + 1000;
      await sql`UPDATE nominatim_usage SET dispatch_token='crashed-token', dispatch_since_ms=${crashedAt}, paused_until_ms=0, next_start_ms=0 WHERE namespace=${namespace}`;
      const blocked = await storeA.dispatch(
        '2026-12-09',
        { clock: () => crashedAt + 5 * 60_000, dailyCap: 50, minSpacingMs: 1100 },
        () => 'should-not-run',
      );
      assert.equal(blocked.status, 'unavailable');
      assert.match(blocked.error.message, /unfinished durable Nominatim dispatch/);

      const reclaimTime = crashedAt + 11 * 60_000;
      const reclaimed = await storeA.dispatch(
        '2026-12-09',
        { clock: () => reclaimTime, dailyCap: 50, minSpacingMs: 1100 },
        () => 'should-wait-after-reclaim',
      );
      assert.equal(reclaimed.status, 'wait', 'reclaiming an unfinished dispatch must enforce fresh spacing');
      assert.ok(reclaimed.waitMs >= 1100);
      const stateAfterReclaim = await storeA.inspect();
      assert.equal(stateAfterReclaim.dispatchToken, null);
    } finally {
      await sql`DELETE FROM nominatim_usage WHERE namespace=${namespace}`.catch(() => {});
      await sql.end();
    }
  },
);
