import { randomBytes } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
const hash = (value) => Buffer.from(keccak_256(value));
const digest = (text) => hash(Buffer.from(text));
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const word = (value) =>
  Buffer.from(BigInt(value).toString(16).padStart(64, '0'), 'hex');
export const veniceBase = 'https://api.venice.ai/api/v1';
export const baseUsdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export function veniceWallet(key) {
  if (!/^0x[a-f0-9]{64}$/i.test(key))
    throw Error('Configure the dedicated Venice reserve signing key.');
  const priv = key.slice(2);
  if (!secp256k1.utils.isValidPrivateKey(priv))
    throw Error('Invalid Venice reserve key.');
  const lower = hex(
    hash(secp256k1.getPublicKey(priv, false).slice(1)).slice(-20),
  );
  const check = hex(digest(lower));
  const address =
    '0x' +
    Array.from(lower, (c, i) =>
      parseInt(check[i], 16) >= 8 ? c.toUpperCase() : c,
    ).join('');
  function sign(h) {
    const sig = secp256k1.sign(h, priv);
    return '0x' + sig.toCompactHex() + (sig.recovery + 27).toString(16);
  }
  function siwx(resource) {
    if (!resource.startsWith(veniceBase + '/'))
      throw Error('Invalid Venice wallet resource.');
    const now = Date.now();
    const fields = {
      domain: 'api.venice.ai',
      address,
      statement: 'Sign in to Venice AI',
      uri: resource,
      version: '1',
      nonce: randomBytes(16).toString('hex'),
      issuedAt: new Date(now).toISOString(),
      expirationTime: new Date(now + 300000).toISOString(),
    };
    const message =
      fields.domain +
      ' wants you to sign in with your Ethereum account:\n' +
      address +
      '\n\n' +
      fields.statement +
      '\n\nURI: ' +
      resource +
      '\nVersion: 1\nChain ID: 8453\nNonce: ' +
      fields.nonce +
      '\nIssued At: ' +
      fields.issuedAt +
      '\nExpiration Time: ' +
      fields.expirationTime;
    const signature = sign(
      digest(
        '\x19Ethereum Signed Message:\n' + Buffer.byteLength(message) + message,
      ),
    );
    return Buffer.from(
      JSON.stringify({
        ...fields,
        chainId: 'eip155:8453',
        type: 'eip191',
        signature,
      }),
    ).toString('base64');
  }
  function payment(requirement) {
    const { asset, payTo, amount, maxTimeoutSeconds, extra } = requirement;
    if (
      requirement.scheme !== 'exact' ||
      requirement.network !== 'eip155:8453' ||
      asset.toLowerCase() !== baseUsdc ||
      !/^0x[a-f0-9]{40}$/i.test(payTo) ||
      !/^[1-9]\d*$/.test(amount) ||
      extra?.name !== 'USD Coin' ||
      extra?.version !== '2' ||
      !Number.isSafeInteger(maxTimeoutSeconds) ||
      maxTimeoutSeconds < 1 ||
      maxTimeoutSeconds > 600
    )
      throw Error('Invalid Venice USDC payment requirements.');
    const now = Math.floor(Date.now() / 1000),
      nonce = '0x' + randomBytes(32).toString('hex');
    const authorization = {
      from: address,
      to: payTo,
      value: amount,
      validAfter: String(now - 30),
      validBefore: String(now + maxTimeoutSeconds),
      nonce,
    };
    const domain = hash(
      Buffer.concat([
        digest(
          'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)',
        ),
        digest('USD Coin'),
        digest('2'),
        word(8453),
        word(baseUsdc),
      ]),
    );
    const struct = hash(
      Buffer.concat([
        digest(
          'TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)',
        ),
        word(address),
        word(payTo),
        word(amount),
        word(authorization.validAfter),
        word(authorization.validBefore),
        word(nonce),
      ]),
    );
    const signature = sign(
      hash(Buffer.concat([Buffer.from('1901', 'hex'), domain, struct])),
    );
    const resource = {
      url: veniceBase + '/x402/top-up',
      description: 'Venice x402 top-up',
      mimeType: 'application/json',
    };
    return Buffer.from(
      JSON.stringify({
        x402Version: 2,
        accepted: requirement,
        resource,
        payload: { authorization, signature },
      }),
    ).toString('base64');
  }
  return { address, siwx, payment };
}
