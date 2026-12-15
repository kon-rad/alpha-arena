import {
  buildCallTransfer,
  signEnvelope,
  decodeCallTransfer,
  toBase64,
} from './hederaTransfer.js';

const method = 'hedera_signTransaction';
const usdcAsset = {
  'hedera:testnet': '0.0.429274',
  'hedera:mainnet': '0.0.456858',
};
const entity = /^0\.0\.[1-9]\d{0,14}$/;
export function validateCallOffer(offer, origin) {
  const r = offer?.accepts?.[0];
  if (
    offer?.x402Version !== 2 ||
    offer.accepts?.length !== 1 ||
    r?.scheme !== 'exact' ||
    !Object.hasOwn(usdcAsset, r.network) ||
    r.asset !== usdcAsset[r.network] ||
    ![
      r.asset,
      r.payTo,
      r.extra?.feePayer,
      offer.buyer,
      offer.nodeAccountId,
    ].every((x) => entity.test(x)) ||
    (r.extra.assetTransferMethod &&
      r.extra.assetTransferMethod !== 'cryptoTransfer') ||
    !/^[1-9]\d{0,12}$/.test(r.amount) ||
    !Number.isSafeInteger(offer.seconds) ||
    offer.seconds < 5 ||
    offer.seconds > 120 ||
    !Number.isInteger(r.maxTimeoutSeconds) ||
    r.maxTimeoutSeconds < 5 ||
    r.maxTimeoutSeconds > 180 ||
    typeof offer.memo !== 'string' ||
    !offer.memo ||
    new TextEncoder().encode(offer.memo).length > 100 ||
    typeof offer.callId !== 'string' ||
    !offer.callId ||
    new URL(offer.resource.url).origin !== origin
  )
    throw Error('Invalid call payment quote');
  return r;
}
let loading, client, activeProject;
async function loadSignClient() {
  if (!loading)
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/walletconnect/sign-client-2.21.1.js';
      script.integrity =
        'sha384-kFd28DFpD43Xi92lgvIyvJQEbyyYZSQYf1iULsM7exrOt7VWy4ESvO2ohwbDG7rS';
      script.onload = () =>
        resolve(window['@walletconnect/sign-client'].SignClient);
      script.onerror = () => {
        loading = undefined;
        reject(Error('WalletConnect unavailable'));
      };
      document.head.appendChild(script);
    });
  return loading;
}
function cancellable(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop));
  });
}
async function connect(projectId, network, account, onPair, signal) {
  if (!projectId)
    throw Error('WalletConnect project ID is required on the Arena server');
  if (!client || activeProject !== projectId) {
    activeProject = projectId;
    client = (await loadSignClient())
      .init({
        projectId,
        metadata: {
          name: 'AlphaArena',
          description: 'AlphaArena analyst calls',
          url: location.origin,
          icons: [location.origin + '/logo.svg'],
        },
      })
      .catch((error) => {
        client = null;
        throw error;
      });
  }
  const wc = await client;
  const matches = (s) =>
    s.expiry > Date.now() / 1000 &&
    Object.values(s.namespaces || {}).some(
      (ns) => ns.methods?.includes(method) && ns.accounts?.includes(account),
    );
  let session = wc.session.getAll().find(matches);
  if (!session) {
    signal.throwIfAborted();
    const pairing = await wc.connect({
      requiredNamespaces: {
        hedera: { chains: [network], methods: [method], events: [] },
      },
    });
    if (pairing.uri) onPair(pairing.uri);
    try {
      session = await cancellable(pairing.approval(), signal);
    } finally {
      onPair('');
    }
    if (!matches(session))
      throw Error('Connect the Hedera account shown on the quote');
  }
  return (params) =>
    wc.request({
      topic: session.topic,
      chainId: network,
      request: { method, params },
    });
}
export async function authorizeCall(
  offer,
  {
    projectId,
    onPair,
    signal,
    connectWallet = connect,
    origin = location.origin,
  },
) {
  const r = validateCallOffer(offer, origin),
    signerAccountId = r.network + ':' + offer.buyer;
  const request = await connectWallet(
    projectId,
    r.network,
    signerAccountId,
    onPair,
    signal,
  );
  signal.throwIfAborted();
  const tx = buildCallTransfer({
    buyer: offer.buyer,
    payTo: r.payTo,
    asset: r.asset,
    amount: r.amount,
    memo: offer.memo,
    feePayer: r.extra.feePayer,
    node: offer.nodeAccountId,
    validSeconds: r.maxTimeoutSeconds,
  });
  const result = await cancellable(
    request({ signerAccountId, transactionBody: tx.body }),
    signal,
  );
  signal.throwIfAborted();
  const transaction = signEnvelope(tx.body, result.signatureMap);
  decodeCallTransfer(transaction);
  return {
    transactionId: tx.transactionId,
    proof: toBase64(
      new TextEncoder().encode(
        JSON.stringify({
          x402Version: 2,
          resource: offer.resource,
          accepted: r,
          payload: { transaction },
        }),
      ),
    ),
  };
}
