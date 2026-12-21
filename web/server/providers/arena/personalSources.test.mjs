import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import {
  DEFAULT_PLAYER_CONFIG,
  assertSafeUrl,
  createPersonalSourceStore,
  decryptSecret,
  encryptSecret,
  normalizePlayerConfig,
  personalSourceRoutes,
  presignS3GetUrl,
} from './personalSources.js';
import { accounts } from './account.js';

const TEST_KEY = randomBytes(32).toString('hex');

function makeReq(method, body = null, headers = {}) {
  const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
  const req = Readable.from(payload ? [payload] : []);
  req.method = method;
  req.headers = {
    ...(payload ? { 'content-type': 'application/json' } : {}),
    ...headers,
  };
  return req;
}

function makeRes() {
  const headers = {};
  return {
    headers,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
  };
}

async function callRoute(store, { user, method, path, body = null, fetchImpl, allowLocal = false }) {
  const req = makeReq(method, body);
  const res = makeRes();
  let result = null;
  const send = (status, data) => {
    result = { status, body: data, headers: res.headers };
  };
  try {
    const handled = await personalSourceRoutes({
      user,
      req,
      res,
      path,
      send,
      store,
      fetchImpl,
      allowLocal,
    });
    return { handled, ...result };
  } catch (err) {
    return { handled: true, status: err.status || 500, body: { error: err.message }, headers: res.headers };
  }
}

test('AES-256-GCM encryption roundtrip and tamper detection', () => {
  const keyBuf = Buffer.from(TEST_KEY, 'hex');
  const secret = JSON.stringify({ secretAccessKey: 'super-secret-r2-key-123' });
  const encrypted = encryptSecret(secret, keyBuf);

  assert.ok(encrypted.startsWith('v1:'));
  assert.ok(!encrypted.includes('super-secret-r2-key-123'));
  assert.equal(decryptSecret(encrypted, keyBuf), secret);

  // Different IV each time
  const encrypted2 = encryptSecret(secret, keyBuf);
  assert.notEqual(encrypted, encrypted2);

  // Tampering with ciphertext fails auth tag check
  const parts = encrypted.split(':');
  const flipped = (parseInt(parts[3].slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0') + parts[3].slice(2);
  assert.throws(() => decryptSecret(`${parts[0]}:${parts[1]}:${parts[2]}:${flipped}`, keyBuf));
});

test('CRUD, secret redaction, and strict owner isolation', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createPersonalSourceStore(db, { secretsKey: TEST_KEY });
  const userA = { id: 'user-a' };
  const userB = { id: 'user-b' };

  // Create S3 source for userA
  const created = await callRoute(store, {
    user: userA,
    method: 'POST',
    path: 'personal-sources',
    body: {
      name: 'Apple Photos R2',
      transport: 's3',
      s3Config: {
        endpoint: 'https://acct123.r2.cloudflarestorage.com',
        bucket: 'my-photos-bucket',
        region: 'auto',
        prefix: 'apple-photos/',
        accessKeyId: 'AKIAEXAMPLE123',
        secretAccessKey: 'TOP-SECRET-KEY-VALUE',
      },
      playerConfig: { renderStyle: 'thumbnail-pin', cameraPriority: 42 },
    },
  });
  assert.equal(created.status, 201);
  const id = created.body.item.id;
  assert.equal(created.body.item.hasSecret, true);
  assert.equal(created.body.item.s3Config.secretAccessKey, undefined);
  assert.equal(JSON.stringify(created.body).includes('TOP-SECRET-KEY-VALUE'), false);

  // User A lists their sources
  const listA = await callRoute(store, { user: userA, method: 'GET', path: 'personal-sources' });
  assert.equal(listA.status, 200);
  assert.equal(listA.body.items.length, 1);
  assert.equal(listA.body.items[0].hasSecret, true);
  assert.equal(JSON.stringify(listA.body).includes('TOP-SECRET-KEY-VALUE'), false);

  // User B cannot see user A's sources
  const listB = await callRoute(store, { user: userB, method: 'GET', path: 'personal-sources' });
  assert.equal(listB.status, 200);
  assert.equal(listB.body.items.length, 0);

  // User B cannot PATCH, DELETE, sign, test, or client-auth user A's source
  const patchB = await callRoute(store, {
    user: userB,
    method: 'PATCH',
    path: `personal-sources/${id}`,
    body: { name: 'Hijacked' },
  });
  assert.equal(patchB.status, 404);

  const signB = await callRoute(store, {
    user: userB,
    method: 'POST',
    path: `personal-sources/${id}/s3-sign`,
    body: { keys: ['manifest.json'] },
  });
  assert.equal(signB.status, 404);

  const delB = await callRoute(store, {
    user: userB,
    method: 'DELETE',
    path: `personal-sources/${id}`,
  });
  assert.equal(delB.status, 404);

  // S3 client-auth is strictly forbidden even for owner
  const clientAuthS3 = await callRoute(store, {
    user: userA,
    method: 'GET',
    path: `personal-sources/${id}/client-auth`,
  });
  assert.equal(clientAuthS3.status, 403);

  // User A can PATCH playerConfig & rotate secret (still redacted)
  const patchA = await callRoute(store, {
    user: userA,
    method: 'PATCH',
    path: `personal-sources/${id}`,
    body: {
      name: 'Apple Photos R2 Updated',
      secret: { accessKeyId: 'AKIAEXAMPLE123', secretAccessKey: 'ROTATED-SECRET-999' },
      playerConfig: { pinSize: 'lg', persistence: 'fade' },
    },
  });
  assert.equal(patchA.status, 200);
  assert.equal(patchA.body.item.name, 'Apple Photos R2 Updated');
  assert.equal(patchA.body.item.playerConfig.pinSize, 'lg');
  assert.equal(patchA.body.item.playerConfig.cameraPriority, 42); // preserved
  assert.equal(patchA.body.item.hasSecret, true);
  assert.equal(JSON.stringify(patchA.body).includes('ROTATED-SECRET-999'), false);

  // User A can DELETE
  const delA = await callRoute(store, {
    user: userA,
    method: 'DELETE',
    path: `personal-sources/${id}`,
  });
  assert.equal(delA.status, 200);
  assert.equal(delA.body.ok, true);
  assert.equal(store.listByOwner(userA.id).length, 0);
  db.close();
});

test('API transport client-auth and manifest snapshot test', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createPersonalSourceStore(db, { secretsKey: TEST_KEY });
  const userA = { id: 'user-a' };

  const created = await callRoute(store, {
    user: userA,
    method: 'POST',
    path: 'personal-sources',
    allowLocal: true,
    body: {
      name: 'Local Arena Data',
      transport: 'api',
      endpointUrl: 'http://127.0.0.1:8787',
      authMode: 'bearer',
      secret: 'my-local-bearer-tok',
    },
  });
  assert.equal(created.status, 201);
  const id = created.body.item.id;
  assert.equal(JSON.stringify(created.body).includes('my-local-bearer-tok'), false);

  // Owner can retrieve API bearer header for direct browser fetch
  const authRes = await callRoute(store, {
    user: userA,
    method: 'GET',
    path: `personal-sources/${id}/client-auth`,
  });
  assert.equal(authRes.status, 200);
  assert.equal(authRes.headers['cache-control'], 'no-store');
  assert.deepEqual(authRes.body, {
    authMode: 'bearer',
    headers: { Authorization: 'Bearer my-local-bearer-tok' },
  });

  // Test endpoint accepts client-provided manifest snapshot and caches it
  const testRes = await callRoute(store, {
    user: userA,
    method: 'POST',
    path: `personal-sources/${id}/test`,
    allowLocal: true,
    body: {
      manifest: {
        specVersion: 'agdl/1.0',
        sourceId: 'local-photos',
        name: 'Apple Photos',
        itemCount: 42,
      },
    },
  });
  assert.equal(testRes.status, 200);
  assert.equal(testRes.body.ok, true);
  assert.equal(store.getByOwner(userA.id, id).manifestCache.itemCount, 42);
  db.close();
});

test('Pure-Node SigV4 presigned URL generation (R2/MinIO path-style, AWS virtual-hosted, traversal guard)', async () => {
  const fixedNow = new Date('2026-12-16T09:30:00.000Z');

  // Path-style R2 URL with prefix normalization
  const r2Url = presignS3GetUrl({
    endpoint: 'https://acct123.r2.cloudflarestorage.com/',
    bucket: 'alpha-media',
    region: 'auto',
    prefix: '/photos/2026/',
    accessKeyId: 'AKIA_R2_KEY',
    secretAccessKey: 'SECRET_R2_VAL',
    key: '/chunks/2026-12.json',
    expiresIn: 900,
    now: fixedNow,
  });
  const parsedR2 = new URL(r2Url);
  assert.equal(parsedR2.origin, 'https://acct123.r2.cloudflarestorage.com');
  assert.equal(parsedR2.pathname, '/alpha-media/photos/2026/chunks/2026-12.json');
  assert.equal(parsedR2.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(parsedR2.searchParams.get('X-Amz-Credential'), 'AKIA_R2_KEY/20261216/auto/s3/aws4_request');
  assert.equal(parsedR2.searchParams.get('X-Amz-Date'), '20261216T093000Z');
  assert.equal(parsedR2.searchParams.get('X-Amz-Expires'), '900');
  assert.equal(parsedR2.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.match(parsedR2.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);

  // Virtual-hosted AWS S3 URL
  const awsUrl = presignS3GetUrl({
    bucket: 'my-aws-bucket',
    region: 'us-west-2',
    accessKeyId: 'AKIA_AWS_KEY',
    secretAccessKey: 'SECRET_AWS_VAL',
    key: 'manifest.json',
    forcePathStyle: false,
    now: fixedNow,
  });
  const parsedAws = new URL(awsUrl);
  assert.equal(parsedAws.hostname, 'my-aws-bucket.s3.us-west-2.amazonaws.com');
  assert.equal(parsedAws.pathname, '/manifest.json');
  assert.match(parsedAws.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);

  // Rejects path traversal in key and prefix
  assert.throws(
    () =>
      presignS3GetUrl({
        endpoint: 'http://127.0.0.1:9000',
        bucket: 'minio-bucket',
        accessKeyId: 'minioadmin',
        secretAccessKey: 'minioadmin',
        key: '../etc/passwd',
      }),
    /traversal/i,
  );
  assert.throws(
    () =>
      presignS3GetUrl({
        endpoint: 'http://127.0.0.1:9000',
        bucket: 'minio-bucket',
        accessKeyId: 'minioadmin',
        secretAccessKey: 'minioadmin',
        key: 'chunks/%2e%2e/secret.json',
      }),
    /traversal/i,
  );

  // Route-level /s3-sign batching & 100-key limit
  const db = new DatabaseSync(':memory:');
  const store = createPersonalSourceStore(db, { secretsKey: TEST_KEY });
  const user = { id: 'signer-user' };
  const created = await callRoute(store, {
    user,
    method: 'POST',
    path: 'personal-sources',
    body: {
      name: 'R2 Bucket',
      transport: 's3',
      s3Config: {
        endpoint: 'https://acct123.r2.cloudflarestorage.com',
        bucket: 'alpha-media',
        region: 'auto',
        prefix: 'vault',
        accessKeyId: 'AKIA_R2_KEY',
        secretAccessKey: 'SECRET_R2_VAL',
      },
    },
  });
  const id = created.body.item.id;

  const signed = await callRoute(store, {
    user,
    method: 'POST',
    path: `personal-sources/${id}/s3-sign`,
    body: { keys: ['manifest.json', 'chunks/2026-12.json'] },
  });
  assert.equal(signed.status, 200);
  assert.ok(signed.body.urls['manifest.json'].includes('X-Amz-Signature='));
  assert.ok(signed.body.urls['chunks/2026-12.json'].includes('/alpha-media/vault/chunks/2026-12.json'));
  assert.ok(signed.body.expiresAt);

  // Rejects traversal through route
  const badKey = await callRoute(store, {
    user,
    method: 'POST',
    path: `personal-sources/${id}/s3-sign`,
    body: { keys: ['../../secret'] },
  });
  assert.equal(badKey.status, 400);

  // Rejects > 100 keys
  const tooMany = await callRoute(store, {
    user,
    method: 'POST',
    path: `personal-sources/${id}/s3-sign`,
    body: { keys: Array.from({ length: 101 }, (_, i) => `chunks/${i}.json`) },
  });
  assert.equal(tooMany.status, 400);

  // S3 /test fetches manifest via presigned URL and caches it
  const s3Test = await callRoute(store, {
    user,
    method: 'POST',
    path: `personal-sources/${id}/test`,
    fetchImpl: async (url) => {
      assert.ok(url.includes('/alpha-media/vault/manifest.json'));
      assert.ok(url.includes('X-Amz-Signature='));
      return {
        ok: true,
        status: 200,
        async json() {
          return { specVersion: 'agdl/1.0', name: 'R2 Photos', itemCount: 7 };
        },
      };
    },
  });
  assert.equal(s3Test.status, 200);
  assert.equal(s3Test.body.ok, true);
  assert.equal(s3Test.body.manifest.itemCount, 7);
  assert.equal(store.getByOwner(user.id, id).manifestCache.name, 'R2 Photos');
  db.close();
});

test('normalizePlayerConfig applies defaults, validates enums, and clamps numbers', () => {
  const def = normalizePlayerConfig(null);
  assert.deepEqual(def, DEFAULT_PLAYER_CONFIG);

  const clamped = normalizePlayerConfig({
    renderStyle: 'invalid-style',
    pinSize: 'lg',
    persistence: 'window',
    windowDurationMs: 5, // clamped up to 1000
    cameraBehavior: 'fly-to',
    cameraAltitudeM: 999_999_999, // clamped down to 20_000_000
    cameraPriority: 500, // clamped to 100
    popEffect: 'pulse',
    videoAutoplay: 'muted-preview',
    clustering: { enabled: false, pixelRange: 999 }, // clamped to 200
    maxVisiblePins: -50, // clamped to 10
    accentColor: 'not-a-color',
  });
  assert.equal(clamped.renderStyle, 'thumbnail-pin');
  assert.equal(clamped.pinSize, 'lg');
  assert.equal(clamped.persistence, 'window');
  assert.equal(clamped.windowDurationMs, 1_000);
  assert.equal(clamped.cameraBehavior, 'fly-to');
  assert.equal(clamped.cameraAltitudeM, 20_000_000);
  assert.equal(clamped.cameraPriority, 100);
  assert.equal(clamped.popEffect, 'pulse');
  assert.equal(clamped.videoAutoplay, 'muted-preview');
  assert.deepEqual(clamped.clustering, { enabled: false, pixelRange: 200 });
  assert.equal(clamped.maxVisiblePins, 10);
  assert.equal(clamped.accentColor, '#38bdf8');
});

test('SSRF guard blocks AWS metadata, non-http schemes, and private IPs', () => {
  // Always blocked even with allowLocal: true
  assert.throws(() => assertSafeUrl('http://169.254.169.254/latest/meta-data', { allowLocal: false }), /metadata|link-local/i);
  assert.throws(() => assertSafeUrl('http://169.254.169.254/latest/meta-data', { allowLocal: true }), /metadata|link-local/i);
  assert.throws(() => assertSafeUrl('http://[::ffff:169.254.169.254]/latest/meta-data', { allowLocal: true }), /metadata|link-local/i);
  assert.throws(() => assertSafeUrl('http://metadata.google.internal/computeMetadata/v1/', { allowLocal: true }), /metadata/i);
  assert.throws(() => assertSafeUrl('file:///etc/passwd', { allowLocal: true }), /http and https/i);

  // Blocked when allowLocal is false, allowed when true
  assert.throws(() => assertSafeUrl('http://127.0.0.1:8787', { allowLocal: false }), /loopback|private/i);
  assert.throws(() => assertSafeUrl('http://localhost:8787', { allowLocal: false }), /localhost|private/i);
  assert.doesNotThrow(() => assertSafeUrl('http://127.0.0.1:8787', { allowLocal: true }));
  assert.doesNotThrow(() => assertSafeUrl('https://data.example.com/v1', { allowLocal: false }));
});

test('account.js wires /api/v1/personal-sources and enforces authenticated user', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createPersonalSourceStore(db, { secretsKey: TEST_KEY });

  let currentUser = null;
  const bundle = {
    async ready() {},
    async close() {},
    personas: { async initialize() {}, async list() { return []; } },
    agentNetwork: { async initialize() {} },
    agentDirectory: { async authenticatedAgent() { return null; }, async byId() { return null; } },
    externalAgentSessions: {},
    registry: {},
    newsOffers: {},
    datasets: {},
    calls: {},
    memory: {},
    compute: {},
    research: {},
    billing: {},
    profiles: {},
    auth: {
      async userForSession() { return currentUser; },
      async isSessionActive() { return Boolean(currentUser); },
    },
  };

  const handler = accounts({
    databaseUrl: 'postgres://not-used',
    postgresFactory: () => bundle,
    personalSourceStore: store,
  });

  // Unauthenticated GET -> 401
  let response;
  const reqUnauth = { method: 'GET', url: '/api/v1/personal-sources', headers: { host: 'localhost:4173' }, socket: {} };
  await handler(reqUnauth, makeRes(), 'personal-sources', (status, body) => { response = { status, body }; });
  assert.equal(response.status, 401);

  // Authenticated GET -> 200
  currentUser = { id: 'wallet-owner-1', address: '0xabc', chainId: '0x89' };
  await handler(reqUnauth, makeRes(), 'personal-sources', (status, body) => { response = { status, body }; });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { items: [] });

  await handler.close();
  db.close();
});
