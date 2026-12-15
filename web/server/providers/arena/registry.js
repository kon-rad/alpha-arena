import { sqliteRegistry } from './registryStore.js';
import { keccak_256 } from '@noble/hashes/sha3';

const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
export const hash = (bytes) =>
  '0x' + Buffer.from(keccak_256(bytes)).toString('hex');
export const signature = (s) => hash(Buffer.from(s));
export const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const addresses = /^0x[0-9a-fA-F]{40}$/;
const txHash = /^0x[0-9a-fA-F]{64}$/;
const registered = signature('Registered(uint256,string,address)');
function encodedString(s) {
  const bytes = Buffer.from(s, 'utf8');
  return (
    word(32) +
    word(bytes.length) +
    bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0')
  );
}
export function readManifest() {
  let m;
  try {
    m = JSON.parse(process.env.ARENA_REGISTRY_MANIFEST || 'null');
  } catch {}
  if (
    !m ||
    ![295, 296].includes(m.chainId) ||
    !addresses.test(m.identityRegistry) ||
    /^0x0+$/.test(m.identityRegistry) ||
    !txHash.test(m.codeHash)
  )
    return null;
  try {
    if (!['https:', 'http:'].includes(new URL(m.rpcUrl).protocol)) return null;
  } catch {
    return null;
  }
  return m;
}
export function registryConfig() {
  const m = readManifest();
  return m
    ? {
        available: true,
        chainId: m.chainId,
        identityRegistry: m.identityRegistry,
        codeHash: m.codeHash,
        ...(m.identityImplementation
          ? { identityImplementation: m.identityImplementation }
          : {}),
        network: m.chainId === 295 ? 'Hedera mainnet' : 'Hedera testnet',
      }
    : { available: false };
}
export async function rpc(m, method, params) {
  try {
    const response = await fetch(m.rpcUrl, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Error();
    const data = await response.json();
    if (data.error || !Object.hasOwn(data, 'result')) throw Error();
    return data.result;
  } catch {
    fail(503, 'Registry node unavailable');
  }
}
export async function verifyImplementation(m, address, pin) {
  if (pin === undefined) return;
  const slot = await rpc(m, 'eth_getStorageAt', [
    address,
    '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
    'latest',
  ]);
  if (!/^0x[0-9a-f]{64}$/i.test(slot) || !pin || typeof pin !== 'object')
    fail(503, 'Invalid registry implementation pin');
  if (BigInt(slot) === 0n && !pin.address && !pin.codeHash) return;
  if (
    !addresses.test(pin.address) ||
    !txHash.test(pin.codeHash) ||
    ('0x' + slot.slice(-40)).toLowerCase() !== pin.address.toLowerCase()
  )
    fail(503, 'Registry proxy implementation changed');
  const code = await rpc(m, 'eth_getCode', [pin.address, 'latest']);
  if (
    !/^0x(?:[a-f0-9]{2})+$/i.test(code) ||
    hash(Buffer.from(code.slice(2), 'hex')) !== pin.codeHash.toLowerCase()
  )
    fail(503, 'Registry implementation bytecode mismatch');
}
export async function verifyDeployment(m) {
  const chain = await rpc(m, 'eth_chainId', []);
  if (Number(chain) !== m.chainId) fail(503, 'Registry network mismatch');
  const code = await rpc(m, 'eth_getCode', [m.identityRegistry, 'latest']);
  if (
    !/^0x(?:[a-f0-9]{2})+$/i.test(code) ||
    hash(Buffer.from(code.slice(2), 'hex')) !== m.codeHash.toLowerCase()
  )
    fail(503, 'Registry bytecode mismatch');
  await verifyImplementation(m, m.identityRegistry, m.identityImplementation);
}
function details(body, hostedUri) {
  const metadata = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: body.name,
    description: body.description,
    services: [],
    active: false,
    x402Support: false,
    ...(body.avatar ? { image: body.avatar } : {}),
  };
  const uri =
    hostedUri ||
    'data:application/json;base64,' +
      Buffer.from(JSON.stringify(metadata)).toString('base64');
  return {
    uri,
    data: signature('register(string)').slice(0, 10) + encodedString(uri),
  };
}
export async function launchCharacter({
  db,
  user,
  req,
  path,
  payload,
  send,
  origin,
  registryStore,
}) {
  const match = /^me\/agents\/([\w-]+)\/launch(?:\/(receipt))?$/.exec(path);
  if (!match) return false;
  const [, id, receiptRoute] = match;
  const store = registryStore ?? sqliteRegistry(db);
  const draft = await store.draft(id, user.id);
  if (!draft) fail(404, 'Draft not found');
  const published = await store.published(id);
  if (published) {
    send(200, {
      status: 'registered',
      registry: JSON.parse(published.registry),
    });
    return true;
  }
  const m = readManifest();
  const launch = await store.launch(id, user.id);
  if (req.method === 'GET' && !receiptRoute) {
    send(200, {
      ...registryConfig(),
      status: launch?.tx_hash ? 'pending' : 'draft',
      txHash: launch?.tx_hash,
    });
    return true;
  }
  if (req.method !== 'POST') fail(405, 'Method unavailable');
  if (!m) fail(503, 'A verified registry deployment has not been configured');
  const fingerprint =
    m.chainId +
    ':' +
    m.identityRegistry.toLowerCase() +
    ':' +
    m.codeHash.toLowerCase();
  const input = await payload(req);
  await verifyDeployment(m);
  if (!receiptRoute) {
    if (input.revision !== draft.revision)
      fail(409, 'Save or reload this draft first');
    if (launch?.tx_hash) fail(409, 'Check your pending registration first');
    const snapshot = draft.body;
    const hostedUri = origin?.startsWith('https://')
      ? new URL('/api/v1/agents/' + id + '/registration', origin).href
      : null;
    await store.prepareLaunch(
      id,
      user.id,
      draft.revision,
      snapshot,
      fingerprint,
      hostedUri,
    );
    const { data } = details(JSON.parse(snapshot), hostedUri);
    send(200, {
      status: 'prepared',
      transaction: {
        from: user.address,
        to: m.identityRegistry,
        data,
        value: '0x0',
        chainId: '0x' + m.chainId.toString(16),
      },
    });
    return true;
  }
  if (!launch || launch.deployment !== fingerprint)
    fail(409, 'Registration preparation does not match this deployment');
  if (typeof input.txHash !== 'string' || !txHash.test(input.txHash))
    fail(400, 'Invalid transaction hash');
  const tx = input.txHash.toLowerCase();
  const [transaction, receipt] = await Promise.all([
    rpc(m, 'eth_getTransactionByHash', [tx]),
    rpc(m, 'eth_getTransactionReceipt', [tx]),
  ]);
  const { uri, data } = details(
    JSON.parse(launch.snapshot),
    launch.metadata_uri,
  );
  if (
    transaction &&
    (transaction.hash?.toLowerCase() !== tx ||
      transaction.from?.toLowerCase() !== user.address ||
      transaction.to?.toLowerCase() !== m.identityRegistry.toLowerCase() ||
      transaction.input?.toLowerCase() !== data ||
      BigInt(transaction.value) !== 0n)
  )
    fail(409, 'Transaction does not match the requested registration');
  if (!receipt || !transaction) {
    // A wallet can supply a hash before the node sees the transaction.
    // Only persist a pending hash once its calldata and sender match the intent.
    if (transaction)
      await store.pendingLaunch(tx, id, launch.revision, fingerprint);
    send(202, { status: 'pending', txHash: tx });
    return true;
  }
  if (receipt.status !== '0x1') {
    await store.failedLaunch(id, tx);
    fail(409, 'Registry transaction failed');
  }
  if (
    receipt.transactionHash?.toLowerCase() !== tx ||
    receipt.from?.toLowerCase() !== user.address ||
    receipt.to?.toLowerCase() !== m.identityRegistry.toLowerCase()
  )
    fail(409, 'Receipt mismatch');
  const log = receipt.logs?.find(
    (l) =>
      !l.removed &&
      l.address?.toLowerCase() === m.identityRegistry.toLowerCase() &&
      l.topics?.length === 3 &&
      l.topics[0]?.toLowerCase() === registered &&
      txHash.test(l.topics[1]) &&
      l.topics[2]?.toLowerCase() ===
        '0x' + user.address.slice(2).padStart(64, '0') &&
      l.data?.toLowerCase() === '0x' + encodedString(uri),
  );
  if (!log) fail(409, 'Verified registration event missing');
  const token = log.topics[1].slice(2);
  const owner = await rpc(m, 'eth_call', [
    {
      to: m.identityRegistry,
      data: signature('ownerOf(uint256)').slice(0, 10) + token,
    },
    'latest',
  ]);
  const storedUri = await rpc(m, 'eth_call', [
    {
      to: m.identityRegistry,
      data: signature('tokenURI(uint256)').slice(0, 10) + token,
    },
    'latest',
  ]);
  if (
    owner?.toLowerCase() !== '0x' + user.address.slice(2).padStart(64, '0') ||
    storedUri?.toLowerCase() !== '0x' + encodedString(uri)
  )
    fail(409, 'Registry identity read-back mismatch');
  const registry = {
    chainId: m.chainId,
    address: m.identityRegistry,
    agentId: BigInt('0x' + token).toString(),
    txHash: tx,
    verifiedAt: new Date().toISOString(),
  };
  await store.publish(
    id,
    user.id,
    user.address,
    launch.snapshot,
    JSON.stringify(registry),
    tx,
  );
  send(200, { status: 'registered', registry });
  return true;
}

// Check transfer-sensitive ERC-721 ownership immediately before pricing or collecting a call payment.
export async function assertCurrentSplitOwner(persona, splitterOwner) {
  if (persona?.owner?.kind === 'platform') return;
  const registry = persona?.registry,
    m = readManifest();
  if (
    !m ||
    !registry ||
    registry.chainId !== m.chainId ||
    registry.address?.toLowerCase() !== m.identityRegistry.toLowerCase() ||
    !addresses.test(splitterOwner) ||
    !/^\d{1,78}$/.test(registry.agentId) ||
    BigInt(registry.agentId) >= 2n ** 256n
  )
    fail(503, 'Character payout registry unavailable');
  await verifyDeployment(m);
  const owner = await rpc(m, 'eth_call', [
    {
      to: m.identityRegistry,
      data: signature('ownerOf(uint256)').slice(0, 10) + word(registry.agentId),
    },
    'latest',
  ]);
  if (
    owner?.toLowerCase() !==
    '0x' + splitterOwner.toLowerCase().slice(2).padStart(64, '0')
  )
    fail(
      409,
      'Character ownership changed. A new verified split receiver is required.',
    );
}
