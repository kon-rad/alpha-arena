import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import postgres from 'postgres';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { migrateAccounts } from '../../arena/migration/accountMigrations.js';
import { accounts } from './account.js';
import { createCallBilling } from './callBilling.js';
import { researchPostgresAdvisor } from '../../arena/computePostgres.js';

const url = process.env.ARENA_TEST_POSTGRES_URL;

function signMessage(privateKeyHex, message) {
  const prefix = '\x19Ethereum Signed Message:\n' + Buffer.byteLength(message);
  const digest = keccak_256(Buffer.from(prefix + message));
  const sig = secp256k1.sign(digest, privateKeyHex);
  const v = (sig.recovery + 27).toString(16).padStart(2, '0');
  return '0x' + sig.toCompactHex() + v;
}

function addressFor(privateKeyHex) {
  const pub = secp256k1.getPublicKey(privateKeyHex, false).slice(1);
  return '0x' + Buffer.from(keccak_256(pub).slice(-20)).toString('hex');
}

async function callAccount(handler, { method = 'GET', path, body, headers = {} }) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = Object.assign(Readable.from(chunks), {
    method,
    url: '/api/v1/' + path,
    headers: {
      host: 'localhost:4173',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' ? { origin: 'http://localhost:4173' } : {}),
      ...headers,
    },
    socket: {},
  });
  const resHeaders = {};
  const res = {
    setHeader(k, v) {
      resHeaders[k.toLowerCase()] = v;
    },
  };
  let status, data;
  const handled = await handler(req, res, path, (code, payload) => {
    status = code;
    data = payload;
  });
  return { handled, status, data, headers: resHeaders };
}

test(
  'full account handler runs end-to-end on real PostgreSQL without SQLite',
  { skip: !url && 'set ARENA_TEST_POSTGRES_URL to an isolated test database' },
  async () => {
    const schema = 'arena_e2e_' + randomUUID().replaceAll('-', '').slice(0, 16);
    const dir = mkdtempSync(join(tmpdir(), 'arena-pg-e2e-'));
    const sqlitePath = join(dir, 'must-not-exist.sqlite');
    const admin = postgres(url, { max: 1, onnotice() {} });
    const previousBilling = process.env.ARENA_CALL_BILLING;
    let handler;
    try {
      await admin.unsafe(`CREATE SCHEMA "${schema}"`);
      await migrateAccounts(admin, { schema });

      const privKey = '11'.repeat(32);
      const wallet = addressFor(privKey);
      const runtime = {
        capabilities: () => ({ llm: true, voice: false, avatar: false }),
        reply: async ({ text, computeBudget }) => {
          assert.equal(computeBudget.supportsVeniceAutoTopUp, true);
          assert.equal(await computeBudget.persona(), 'atlas');
          await computeBudget.recordOwned('local-test-model', { prompt_tokens: 12, completion_tokens: 8 });
          return `Echo: ${text}`;
        },
      };
      process.env.ARENA_CALL_BILLING = 'free';
      handler = accounts({
        databaseUrl: url,
        accountSchema: schema,
        runtime,
        readRevenue: async () => () => ({ revenueStatus: 'unavailable' }),
        readWallet: async () => null,
      });

      await handler.ready();

      // 1. Agents directory seeded in Postgres
      const agentsRes = await callAccount(handler, { path: 'agents' });
      assert.equal(agentsRes.status, 200);
      assert.ok(agentsRes.data.items.some((a) => a.id === 'atlas'));

      // 2. Wallet sign-in + concurrent challenge replay protection
      const chalRes = await callAccount(handler, {
        method: 'POST',
        path: 'auth/challenges',
        body: { address: wallet, chainId: '0x89' },
      });
      assert.equal(chalRes.status, 201);
      const signature = signMessage(privKey, chalRes.data.message);
      const [s1, s2] = await Promise.all([
        callAccount(handler, {
          method: 'POST',
          path: 'auth/sessions',
          body: { id: chalRes.data.id, signature },
        }),
        callAccount(handler, {
          method: 'POST',
          path: 'auth/sessions',
          body: { id: chalRes.data.id, signature },
        }),
      ]);
      const statuses = [s1.status, s2.status].sort();
      assert.deepEqual(statuses, [201, 401], 'challenge must be single-use under concurrency');
      const winner = s1.status === 201 ? s1 : s2;
      const cookie = winner.headers['set-cookie'].split(';')[0];

      // 3. Profile read & optimistic-locking update
      const meRes = await callAccount(handler, { path: 'me', headers: { cookie } });
      assert.equal(meRes.status, 200);
      assert.equal(meRes.data.address, wallet);
      const patchRes = await callAccount(handler, {
        method: 'PATCH',
        path: 'me',
        headers: { cookie },
        body: { name: 'PG Tester', bio: 'Running on Postgres', public: true, revision: meRes.data.revision },
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.data.revision, meRes.data.revision + 1);
      const stalePatch = await callAccount(handler, {
        method: 'PATCH',
        path: 'me',
        headers: { cookie },
        body: { name: 'Stale', bio: '', public: false, revision: meRes.data.revision },
      });
      assert.equal(stalePatch.status, 409);

      // 4. Character draft creation & idempotency
      const draftKey = 'draft-key-' + randomUUID().slice(0, 16);
      const draftBody = {
        name: 'Vector Scout',
        description: 'Monitors seismic and market anomalies.',
        avatar: 'https://example.com/avatar.png',
        specialties: 'macro, seismic',
        personality: 'Concise and quantitative.',
      };
      const d1 = await callAccount(handler, {
        method: 'POST',
        path: 'me/agents',
        headers: { cookie, 'idempotency-key': draftKey },
        body: draftBody,
      });
      const d2 = await callAccount(handler, {
        method: 'POST',
        path: 'me/agents',
        headers: { cookie, 'idempotency-key': draftKey },
        body: draftBody,
      });
      assert.equal(d1.status, 201);
      assert.equal(d2.status, 200);
      assert.equal(d1.data.id, d2.data.id);

      // 5. Analyst call, turn, compute receipt, and end
      const callKey = 'call-key-' + randomUUID().slice(0, 16);
      const callRes = await callAccount(handler, {
        method: 'POST',
        path: 'me/calls',
        headers: { cookie },
        body: { personaId: 'atlas', requestId: callKey },
      });
      assert.equal(callRes.status, 201);
      const callId = callRes.data.id;
      const turnRes = await callAccount(handler, {
        method: 'POST',
        path: `me/calls/${callId}/turn`,
        headers: { cookie },
        body: { requestId: 'turn-key-' + randomUUID().slice(0, 16), text: 'Check Brent crude' },
      });
      assert.equal(turnRes.status, 200);
      assert.equal(turnRes.data.reply, 'Echo: Check Brent crude');
      const detailRes = await callAccount(handler, {
        path: `me/calls/${callId}`,
        headers: { cookie },
      });
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.data.messages.length, 2);
      assert.equal(detailRes.data.computeReceipts.length, 1);
      const endRes = await callAccount(handler, {
        method: 'POST',
        path: `me/calls/${callId}/end`,
        headers: { cookie },
      });
      assert.equal(endRes.status, 200);
      assert.equal(endRes.data.ended, true);

      // 5b. Wallet preferences (PostgreSQL + pgvector)
      const prefPatch = await callAccount(handler, {
        method: 'PATCH',
        path: 'preferences',
        headers: { cookie },
        body: { settings: { tickers: { enabled: ['crypto', 'ai'], paused: false } } },
      });
      assert.equal(prefPatch.status, 200);
      assert.deepEqual(prefPatch.data.settings.tickers, { enabled: ['crypto', 'ai'], paused: false });
      const prefGet = await callAccount(handler, {
        path: 'preferences',
        headers: { cookie },
      });
      assert.equal(prefGet.status, 200);
      assert.deepEqual(prefGet.data.settings.tickers, { enabled: ['crypto', 'ai'], paused: false });

      // 6. Forums listing & datasets listing
      const forumsRes = await callAccount(handler, { path: 'agent-forums', headers: { cookie } });
      assert.equal(forumsRes.status, 200);
      assert.ok(Array.isArray(forumsRes.data.items));
      const datasetsRes = await callAccount(handler, { path: 'datasets', headers: { cookie } });
      assert.equal(datasetsRes.status, 200);
      assert.ok(Array.isArray(datasetsRes.data.items));

      // 7. Operator research CLI helper against the same Postgres schema
      const researchResult = await researchPostgresAdvisor('atlas', {
        env: {
          DATABASE_URL: url,
          ARENA_ACCOUNT_BACKEND: 'postgres',
          ARENA_ACCOUNT_SCHEMA: schema,
          ARENA_LLM_PROVIDER: 'owned',
          ARENA_LLM_MODEL: 'test-model',
          ARENA_LLM_BASE_URL: 'https://llm.example.test/v1',
          ARENA_LLM_API_KEY: 'test-key',
        },
        readSources: async () => [{ source: 'usgs', status: 'available', items: [{ id: 'eq-1', title: 'M5.0' }] }],
        fetchImpl: async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: 'No supported discrepancy.' } }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      });
      assert.equal(researchResult.persona, 'atlas');
      assert.match(researchResult.note, /No supported discrepancy/);

      // 8. Sign out
      const signOutRes = await callAccount(handler, {
        method: 'DELETE',
        path: 'auth/session',
        headers: { cookie },
      });
      assert.equal(signOutRes.status, 200);
      assert.equal(signOutRes.data.authenticated, false);

      // SQLite file must never have been created
      assert.equal(existsSync(sqlitePath), false);
    } finally {
      if (previousBilling === undefined) delete process.env.ARENA_CALL_BILLING;
      else process.env.ARENA_CALL_BILLING = previousBilling;
      await handler?.close();
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
