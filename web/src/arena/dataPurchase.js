import { getActiveWalletProvider } from './walletProviders.js';

export async function purchaseOverlay(
  listing,
  request = fetch,
  wallet = getActiveWalletProvider(),
) {
  const path =
    '/api/v1/datasets/' + encodeURIComponent(listing.id) + '/purchase';
  const offer = await request(path, { method: 'POST' });
  const body = await offer.json();
  if (offer.ok) return body;
  if (offer.status !== 402 || !body.accepts?.length)
    throw Error(body.error || 'Checkout unavailable');
  if (!wallet) throw Error('Connect an Ethereum wallet');
  const r = body.accepts[0],
    chainId = Number(r.network.split(':')[1]);
  if (
    r.scheme !== 'exact' ||
    r.amount !== String(listing.price) ||
    r.payTo?.toLowerCase() !== listing.wallet?.toLowerCase() ||
    !Number.isSafeInteger(chainId) ||
    !/^0x[0-9a-f]{64}$/i.test(body.nonce) ||
    !/^0x[0-9a-f]{40}$/i.test(r.asset)
  )
    throw Error('Payment offer changed. Refresh the catalog.');
  const chain = await wallet.request({ method: 'eth_chainId' });
  if (Number(chain) !== chainId)
    throw Error('Select payment network ' + r.network + ' in your wallet');
  const [from] = await wallet.request({ method: 'eth_requestAccounts' });
  if (from?.toLowerCase() !== body.buyer?.toLowerCase())
    throw Error('Select your signed-in wallet');
  const message = {
    from,
    to: r.payTo,
    value: r.amount,
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + 120),
    nonce: body.nonce,
  };
  const types = {
    EIP712Domain: [
      ['name', 'string'],
      ['version', 'string'],
      ['chainId', 'uint256'],
      ['verifyingContract', 'address'],
    ],
    TransferWithAuthorization: [
      ['from', 'address'],
      ['to', 'address'],
      ['value', 'uint256'],
      ['validAfter', 'uint256'],
      ['validBefore', 'uint256'],
      ['nonce', 'bytes32'],
    ],
  };
  for (const k of Object.keys(types))
    types[k] = types[k].map(([name, type]) => ({ name, type }));
  const domain = {
    name: r.extra.name,
    version: r.extra.version,
    chainId,
    verifyingContract: r.asset,
  };
  const signature = await wallet.request({
    method: 'eth_signTypedData_v4',
    params: [
      from,
      JSON.stringify({
        domain,
        types,
        primaryType: 'TransferWithAuthorization',
        message,
      }),
    ],
  });
  const payment = {
    x402Version: 2,
    resource: body.resource,
    accepted: r,
    payload: { signature, authorization: message },
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payment));
  const res = await request(path, {
    method: 'POST',
    headers: { 'PAYMENT-SIGNATURE': btoa(String.fromCharCode(...bytes)) },
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || 'Settlement unavailable');
  return data;
}
