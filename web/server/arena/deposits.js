import { keccak_256 } from '@noble/hashes/sha3';
import { BASE_NETWORKS } from '../providers/arena/marketplaceCatalog.js';

const signature = (text) =>
  '0x' + Buffer.from(keccak_256(text)).toString('hex');
export const topic = signature('CreditsDeposited(address,uint256,uint256)');
const hex = (n) => '0x' + n.toString(16);
function quantity(value) {
  if (
    !/^0x(0|[1-9a-f][0-9a-f]*)$/i.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    throw Error('Invalid RPC quantity');
  return Number(value);
}

// Process one bounded finalized range. On failure replay from the same block.
// confirmTopup serializes repeats by (chain_id, transfer_id) in PostgreSQL.
export async function reconcile({
  rpc,
  vault,
  treasury,
  from,
  owner,
  confirm,
  defer,
}) {
  if (
    !Number.isSafeInteger(from) ||
    from < 1 ||
    ![vault, treasury].every(
      (a) => /^0x[0-9a-f]{40}$/i.test(a) && BigInt(a) !== 0n,
    )
  )
    throw Error('Invalid deployment');
  if (quantity(await rpc('eth_chainId', [])) !== 84532)
    throw Error('Wrong chain');
  const last = quantity(
    (await rpc('eth_getBlockByNumber', ['finalized', false])).number,
  );
  if (from > last) return from;
  const to = Math.min(last, from + 999);
  for (const [getter, expected] of [
    ['usdc()', BASE_NETWORKS[84532].usdcAddress],
    ['treasury()', treasury],
  ]) {
    const result = await rpc('eth_call', [
      { to: vault, data: signature(getter).slice(0, 10) },
      hex(to),
    ]);
    if (
      result?.toLowerCase() !==
      '0x' + '0'.repeat(24) + expected.slice(2).toLowerCase()
    )
      throw Error('Vault configuration mismatch');
  }
  const logs = await rpc('eth_getLogs', [
    { address: vault, topics: [topic], fromBlock: hex(from), toBlock: hex(to) },
  ]);
  if (!Array.isArray(logs)) throw Error('Invalid logs');
  for (const log of logs) {
    const block = quantity(log.blockNumber);
    if (
      block < from ||
      block > to ||
      log.removed !== false ||
      log.address.toLowerCase() !== vault.toLowerCase() ||
      log.topics.length !== 2 ||
      log.topics[0] !== topic ||
      !/^0x0{24}[a-f0-9]{40}$/i.test(log.topics[1]) ||
      !/^0x[0-9a-f]{128}$/i.test(log.data) ||
      !/^0x[0-9a-f]{64}$/i.test(log.transactionHash)
    )
      throw Error('Invalid deposit');
    const payer = '0x' + log.topics[1].slice(-40).toLowerCase();
    const amountMicros = Number(BigInt(log.data.slice(0, 66)));
    if (
      !Number.isSafeInteger(amountMicros) ||
      amountMicros <= 0 ||
      BigInt(amountMicros) > BigInt('0x' + log.data.slice(66))
    )
      throw Error('Invalid amount');
    const id = await owner(payer);
    if (!id) {
      defer(block);
      continue;
    }
    const txHash = log.transactionHash.toLowerCase();
    await confirm(id, {
      chainId: 84532,
      transferId: txHash + ':' + quantity(log.logIndex),
      txHash,
      payer,
      amountMicros,
    });
  }
  return to + 1;
}
