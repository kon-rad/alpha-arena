import assert from 'node:assert/strict';
import test from 'node:test';

const TREASURY_FEE_BPS = 2000n;
const BPS_DENOMINATOR = 10000n;

function splitDatasetPrice(priceMicros) {
  const price = BigInt(priceMicros);
  const treasuryFee = (price * TREASURY_FEE_BPS) / BPS_DENOMINATOR;
  const publisherAmount = price - treasuryFee;
  return { publisherAmount, treasuryFee };
}

test('80/20 Base USDC dataset split conserves every micro-unit', () => {
  for (const price of [1n, 3n, 5n, 9n, 100n, 1_999_999n, 5_000_000n, 69_000_000n]) {
    const { publisherAmount, treasuryFee } = splitDatasetPrice(price);
    assert.equal(publisherAmount + treasuryFee, price);
    assert.equal(treasuryFee, (price * 2000n) / 10000n);
  }
  const fiveUsdc = splitDatasetPrice(5_000_000n);
  assert.equal(fiveUsdc.publisherAmount, 4_000_000n);
  assert.equal(fiveUsdc.treasuryFee, 1_000_000n);
});
