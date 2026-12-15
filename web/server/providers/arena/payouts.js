import { splitSettings } from './callBilling.js';
import {
  hash,
  word,
  signature,
  rpc,
  assertCurrentSplitOwner,
  readManifest,
} from './registry.js';

const bytes32 = /^0x[0-9a-f]{64}$/i,
  address = /^0x[0-9a-f]{40}$/i,
  quantity = /^0x[0-9a-f]{1,64}$/i;
const select = (s) => signature(s).slice(0, 10);
const release = select('release()'),
  releasedEvent = signature('Released(address,uint256,uint256)');
const insist = (ok, message, status = 503) => {
  if (!ok) throw Object.assign(Error(message), { status });
};
const lowercase = (s) => (typeof s === 'string' ? s.toLowerCase() : '');

export function payoutReader({
  env = process.env,
  call = rpc,
  verifyOwner = assertCurrentSplitOwner,
} = {}) {
  const settings = splitSettings(env);
  const manifest = readManifest();
  const rpcUrl =
    env.ARENA_CALL_RPC_URL ||
    (manifest?.chainId === settings?.chainId && manifest?.rpcUrl);
  function has(id) {
    return Boolean(settings?.splits.has(id));
  }
  async function read(persona, txHash) {
    const split = settings?.splits.get(persona.id);
    insist(split, 'No split receiver for this character', 404);
    let url;
    try {
      url = new URL(rpcUrl);
    } catch {}
    insist(
      url &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) &&
        !url.username &&
        !url.password &&
        !url.hash,
      'Payout RPC is unavailable',
    );
    if (txHash) insist(bytes32.test(txHash), 'Invalid transaction hash', 400);
    const query = (method, params) =>
      call({ rpcUrl: url.href }, method, params);
    const [network, head] = await Promise.all([
      query('eth_chainId', []),
      query('eth_getBlockByNumber', ['latest', false]),
      verifyOwner(persona, split.owner),
    ]);
    insist(
      Number(network) === settings.chainId &&
        quantity.test(head?.number) &&
        bytes32.test(head?.hash),
      'Payout network or block mismatch',
    );
    const block = head.number,
      to = split.evmAddress.toLowerCase();
    const get = (sig, arg = '') =>
      query('eth_call', [{ to, data: select(sig) + arg }, block]);
    const num = async (sig, arg) => {
      const n = await get(sig, arg);
      insist(bytes32.test(n), 'Invalid split amount');
      return BigInt(n);
    };
    const values = {
      personaKey: signature(persona.id),
      token: '0x' + word(settings.asset.split('.')[2]),
      reserve: '0x' + word(split.reserve),
      owner: '0x' + word(split.owner),
      treasury: '0x' + word(split.treasury),
    };
    await Promise.all([
      query('eth_getCode', [to, block]).then((code) =>
        insist(
          /^0x(?:[0-9a-f]{2})+$/i.test(code) &&
            hash(Buffer.from(code.slice(2), 'hex')) ===
              split.codeHash.toLowerCase(),
          'Split runtime changed',
        ),
      ),
      ...Object.entries(values).map(async ([key, v]) =>
        insist(
          lowercase(await get(key + '()')) === v.toLowerCase(),
          'Split configuration changed',
        ),
      ),
    ]);
    const parties = new Map();
    for (const [role, percent] of [
      ['reserve', 50],
      ['owner', 30],
      ['treasury', 20],
    ]) {
      const wallet = split[role].toLowerCase();
      const item = parties.get(wallet) || { wallet, roles: [], percent: 0 };
      item.roles.push(role);
      item.percent += percent;
      parties.set(wallet, item);
    }
    const [gross, withdrawn, recipients] = await Promise.all([
      num('received()'),
      num('totalReleased()'),
      Promise.all(
        [...parties.values()].map(async (party) => {
          const arg = word(party.wallet),
            [pending, claimed] = await Promise.all([
              num('releasable(address)', arg),
              num('released(address)', arg),
            ]);
          return {
            ...party,
            pending: pending.toString(),
            released: claimed.toString(),
          };
        }),
      ),
    ]);
    insist(
      recipients.reduce((n, p) => n + BigInt(p.released), 0n) === withdrawn &&
        recipients.reduce((n, p) => n + BigInt(p.pending), withdrawn) === gross,
      'Split balances are inconsistent',
    );
    let receipt;
    if (txHash) {
      const [tx, r] = await Promise.all([
        query('eth_getTransactionByHash', [txHash]),
        query('eth_getTransactionReceipt', [txHash]),
      ]);
      if (tx)
        insist(
          lowercase(tx.hash) === txHash.toLowerCase() &&
            lowercase(tx.to) === to &&
            lowercase(tx.input) === release &&
            quantity.test(tx.value) &&
            BigInt(tx.value) === 0n &&
            address.test(tx.from),
          'Transaction does not call this split',
          409,
        );
      receipt = {
        status: 'pending',
        hash: txHash,
        sender: lowercase(tx?.from) || null,
      };
      if (r) {
        insist(
          tx &&
            bytes32.test(r.blockHash) &&
            quantity.test(r.blockNumber) &&
            lowercase(r.transactionHash) === txHash.toLowerCase() &&
            lowercase(r.from) === lowercase(tx.from) &&
            lowercase(r.to) === to &&
            ['0x0', '0x1'].includes(r.status),
          'Invalid release receipt',
        );
        const blockInfo = await query('eth_getBlockByNumber', [
          r.blockNumber,
          false,
        ]);
        insist(
          lowercase(blockInfo?.hash) === lowercase(r.blockHash) &&
            BigInt(r.blockNumber) <= BigInt(block),
          'Receipt is awaiting canonical confirmation',
          409,
        );
        let distributed = 0n;
        const seen = new Set();
        for (const event of r.logs || []) {
          if (
            lowercase(event.address) !== to ||
            lowercase(event.topics?.[0]) !== releasedEvent
          )
            continue;
          const recipient =
            '0x' + String(event.topics[1]).slice(-40).toLowerCase();
          insist(
            !event.removed &&
              event.topics.length === 2 &&
              lowercase(event.topics[1]) === '0x' + word(recipient) &&
              parties.has(recipient) &&
              !seen.has(recipient) &&
              /^0x[\da-f]{128}$/i.test(event.data),
            'Invalid release event',
          );
          seen.add(recipient);
          const amount = BigInt(event.data.slice(0, 66)),
            lifetime = BigInt('0x' + event.data.slice(66));
          insist(
            amount > 0n &&
              amount <= lifetime &&
              lifetime <=
                BigInt(recipients.find((p) => p.wallet === recipient).released),
            'Release readback mismatch',
          );
          distributed += amount;
        }
        receipt = {
          ...receipt,
          status: r.status === '0x1' ? 'confirmed' : 'reverted',
          distributed: distributed.toString(),
          block: r.blockNumber,
        };
      }
    }
    const final = await query('eth_getBlockByNumber', [block, false]);
    insist(
      lowercase(final?.hash) === lowercase(head.hash),
      'Payout snapshot changed; retry',
    );
    return {
      chainId: settings.chainId,
      network: settings.network,
      asset: settings.asset,
      receiver: to,
      payTo: split.payTo,
      block,
      blockHash: head.hash,
      gross: gross.toString(),
      released: withdrawn.toString(),
      pending: (gross - withdrawn).toString(),
      recipients,
      transaction: { to, data: release, value: '0x0' },
      receipt,
    };
  }
  return { has, read };
}
