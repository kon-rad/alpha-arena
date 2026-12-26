import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { accounts } from './account.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import {
  CURATED_DEMO_SPLATS,
  createSplatsHandler,
  validateSplatBuffer,
} from './splats.js';

function makeMinimalPly(vertexCount = 3) {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${vertexCount}`,
    'property float x',
    'property float y',
    'property float z',
    'end_header\n',
  ].join('\n');
  return Buffer.concat([Buffer.from(header, 'ascii'), Buffer.alloc(vertexCount * 12)]);
}

function makeMinimalSpz() {
  // Gzip header magic bytes + payload
  return Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e]);
}

function makeMinimalPng() {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
}

async function invoke(handler, { method = 'GET', url, headers = {}, body = null }) {
  const chunks = body == null ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(body)];
  const req = Object.assign(Readable.from(chunks), {
    method,
    url,
    headers: { host: 'localhost:5173', ...headers },
  });
  const resHeaders = {};
  const resChunks = [];
  const res = new EventEmitter();
  let resolveDone;
  const done = new Promise((r) => {
    resolveDone = r;
  });
  Object.assign(res, {
    statusCode: 200,
    setHeader(k, v) {
      resHeaders[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return resHeaders[k.toLowerCase()];
    },
    write(chunk) {
      resChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk) {
      if (chunk) resChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      resolveDone();
    },
  });

  const routePath = new URL(url, 'http://localhost').pathname.replace(/^\/api\/v1\//, '');
  const send = (status, data) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(data));
  };

  const handled = await handler(req, res, routePath, send);
  assert.equal(handled, true);
  await done;
  const raw = Buffer.concat(resChunks);
  let json = null;
  if ((resHeaders['content-type'] || '').includes('application/json')) {
    json = JSON.parse(raw.toString('utf8'));
  }
  return { status: res.statusCode, headers: resHeaders, raw, json };
}

test('validateSplatBuffer validates ply, spz, splat and rejects malformed buffers', () => {
  const ply = makeMinimalPly(12);
  const plyRes = validateSplatBuffer('ply', ply);
  assert.equal(plyRes.splatCount, 12);
  assert.equal(plyRes.fileBytes, ply.length);

  const spz = makeMinimalSpz();
  const spzRes = validateSplatBuffer('spz', spz);
  assert.equal(spzRes.fileBytes, spz.length);

  const splat = Buffer.alloc(64);
  assert.equal(validateSplatBuffer('splat', splat).splatCount, 2);

  assert.throws(() => validateSplatBuffer('ply', Buffer.from('not a ply file at all')), /Invalid PLY/);
  assert.throws(() => validateSplatBuffer('spz', Buffer.from('not a spz file at all')), /Invalid SPZ/);
  assert.throws(() => validateSplatBuffer('splat', Buffer.alloc(33)), /multiple of 32/);
});

test('splats API seeds curated landmarks, supports upload/stream/thumb/update/delete and visibility', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-splats-test-'));
  let activeWallet = null;
  const handler = createSplatsHandler({
    databaseUrl: '',
    dbPath: join(dir, 'splats.sqlite'),
    storageDir: join(dir, 'files'),
    resolveUser: async () => (activeWallet ? { address: activeWallet } : null),
    env: {},
  });

  try {
    // 1. Lists curated landmarks
    const listRes = await invoke(handler, { url: '/api/v1/splats' });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.count, CURATED_DEMO_SPLATS.length);
    assert.ok(listRes.json.items.some((s) => s.id === 'splat_tokyo_tower'));

    // 2. Bbox filter isolates Tokyo
    const tokyoBox = await invoke(handler, {
      url: '/api/v1/splats?bbox=138,34,141,37',
    });
    assert.equal(tokyoBox.status, 200);
    assert.equal(tokyoBox.json.count, 1);
    assert.equal(tokyoBox.json.items[0].id, 'splat_tokyo_tower');

    // 3. Binary PLY upload (anonymous dev mode returns editToken)
    const ply = makeMinimalPly(42);
    const up = await invoke(handler, {
      method: 'POST',
      url: '/api/v1/splats/upload?title=Shibuya+Test&lat=35.6595&lon=139.7004&format=ply&flipY=1',
      headers: { 'content-type': 'application/octet-stream' },
      body: ply,
    });
    assert.equal(up.status, 201);
    assert.equal(up.json.item.splatCount, 42);
    assert.equal(up.json.item.cameraPose.flipY, true);
    assert.ok(up.json.editToken);
    const uploadedId = up.json.item.id;
    const editToken = up.json.editToken;

    // 4. Asset download + HTTP Range request
    const fullAsset = await invoke(handler, {
      url: `/api/v1/splats/${uploadedId}/asset`,
    });
    assert.equal(fullAsset.status, 200);
    assert.deepEqual(fullAsset.raw, ply);

    const rangeAsset = await invoke(handler, {
      url: `/api/v1/splats/${uploadedId}/asset`,
      headers: { range: 'bytes=0-15' },
    });
    assert.equal(rangeAsset.status, 206);
    assert.equal(rangeAsset.raw.length, 16);
    assert.equal(rangeAsset.headers['content-range'], `bytes 0-15/${ply.length}`);

    const suffix = await invoke(handler, {
      url: `/api/v1/splats/${uploadedId}/asset`,
      headers: { range: 'bytes=-12' },
    });
    assert.equal(suffix.status, 206);
    assert.deepEqual(suffix.raw, ply.subarray(-12));
    assert.equal(suffix.headers['cache-control'], 'private, no-store');

    // 5. Thumbnail upload & retrieval
    const png = makeMinimalPng();
    const thumbPut = await invoke(handler, {
      method: 'PUT',
      url: `/api/v1/splats/${uploadedId}/thumb`,
      headers: {
        'content-type': 'image/png',
        'x-splat-edit-token': editToken,
      },
      body: png,
    });
    assert.equal(thumbPut.status, 200);
    assert.ok(thumbPut.json.item.thumbUrl.endsWith('/thumb'));

    const thumbGet = await invoke(handler, {
      url: `/api/v1/splats/${uploadedId}/thumb`,
    });
    assert.equal(thumbGet.status, 200);
    assert.equal(thumbGet.headers['content-type'], 'image/png');
    assert.deepEqual(thumbGet.raw, png);

    // 6. Unauthorized delete fails; authorized editToken delete succeeds
    const unauthDel = await invoke(handler, {
      method: 'DELETE',
      url: `/api/v1/splats/${uploadedId}`,
    });
    assert.equal(unauthDel.status, 403);

    const curatedDel = await invoke(handler, {
      method: 'DELETE',
      url: '/api/v1/splats/splat_tokyo_tower',
      headers: { 'x-splat-edit-token': editToken },
    });
    assert.equal(curatedDel.status, 403);

    const okDel = await invoke(handler, {
      method: 'DELETE',
      url: `/api/v1/splats/${uploadedId}`,
      headers: { 'x-splat-edit-token': editToken },
    });
    assert.equal(okDel.status, 200);
    assert.equal(okDel.json.deleted, true);

    // 7. External HTTPS URL with wallet owner + private visibility isolation
    activeWallet = '0x1111111111111111111111111111111111111111';
    const ext = await invoke(handler, {
      method: 'POST',
      url: '/api/v1/splats',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Private Drone Scan',
        assetUrl: 'https://cdn.example.com/scans/reef.spz',
        format: 'spz',
        lat: -18.2871,
        lon: 147.6992,
        visibility: 'private',
      }),
    });
    assert.equal(ext.status, 201);
    const privId = ext.json.item.id;

    // Owner sees it
    const ownerGet = await invoke(handler, { url: `/api/v1/splats/${privId}` });
    assert.equal(ownerGet.status, 200);
    assert.equal(ownerGet.json.item.canManage, true);

    // Different wallet cannot see private splat
    activeWallet = '0x2222222222222222222222222222222222222222';
    const otherGet = await invoke(handler, { url: `/api/v1/splats/${privId}` });
    assert.equal(otherGet.status, 404);

    // Rejects http:// external URLs
    const badUrl = await invoke(handler, {
      method: 'POST',
      url: '/api/v1/splats',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad URL',
        assetUrl: 'http://insecure.example.com/a.spz',
        format: 'spz',
        lat: 10,
        lon: 20,
      }),
    });
    assert.equal(badUrl.status, 400);
  } finally {
    await handler.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('production HTTPS host requires wallet auth for uploads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-splats-prod-'));
  const handler = createSplatsHandler({
    databaseUrl: '',
    dbPath: join(dir, 'splats.sqlite'),
    storageDir: join(dir, 'files'),
    resolveUser: async () => null,
    env: { ARENA_ORIGIN: 'https://alphaarena.store' },
  });
  try {
    const res = await invoke(handler, {
      method: 'POST',
      url: '/api/v1/splats/upload?title=Prod+Anon&lat=10&lon=20&format=ply',
      headers: {
        host: 'alphaarena.store',
        'content-type': 'application/octet-stream',
      },
      body: makeMinimalPly(4),
    });
    assert.equal(res.status, 401);
  } finally {
    await handler.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('demo pin metadata matches each bundled PLY', () => {
  assert.equal(CURATED_DEMO_SPLATS.length, 3);
  for (const pin of CURATED_DEMO_SPLATS) {
    const body = readFileSync(new URL('../../../public' + pin.assetUrl, import.meta.url));
    assert.equal(body.length, pin.fileBytes, pin.title);
    assert.equal(validateSplatBuffer(pin.format, body).splatCount, pin.splatCount);
  }
});

test('session lookup binds a binary upload to the wallet and rejects another wallet', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-splats-session-'));
  const origin = 'https://arena.test';
  const owner = '0x' + 'a'.repeat(40);
  const cookie = 'arena_session=' + '1'.repeat(64);
  const digest = createHash('sha256').update('1'.repeat(64)).digest('hex');
  const account = accounts({
    origin,
    postgresFactory: () => ({
      async ready() {}, async close() {}, billing: {},
      personas: { async initialize() {} },
      agentNetwork: { async initialize() {} },
      auth: {
        async userForSession(token, site) {
          assert.equal(site, origin);
          return { id: 'internal-id', address: token === digest ? owner : '0x' + 'b'.repeat(40) };
        },
      },
    }),
  });
  const handler = createSplatsHandler({
    databaseUrl: '', dbPath: join(dir, 'splats.sqlite'), storageDir: join(dir, 'files'),
    resolveUser: account.resolveUser, env: { ARENA_SPLATS_REQUIRE_AUTH: '1' },
  });
  try {
    const headers = { host: 'arena.test', origin, cookie };
    const request = {
      method: 'POST', url: '/api/v1/splats/upload?format=ply&title=Test&lat=1&lon=2',
      body: makeMinimalPly(), headers,
    };
    const up = await invoke(handler, request);
    assert.equal(up.status, 201);
    assert.equal(up.json.item.ownerWallet, owner);
    assert.equal(up.json.editToken, undefined);
    const url = '/api/v1/splats/' + up.json.item.id;
    const other = { ...headers, cookie: 'arena_session=' + '2'.repeat(64) };
    for (const method of ['DELETE', 'PATCH']) {
      assert.equal((await invoke(handler, { method, url, headers: other })).status, 403);
    }
    assert.equal((await invoke(handler, { method: 'DELETE', url, headers })).status, 200);
  } finally {
    await handler.close();
    await account.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
