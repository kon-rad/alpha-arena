import { sqliteRegistry } from './registryStore.js';
import { randomUUID } from 'node:crypto';
import {
  hash,
  signature,
  word,
  readManifest,
  rpc,
  verifyDeployment,
  verifyImplementation,
} from './registry.js';

const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const tag = 'callQuality',
  scale = 'stars-1-5';
const feedbackEvent = signature(
  'NewFeedback(uint256,address,uint64,int128,uint8,string,string,string,string,string,bytes32)',
);
const selector = (name) => signature(name).slice(0, 10);
const addressWord = (value) => value.toLowerCase().slice(2).padStart(64, '0');
// Dynamic fields are strings. Static fields are passed as their 32-byte words.
function tuple(fields) {
  let head = '',
    tail = '';
  for (const field of fields) {
    if (typeof field === 'string') {
      head += field;
      continue;
    }
    head += word(fields.length * 32 + tail.length / 2);
    const data = Buffer.from(field.text);
    tail +=
      word(data.length) +
      data.toString('hex').padEnd(64 * Math.ceil(data.length / 32), '0');
  }
  return head + tail;
}
function feedbackFields(row) {
  const bytes = Buffer.from(
    JSON.stringify({
      type: 'AlphaArena call rating',
      scale: 5,
      value: row.stars,
      nonce: row.nonce,
    }),
  );
  return [
    word(row.stars),
    word(0),
    { text: tag },
    { text: scale },
    { text: '' },
    { text: 'data:application/json;base64,' + bytes.toString('base64') },
    hash(bytes).slice(2),
  ];
}
function config(identity) {
  const m = readManifest();
  if (
    !identity ||
    !m ||
    identity.chainId !== m.chainId ||
    identity.address.toLowerCase() !== m.identityRegistry.toLowerCase() ||
    !/^0x[\da-f]{40}$/i.test(m.reputationRegistry) ||
    /^0x0+$/i.test(m.reputationRegistry) ||
    !/^0x[\da-f]{64}$/i.test(m.reputationCodeHash)
  )
    return null;
  return m;
}
async function checkReputation(m) {
  await verifyDeployment(m);
  const [code, identity] = await Promise.all([
    rpc(m, 'eth_getCode', [m.reputationRegistry, 'latest']),
    rpc(m, 'eth_call', [
      { to: m.reputationRegistry, data: selector('getIdentityRegistry()') },
      'latest',
    ]),
  ]);
  if (
    !/^0x(?:[\da-f]{2})+$/i.test(code) ||
    hash(Buffer.from(code.slice(2), 'hex')) !==
      m.reputationCodeHash.toLowerCase() ||
    identity?.toLowerCase() !== '0x' + addressWord(m.identityRegistry)
  )
    fail(503, 'Reputation deployment mismatch');
  await verifyImplementation(
    m,
    m.reputationRegistry,
    m.reputationImplementation,
  );
}
export async function reviewCall({
  db,
  user,
  req,
  path,
  payload,
  send,
  registryStore,
}) {
  const match = /^me\/calls\/([\w-]+)\/review(?:\/(receipt))?$/.exec(path);
  if (!match) return false;
  if (!user) fail(401, 'Sign in required');
  const [, id, confirm] = match;
  const store = registryStore ?? sqliteRegistry(db);
  const call = await store.reviewCall(id, user.id);
  if (!call) fail(404, 'Call not found');
  const identity = call.registry && JSON.parse(call.registry);
  const m = config(identity);
  const available = Boolean(m && call.status === 'completed');
  const getReview = () => store.review(id);
  const present = async () => {
    const current = await getReview();
    return {
      available,
      chainId: m?.chainId,
      stars: current?.stars,
      txHash: current?.tx_hash,
      status: current?.revoked
        ? 'revoked'
        : current?.verified_at
          ? 'verified'
          : current?.tx_hash
            ? 'pending'
            : 'unrated',
    };
  };
  if (req.method === 'GET' && !confirm) {
    send(200, await present());
    return true;
  }
  if (req.method !== 'POST') fail(405, 'Method unavailable');
  if (!available) fail(409, 'This call is ineligible for a registry review');
  const input = await payload(req);
  await checkReputation(m);
  const deployment = [
    m.chainId,
    m.identityRegistry,
    m.reputationRegistry,
    m.reputationCodeHash,
  ]
    .join(':')
    .toLowerCase();
  const row = await getReview();
  if (!confirm) {
    if (!Number.isInteger(input.stars) || input.stars < 1 || input.stars > 5)
      fail(400, 'Select a rating from 1 to 5');
    if (row?.tx_hash) fail(409, 'Check the existing review transaction');
    const owner = await rpc(m, 'eth_call', [
      {
        to: m.identityRegistry,
        data: selector('ownerOf(uint256)') + word(identity.agentId),
      },
      'latest',
    ]);
    if (owner === '0x' + addressWord(user.address))
      fail(409, 'An owner cannot rate their character');
    await store.prepareReview(
      id,
      call.persona,
      randomUUID(),
      input.stars,
      deployment,
    );
    const data =
      selector(
        'giveFeedback(uint256,int128,uint8,string,string,string,string,bytes32)',
      ) + tuple([word(identity.agentId), ...feedbackFields(await getReview())]);
    send(200, {
      transaction: {
        from: user.address,
        to: m.reputationRegistry,
        value: '0x0',
        chainId: '0x' + m.chainId.toString(16),
        data,
      },
    });
    return true;
  }
  if (!row || row.deployment !== deployment)
    fail(409, 'Prepare this rating first');
  if (!/^0x[\da-f]{64}$/i.test(input.txHash))
    fail(400, 'Invalid transaction hash');
  const tx = input.txHash.toLowerCase();
  if (row.verified_at && row.tx_hash !== tx)
    fail(409, 'This call already has a confirmed review');
  const [transaction, receipt] = await Promise.all([
    rpc(m, 'eth_getTransactionByHash', [tx]),
    rpc(m, 'eth_getTransactionReceipt', [tx]),
  ]);
  const fields = feedbackFields(row);
  const data =
    selector(
      'giveFeedback(uint256,int128,uint8,string,string,string,string,bytes32)',
    ) + tuple([word(identity.agentId), ...fields]);
  if (
    !transaction ||
    transaction.hash?.toLowerCase() !== tx ||
    transaction.from?.toLowerCase() !== user.address ||
    transaction.to?.toLowerCase() !== m.reputationRegistry.toLowerCase() ||
    transaction.input?.toLowerCase() !== data ||
    BigInt(transaction.value) !== 0n
  ) {
    if (!transaction && !receipt) {
      send(202, { ...(await present()), status: 'pending', txHash: tx });
      return true;
    }
    fail(409, 'Transaction does not match this review');
  }
  if (!receipt) {
    await store.pendingReview(tx, id);
    send(202, await present());
    return true;
  }
  if (receipt.status !== '0x1') {
    await store.failedReview(id, tx);
    fail(409, 'Review transaction failed');
  }
  if (
    receipt.transactionHash?.toLowerCase() !== tx ||
    receipt.from?.toLowerCase() !== user.address ||
    receipt.to?.toLowerCase() !== m.reputationRegistry.toLowerCase()
  )
    fail(409, 'Receipt mismatch');
  const log = receipt.logs?.find(
    (l) =>
      !l.removed &&
      l.address?.toLowerCase() === m.reputationRegistry.toLowerCase() &&
      l.topics?.length === 4 &&
      l.topics[0]?.toLowerCase() === feedbackEvent &&
      l.topics[1]?.toLowerCase() === '0x' + word(identity.agentId) &&
      l.topics[2]?.toLowerCase() === '0x' + addressWord(user.address) &&
      l.topics[3]?.toLowerCase() === signature(tag) &&
      /^0x0{48}[\da-f]{16}/i.test(l.data) &&
      l.data.toLowerCase() ===
        '0x' + tuple([l.data.slice(2, 66).toLowerCase(), ...fields]),
  );
  if (!log) fail(409, 'Verified feedback event missing');
  const index = BigInt('0x' + log.data.slice(2, 66));
  if (index === 0n) fail(409, 'Invalid feedback index');
  const stored = await rpc(m, 'eth_call', [
    {
      to: m.reputationRegistry,
      data:
        selector('readFeedback(uint256,address,uint64)') +
        word(identity.agentId) +
        addressWord(user.address) +
        word(index),
    },
    'latest',
  ]);
  const expected = [word(row.stars), word(0), { text: tag }, { text: scale }];
  const revoked =
    stored?.toLowerCase() === '0x' + tuple([...expected, word(1)]);
  if (
    !revoked &&
    stored?.toLowerCase() !== '0x' + tuple([...expected, word(0)])
  )
    fail(409, 'Feedback read-back mismatch');
  await store.finalizeReview(
    new Date().toISOString(),
    Number(revoked),
    tx,
    index.toString(),
    id,
    row.stars,
    deployment,
  );
  send(200, await present());
  return true;
}
