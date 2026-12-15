import assert from 'node:assert/strict';
import test from 'node:test';
import { payoutReader } from './payouts.js';
import { hash, signature, word } from './registry.js';
const addr = (n) => '0x' + n.repeat(40),
  h = (n) => '0x' + n.repeat(64);
const selector = (s) => signature(s).slice(0, 10),
  tokenId = '0.0.429274',
  code = '0x6301',
  target = addr('a'),
  reserve = addr('1'),
  treasury = addr('2'),
  txHash = h('3'),
  block = h('4'),
  account = addr('5');
const input = {
  personaId: 'mira',
  chainId: 296,
  tokenId,
  payTo: '0.0.1001',
  evmAddress: target,
  codeHash: hash(Buffer.from(code.slice(2), 'hex')),
  reserve,
  owner: reserve,
  treasury,
};
function fixture() {
  const env = {
    ARENA_CALL_RPC_URL: 'https://example.com/',
    ARENA_CALL_NETWORK: 'hedera:testnet',
    ARENA_CALL_SPLITS_JSON: JSON.stringify([input]),
  };
  let network = '0x128',
    bytecode = code,
    sender = account,
    actualTarget = target,
    after = false;
  const receipt = {
    blockNumber: '0x12',
    blockHash: block,
    transactionHash: txHash,
    from: account,
    to: target,
    status: '0x1',
    logs: [],
  };
  let tx = null;
  const call = async (_, method, params) => {
    if (method === 'eth_chainId') return network;
    if (method === 'eth_getCode') return bytecode;
    if (method === 'eth_getBlockByNumber')
      return { number: '0x12', hash: block };
    if (method === 'eth_getTransactionByHash') return tx;
    if (method === 'eth_getTransactionReceipt')
      return tx ? { ...receipt, from: sender } : null;
    if (method === 'eth_call') {
      const data = params[0].data;
      assert.equal(params[0].to, target);
      assert.equal(params[1], '0x12');
      const expected = {
        'personaKey()': signature('mira'),
        'token()': word(429274),
        'treasury()': word(treasury),
        'owner()': word(reserve),
        'reserve()': word(reserve),
        'totalReleased()': word(after ? 100 : 0),
        'received()': word(100),
      };
      for (const [k, v] of Object.entries(expected))
        if (data === selector(k)) return v.startsWith('0x') ? v : '0x' + v;
      for (const [who, amount] of [
        [reserve, 80],
        [treasury, 20],
      ]) {
        if (data === selector('released(address)') + word(who))
          return '0x' + word(after ? amount : 0);
        if (data === selector('releasable(address)') + word(who))
          return '0x' + word(after ? 0 : amount);
      }
    }
    throw Error(method);
  };
  const reader = payoutReader({ env, call, verifyOwner: async () => {} });
  return {
    read: (hash) => reader.read({ id: 'mira' }, hash),
    changeNetwork() {
      network = '0x127';
    },
    changeCode() {
      bytecode = '0xdead';
    },
    spoof() {
      sender = addr('6');
    },
    wrongTarget() {
      tx.to = addr('c');
    },
    confirm() {
      after = true;
      tx = {
        hash: txHash,
        from: account,
        to: actualTarget,
        input: selector('release()'),
        value: '0x0',
      };
      receipt.logs = [
        {
          address: target,
          topics: [
            signature('Released(address,uint256,uint256)'),
            '0x' + word(reserve),
          ],
          data: '0x' + word(80) + word(80),
        },
        {
          address: target,
          topics: [
            signature('Released(address,uint256,uint256)'),
            '0x' + word(treasury),
          ],
          data: '0x' + word(20) + word(20),
        },
      ];
    },
  };
}
test('verified split aggregates overlapping shares and separates current balances from individual transaction receipts', async () => {
  const f = fixture();
  let data = await f.read();
  assert.equal(data.gross, '100');
  assert.equal(data.released, '0');
  assert.equal(data.pending, '100');
  assert.deepEqual(data.recipients[0], {
    roles: ['reserve', 'owner'],
    wallet: reserve,
    percent: 80,
    pending: '80',
    released: '0',
  });
  assert.equal((await f.read(txHash)).receipt.status, 'pending');
  f.confirm();
  data = await f.read(txHash);
  assert.equal(data.receipt.distributed, '100');
  assert.equal(data.receipt.status, 'confirmed');
  assert.equal(data.pending, '0');
  assert.equal(data.released, '100');
  f.spoof();
  await assert.rejects(f.read(txHash), /Invalid release receipt/);
  f.wrongTarget();
  await assert.rejects(f.read(txHash), /does not call/);
});
test('incorrect network or changed split code suppresses release data', async () => {
  const a = fixture();
  a.changeNetwork();
  await assert.rejects(a.read(), /network or block mismatch/);
  const b = fixture();
  b.changeCode();
  await assert.rejects(b.read(), /runtime changed/);
});
