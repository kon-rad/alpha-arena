import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PbfWriter } from 'pbf';
import { authorizeCall, validateCallOffer } from './callCheckout.js';
import {
  decodeCallTransfer,
  buildCallTransfer,
  signEnvelope,
  toBase64,
} from './hederaTransfer.js';
const origin = 'https://alphaarena.store';
const offer = {
  x402Version: 2,
  resource: { url: origin + '/api/v1/me/calls' },
  accepts: [
    {
      scheme: 'exact',
      network: 'hedera:testnet',
      amount: '600000',
      asset: '0.0.429274',
      payTo: '0.0.5000',
      maxTimeoutSeconds: 120,
      extra: { feePayer: '0.0.6000' },
    },
  ],
  callId: 'call',
  seconds: 30,
  memo: 'aa-quote-bound',
  buyer: '0.0.100',
  nodeAccountId: '0.0.3',
};
const signature = new PbfWriter();
const pair = new PbfWriter();
pair.writeBytesField(1, new Uint8Array(32).fill(9));
pair.writeBytesField(3, new Uint8Array(64).fill(1));
signature.writeBytesField(1, pair.finish());
const signatureMap = toBase64(signature.finish());
test('one user-approved HIP-820 signature authorizes precisely the offered HTS transfer', async () => {
  const result = await authorizeCall(offer, {
    origin,
    signal: new AbortController().signal,
    connectWallet: async (project, network, account) => {
      assert.equal(network, 'hedera:testnet');
      assert.equal(account, 'hedera:testnet:0.0.100');
      return async (params) => {
        assert.equal(params.signerAccountId, account);
        return { signatureMap };
      };
    },
  });
  const proof = JSON.parse(atob(result.proof));
  assert.deepEqual(proof.accepted, offer.accepts[0]);
  assert.deepEqual(decodeCallTransfer(proof.payload.transaction), {
    feePayer: '0.0.6000',
    buyer: '0.0.100',
    payTo: '0.0.5000',
    asset: '0.0.429274',
    memo: offer.memo,
    amount: '600000',
    node: '0.0.3',
    transactionId: result.transactionId,
    fee: '100000000',
    validSeconds: 120,
  });
});
test('wrong origin, signer cancellation and ambiguous wire layouts are rejected', async () => {
  assert.throws(() => validateCallOffer(offer, 'https://other.example'));
  const wrongAsset = structuredClone(offer);
  wrongAsset.accepts[0].asset = '0.0.456858';
  assert.throws(() => validateCallOffer(wrongAsset, origin));
  await assert.rejects(
    authorizeCall(offer, {
      origin,
      signal: AbortSignal.abort(),
      connectWallet: async () => () => assert.fail(),
    }),
  );
  const tx = buildCallTransfer({
    buyer: '0.0.100',
    payTo: '0.0.5000',
    asset: '0.0.429274',
    amount: '600000',
    memo: offer.memo,
    feePayer: '0.0.6000',
    node: '0.0.3',
  });
  const body = Buffer.from(tx.body, 'base64');
  const malformed = Buffer.concat([body, Buffer.from([0x18, 0x00])]); // duplicate fee
  assert.throws(() =>
    decodeCallTransfer(
      signEnvelope(malformed.toString('base64'), signatureMap),
    ),
  );
  for (const wire of ['AA==', 'AAAA////', toBase64(body.subarray(0, 8))])
    assert.throws(() => decodeCallTransfer(wire));
});
