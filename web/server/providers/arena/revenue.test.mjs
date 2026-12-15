import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { generateKeyPairSync, sign } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { revenueReader } from './revenue.js';
test('only signed non-regressing ledger snapshots supply revenue; zero, absence and stale are distinct', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'ledger.json'),
    { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const read = revenueReader({
    file,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  });
  const base = {
    chainId: 296,
    asOf: new Date().toISOString(),
    blockNumber: 23,
    blockHash: '0x' + 'ab'.repeat(32),
    characters: [
      { id: 'atlas', grossUsdMicros: 0, settledSeconds: 0 },
      {
        id: 'mira',
        grossUsdMicros: 250000,
        settledSeconds: 10,
        providerCostUsdMicros: 150000,
      },
    ],
  };
  async function publish(snapshot, signingKey = privateKey) {
    const payload = JSON.stringify(snapshot);
    await writeFile(
      file,
      JSON.stringify({
        payload,
        signature: sign(null, Buffer.from(payload), signingKey).toString(
          'base64',
        ),
      }),
    );
  }
  assert.equal((await read())('atlas').revenueStatus, 'unavailable');
  await publish(base);
  const valid = await read();
  assert.equal(valid('mira').revenuePerSecondUsdMicros, 25000);
  assert.equal(valid('mira').profitUsdMicros, -25000);
  assert.equal(valid('atlas').profitUsdMicros, null);
  assert.equal(valid('atlas').revenueUsdMicros, 0);
  assert.equal(valid('atlas').revenuePerSecondUsdMicros, null);
  assert.equal(valid('kestrel').revenueStatus, 'unavailable');
  for (const bad of [
    { ...base, blockNumber: 4 },
    { ...base, characters: [base.characters[0], base.characters[0]] },
    {
      ...base,
      characters: [{ id: 'atlas', grossUsdMicros: 1, settledSeconds: 0 }],
    },
  ]) {
    await publish(bad);
    assert.equal((await read())('mira').revenueStatus, 'stale');
  }
  await publish(base, generateKeyPairSync('ed25519').privateKey);
  assert.equal((await read())('mira').revenueStatus, 'stale');
});
