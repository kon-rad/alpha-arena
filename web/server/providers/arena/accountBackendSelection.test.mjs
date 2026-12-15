import test from 'node:test';
import assert from 'node:assert/strict';
import { accounts } from './account.js';

test('PostgreSQL account backend fails closed when DATABASE_URL is missing', async () => {
  const account = accounts({ databaseUrl: '' });
  await assert.rejects(() => account.ready(), /PostgreSQL URL required/);
});

test('PostgreSQL initializes one verified shared bundle', async () => {
  let opens = 0, ready = 0, personas = 0, agents = 0, closed = 0;
  const bundle = {
    async ready() { ready++; },
    personas: { async initialize() { personas++; } },
    agentNetwork: { async initialize() { agents++; } },
    agentDirectory: { async authenticatedAgent() { return { id: 'agent' }; } },
    billing: {},
    async close() { closed++; },
  };
  const account = accounts({
    databaseUrl: 'postgres://not-used',
    accountSchema: 'stage',
    postgresFactory({ url, schema }) {
      opens++;
      assert.equal(url, 'postgres://not-used');
      assert.equal(schema, 'stage');
      return bundle;
    },
  });
  await Promise.all([account.ready(), account.ready()]);
  assert.equal(opens, 1);
  assert.equal(personas, 1);
  assert.equal(agents, 1);
  const beforeRepeat = ready;
  await account.ready();
  assert.equal(ready, beforeRepeat + 1, 'subsequent readiness checks query PostgreSQL');
  assert.deepEqual(await account.authenticatedAgent({}), { id: 'agent' });
  await account.close();
  assert.equal(closed, 1);
});

test('PostgreSQL fails closed and closes the pool if initialization fails', async () => {
  let closed = 0;
  const account = accounts({
    databaseUrl: 'postgres://not-used',
    postgresFactory: () => ({
      ready: async () => { throw Error('ledger mismatch'); },
      close: async () => { closed++; },
    }),
  });
  await assert.rejects(account.ready(), /ledger mismatch/);
  assert.equal(closed, 1);
});

test('PostgreSQL account routes use only their shared PostgreSQL bundle', async () => {
  let closed = 0;
  const bundle = {
    async ready() {}, async close() { closed++; },
    personas: { async initialize() {}, async directory() { return [{ id: 'character' }]; }, async ownedCharacterIds(id) { return id === 'owner' ? ['character'] : []; }, async list() { return []; } },
    agentNetwork: { async initialize() {} },
    agentDirectory: { async authenticatedAgent() { return null; }, async byId() { return null; } },
    externalAgentSessions: {}, registry: {}, newsOffers: {}, datasets: {}, calls: {}, memory: {}, compute: {}, research: {}, billing: {},
    profiles: { async publicProfile(id) { return id === 'owner' ? { id, name: 'Owner', bio: '' } : null; } },
    auth: { async userForSession() { return { id: 'owner', address: '0xabc', chainId: '0x89' }; }, async isSessionActive() { return true; } },
  };
  const handler = accounts({
    databaseUrl: 'postgres://not-used',
    postgresFactory: () => bundle,
    readRevenue: async () => () => ({ revenueStatus: 'unavailable' }),
    readWallet: async () => null,
  });
  const request = { method: 'GET', url: '/api/v1/users/owner', headers: { host: 'localhost:4173' }, socket: {} };
  let response;
  await handler(request, {}, 'users/owner', (status, body) => { response = { status, body }; });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.agents, [{ id: 'character' }]);
  request.url = '/api/v1/auth/session';
  await handler(request, {}, 'auth/session', (status, body) => { response = { status, body }; });
  assert.equal(response.body.address, '0xabc');
  await handler.close();
  assert.equal(closed, 1);
});
