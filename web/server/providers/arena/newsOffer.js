import { randomUUID } from 'node:crypto';
import { sqliteNewsOffers } from './newsOfferStore.js';
import { readResponseJsonCapped } from '../common/http.js';

const network = 'hedera:testnet';
const asset = '0.0.429274';
export const demoStreams = Object.freeze({
  worldnewsapi: Object.freeze({ id: 'worldnewsapi', name: 'World News API', agentId: 'atlas', agentName: 'Dr. Vance', recipientAddress: '0x262ecEe488cEa78AD61f6F7ea3918cdeE330beae' }),
});
const mirror = 'https://testnet.mirrornode.hedera.com';
const accountId = /^0\.0\.[1-9]\d{0,14}$/;
const fail = (status, message) => { throw Object.assign(Error(message), { status }); };

export function createNewsOffer({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  async function read(url) {
    const signal = AbortSignal.timeout(15000);
    let response;
    try { response = await fetchImpl(url, { signal, redirect: 'error' }); }
    catch { fail(503, 'Testnet payment service unavailable'); }
    if (!response.ok) fail(503, 'Testnet payment service unavailable');
    try { return await readResponseJsonCapped(response, 384 * 1024, signal); }
    catch { fail(503, 'Invalid testnet payment service response'); }
  }
  return async function offer({ db, store = sqliteNewsOffers(db), user, requestId, origin, streamId = 'worldnewsapi' }) {
    const stream = demoStreams[streamId];
    if (!stream || !Object.hasOwn(demoStreams, streamId)) fail(404, 'Data stream not found');
    const { recipientAddress } = stream;
    if (!user) fail(401, 'Wallet sign in required');
    if (user.chainId !== '0x128') fail(400, 'Sign in on Hedera testnet');
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(requestId || '')) fail(400, 'Request ID required');
    if (env.ARENA_NEWS_DEMO_ENABLED !== 'true') fail(503, 'News testnet checkout is disabled');
    const amount = Number(env.ARENA_NEWS_DEMO_PRICE_MICROS || 1000000);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000) fail(503, 'Invalid demo price');
    let facilitator;
    try { facilitator = new URL(env.ARENA_NEWS_DEMO_FACILITATOR || 'https://www.x402.org/facilitator'); } catch { fail(503, 'Invalid facilitator'); }
    if (facilitator.protocol !== 'https:' || facilitator.username || facilitator.password || facilitator.search || facilitator.hash) fail(503, 'Invalid facilitator');
    if (await store.pending(user.id, streamId)) fail(409, 'A previous payment is pending');
    const existing = await store.find(user.id, streamId, requestId);
    if (existing) {
      if (existing.state !== 'offered') fail(409, 'Payment already submitted');
      return format(existing, stream);
    }
    const [payer, recipient, supported] = await Promise.all([
      read(mirror + '/api/v1/accounts/' + encodeURIComponent(user.address)),
      read(mirror + '/api/v1/accounts/' + recipientAddress),
      read(facilitator.href.replace(/\/$/, '') + '/supported'),
    ]);
    if (payer.deleted || !accountId.test(payer.account) || payer.evm_address?.toLowerCase() !== user.address.toLowerCase()) fail(403, 'Signed-in wallet is not a Hedera testnet account');
    if (recipient.deleted || !accountId.test(recipient.account) || recipient.evm_address?.toLowerCase() !== recipientAddress.toLowerCase()) fail(503, 'Recipient testnet account unavailable');
    const kind = supported.kinds?.find(k => k.x402Version === 2 && k.scheme === 'exact' && k.network === network && accountId.test(k.extra?.feePayer) && (!k.extra.assetTransferMethods || k.extra.assetTransferMethods.includes('cryptoTransfer')));
    if (!kind) fail(503, 'Facilitator does not support Hedera testnet');
    if ([recipient.account, kind.extra.feePayer].includes(payer.account)) fail(400, 'Buyer must be different from recipient and facilitator');
    const id = randomUUID();
    const resource = { url: new URL('/api/v1/me/data-streams/' + encodeURIComponent(streamId) + '/purchase', origin).href, description: stream.name + ' demo access', mimeType: 'application/json' };
    const requirements = { scheme: 'exact', network, asset, amount: String(amount), payTo: recipient.account, maxTimeoutSeconds: 120, extra: { feePayer: kind.extra.feePayer } };
    const row = await store.create({ id, owner: user.id, source: streamId, requestId, network, payer: payer.account, recipient: recipient.account, asset, amount, resource: JSON.stringify(resource), requirements: JSON.stringify(requirements), createdAt: now() });
    if (!row || row.state !== 'offered') fail(409, 'Payment already submitted');
    return format(row, stream);
  };
}
function format(row, stream) {
  return { stream: { id: stream.id, name: stream.name, agentId: stream.agentId, agentName: stream.agentName }, x402Version: 2, resource: JSON.parse(row.resource), accepts: [JSON.parse(row.requirements)], buyer: row.payer, nodeAccountId: '0.0.3', memo: 'AA-news:' + row.id, paymentId: row.id, status: row.state, checkoutAvailable: false };
}
