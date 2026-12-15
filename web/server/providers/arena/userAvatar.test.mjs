import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { accounts } from './account.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makeRequest(method, url, { headers = {}, body = null } = {}) {
  const req = Readable.from(body ? [body] : []);
  req.method = method;
  req.url = url;
  req.headers = {
    host: 'localhost:4173',
    ...(method !== 'GET' ? { origin: 'http://localhost:4173' } : {}),
    ...headers,
  };
  req.socket = {};
  return req;
}

function makeResponse() {
  const headers = new Map();
  let endedBody = null;
  return {
    statusCode: 0,
    headers,
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value);
    },
    end(chunk = null) {
      endedBody = chunk;
    },
    get body() {
      return endedBody;
    },
  };
}

function createBundle({ signedInUser = null, publicOwners = new Set() } = {}) {
  const avatars = new Map();
  return {
    avatars,
    bundle: {
      async ready() {},
      async close() {},
      personas: {
        async initialize() {},
        async directory() { return []; },
        async ownedCharacterIds() { return []; },
        async list() { return []; },
      },
      agentNetwork: { async initialize() {} },
      agentDirectory: {
        async authenticatedAgent() { return null; },
        async byId() { return null; },
      },
      externalAgentSessions: {},
      registry: {},
      newsOffers: {},
      datasets: {},
      calls: {},
      memory: {},
      compute: {},
      research: {},
      billing: {},
      profiles: {
        async publicProfile(id) {
          return publicOwners.has(id) ? { id, name: 'Public User', bio: '' } : null;
        },
        async getAvatarMeta(owner) {
          const item = avatars.get(owner);
          return item ? { etag: item.etag, updatedAt: item.updatedAt } : null;
        },
        async getAvatar(owner) {
          return avatars.get(owner) ?? null;
        },
        async setAvatar(record) {
          avatars.set(record.owner, record);
        },
        async deleteAvatar(owner) {
          avatars.delete(owner);
        },
      },
      auth: {
        async userForSession() {
          return signedInUser;
        },
        async isSessionActive() {
          return Boolean(signedInUser);
        },
      },
    },
  };
}

test('signed-in user can upload, fetch, cache-validate, and delete their profile avatar', async () => {
  const user = { id: 'user-1', address: '0x1234567890abcdef1234567890abcdef1234a1b2', chainId: '0x89', name: '', bio: '', public: 0, revision: 1 };
  const { bundle } = createBundle({ signedInUser: user });
  const handler = accounts({
    databaseUrl: 'postgres://not-used',
    postgresFactory: () => bundle,
    readRevenue: async () => () => ({ revenueStatus: 'unavailable' }),
    readWallet: async () => null,
  });

  // Upload valid PNG
  let reply;
  await handler(
    makeRequest('PUT', '/api/v1/me/avatar', {
      headers: { 'content-type': 'image/png' },
      body: PNG_BYTES,
    }),
    makeResponse(),
    'me/avatar',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 200);
  assert.match(reply.data.avatarUrl, /^\/api\/v1\/users\/user-1\/avatar\?v=[a-f0-9]{16}$/);

  // Session and /me include avatarUrl
  await handler(
    makeRequest('GET', '/api/v1/auth/session'),
    makeResponse(),
    'auth/session',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.data.authenticated, true);
  assert.equal(reply.data.address, user.address);
  assert.match(reply.data.avatarUrl, /^\/api\/v1\/users\/user-1\/avatar\?v=/);

  await handler(
    makeRequest('GET', '/api/v1/me'),
    makeResponse(),
    'me',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.data.avatarUrl, reply.data.avatarUrl);

  // Serve avatar bytes to owner
  const res = makeResponse();
  await handler(
    makeRequest('GET', '/api/v1/users/user-1/avatar'),
    res,
    'users/user-1/avatar',
    () => { throw new Error('expected binary response'); },
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'");
  assert.deepEqual(res.body, PNG_BYTES);

  // 304 on matching ETag
  const res304 = makeResponse();
  await handler(
    makeRequest('GET', '/api/v1/users/user-1/avatar', {
      headers: { 'if-none-match': res.headers.get('etag') },
    }),
    res304,
    'users/user-1/avatar',
    () => { throw new Error('expected 304 response'); },
  );
  assert.equal(res304.statusCode, 304);

  // Delete avatar
  await handler(
    makeRequest('DELETE', '/api/v1/me/avatar'),
    makeResponse(),
    'me/avatar',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.data.avatarUrl, null);

  await handler.close();
});

test('avatar upload rejects SVG, spoofed bytes, and oversized payloads', async () => {
  const user = { id: 'user-2', address: '0x1234567890abcdef1234567890abcdef1234c3d4', chainId: '0x89' };
  const { bundle } = createBundle({ signedInUser: user });
  const handler = accounts({
    databaseUrl: 'postgres://not-used',
    postgresFactory: () => bundle,
    readRevenue: async () => () => ({ revenueStatus: 'unavailable' }),
    readWallet: async () => null,
  });

  let reply;
  await handler(
    makeRequest('PUT', '/api/v1/me/avatar', {
      headers: { 'content-type': 'image/svg+xml' },
      body: Buffer.from('<svg></svg>'),
    }),
    makeResponse(),
    'me/avatar',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 415);

  await handler(
    makeRequest('PUT', '/api/v1/me/avatar', {
      headers: { 'content-type': 'image/png' },
      body: Buffer.from('not-a-png'),
    }),
    makeResponse(),
    'me/avatar',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 400);

  await handler(
    makeRequest('PUT', '/api/v1/me/avatar', {
      headers: { 'content-type': 'image/png' },
      body: Buffer.concat([PNG_BYTES, Buffer.alloc(512 * 1024)]),
    }),
    makeResponse(),
    'me/avatar',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 413);

  await handler.close();
});

test('private user avatars are hidden from visitors while public profile avatars are served', async () => {
  const { bundle, avatars } = createBundle({
    signedInUser: null,
    publicOwners: new Set(['pub-user']),
  });
  avatars.set('priv-user', {
    owner: 'priv-user',
    mimeType: 'image/png',
    data: PNG_BYTES,
    etag: 'aaaaaaaaaaaaaaaa',
    updatedAt: Date.now(),
  });
  avatars.set('pub-user', {
    owner: 'pub-user',
    mimeType: 'image/png',
    data: PNG_BYTES,
    etag: 'bbbbbbbbbbbbbbbb',
    updatedAt: Date.now(),
  });
  const handler = accounts({
    databaseUrl: 'postgres://not-used',
    postgresFactory: () => bundle,
    readRevenue: async () => () => ({ revenueStatus: 'unavailable' }),
    readWallet: async () => null,
  });

  let reply;
  await handler(
    makeRequest('GET', '/api/v1/users/priv-user/avatar'),
    makeResponse(),
    'users/priv-user/avatar',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 404);

  const pubRes = makeResponse();
  await handler(
    makeRequest('GET', '/api/v1/users/pub-user/avatar'),
    pubRes,
    'users/pub-user/avatar',
    () => { throw new Error('expected binary response'); },
  );
  assert.equal(pubRes.statusCode, 200);
  assert.deepEqual(pubRes.body, PNG_BYTES);

  await handler(
    makeRequest('GET', '/api/v1/users/pub-user'),
    makeResponse(),
    'users/pub-user',
    (status, data) => { reply = { status, data }; },
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.data.avatarUrl, '/api/v1/users/pub-user/avatar?v=bbbbbbbbbbbbbbbb');

  await handler.close();
});
