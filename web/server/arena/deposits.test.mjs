import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, topic } from './deposits.js';
import { BASE_NETWORKS } from '../providers/arena/marketplaceCatalog.js';
const vault = '0x' + 'ab'.repeat(20),
  treasury = '0x' + 'cd'.repeat(20),
  payer = '0x' + 'ef'.repeat(20);
const word = (n) => n.toString(16).padStart(64, '0');
const log = {
  address: vault,
  topics: [topic, '0x' + word(BigInt(payer))],
  data: '0x' + word(123n) + word(456n),
  transactionHash: '0x' + '12'.repeat(32),
  blockNumber: '0x12',
  logIndex: '0x2',
  removed: false,
};
function fixture(change = {}) {
  const calls = [];
  const options = {
    vault,
    treasury,
    from: 15,
    owner: async (address) => (address === payer ? 'alice' : null),
    confirm: async (...args) => calls.push(args),
    rpc: async (method, params) => {
      if (method === 'eth_chainId') return '0x14a34';
      if (method === 'eth_getBlockByNumber') {
        assert.equal(params[0], 'finalized');
        return { number: '0x15' };
      }
      if (method === 'eth_call')
        return (
          '0x' +
          word(
            BigInt(
              params[0].data ===
                '0x' +
                  Buffer.from(keccak_256('usdc()')).toString('hex').slice(0, 8)
                ? BASE_NETWORKS[84532].usdcAddress
                : treasury,
            ),
          )
        );
      assert.equal(method, 'eth_getLogs');
      assert.deepEqual(params, [
        { address: vault, topics: [topic], fromBlock: '0xf', toBlock: '0x15' },
      ]);
      return [{ ...log, ...change }];
    },
  };
  return { calls, options };
}
import { keccak_256 } from '@noble/hashes/sha3';
test('finalized deposit maps payer to account and reuses the ledger idempotency key', async () => {
  const { options, calls } = fixture();
  assert.equal(await reconcile(options), 22);
  await reconcile(options);
  assert.deepEqual(calls[0], [
    'alice',
    {
      chainId: 84532,
      transferId: log.transactionHash + ':2',
      txHash: log.transactionHash,
      payer,
      amountMicros: 123,
    },
  ]);
  assert.deepEqual(calls[1], calls[0]);
});
test('reject invalid deposits and wrong networks before crediting', async () => {
  for (const patch of [
    { removed: true },
    { address: treasury },
    { blockNumber: '0x16' },
    { topics: [] },
    { data: '0x' + word(0n) + word(1n) },
    { data: '0x' + word(2n ** 60n) + word(2n ** 60n) },
  ]) {
    const { options, calls } = fixture(patch);
    await assert.rejects(reconcile(options));
    assert.equal(calls.length, 0);
  }
  for (const patch of [{ rpc: async () => '0x1' }, { treasury: payer }]) {
    const { options, calls } = fixture();
    await assert.rejects(reconcile({ ...options, ...patch }));
    assert.equal(calls.length, 0);
  }
});

test('defer an unregistered payer without blocking later deposits', async () => {
  const { options, calls } = fixture();
  const deferred = [];
  const rpc = options.rpc;
  options.rpc = async (method, params) =>
    method === 'eth_getLogs'
      ? [{ ...log, topics: [topic, '0x' + word(BigInt(treasury))] }, log]
      : rpc(method, params);
  assert.equal(
    await reconcile({ ...options, defer: (block) => deferred.push(block) }),
    22,
  );
  assert.deepEqual(deferred, [18]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'alice');
});
