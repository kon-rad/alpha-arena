import assert from 'node:assert/strict';
import test from 'node:test';
import { assertCurrentSplitOwner, hash } from './registry.js';
test('token transfers and registry proxy upgrades invalidate creator payout authorization', async (t) => {
  const previous = process.env.ARENA_REGISTRY_MANIFEST;
  t.after(() => {
    if (previous === undefined) delete process.env.ARENA_REGISTRY_MANIFEST;
    else process.env.ARENA_REGISTRY_MANIFEST = previous;
  });
  const registry = '0x' + '12'.repeat(20),
    impl = '0x' + '13'.repeat(20),
    owner = '0x' + 'ab'.repeat(20),
    code = '0x23';
  const codeHash = hash(Buffer.from('23', 'hex'));
  process.env.ARENA_REGISTRY_MANIFEST = JSON.stringify({
    chainId: 296,
    rpcUrl: 'http://localhost:1234',
    identityRegistry: registry,
    codeHash,
    identityImplementation: { address: impl, codeHash },
  });
  const persona = {
    owner: { kind: 'creator' },
    registry: { chainId: 296, address: registry, agentId: '123' },
  };
  let chainOwner = owner,
    slot = impl;
  const abiAddress = (v) => '0x' + v.slice(2).padStart(64, '0');
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { method } = JSON.parse(options.body);
    return Response.json({
      result: {
        eth_getStorageAt: abiAddress(slot),
        eth_call: abiAddress(chainOwner),
        eth_chainId: '0x128',
        eth_getCode: code,
      }[method],
    });
  });
  await assertCurrentSplitOwner(persona, owner);
  chainOwner = impl;
  await assert.rejects(
    () => assertCurrentSplitOwner(persona, owner),
    /ownership changed/,
  );
  slot = registry;
  await assert.rejects(
    () => assertCurrentSplitOwner(persona, impl),
    /implementation changed/,
  );
  await assertCurrentSplitOwner({ owner: { kind: 'platform' } }, owner);
});
