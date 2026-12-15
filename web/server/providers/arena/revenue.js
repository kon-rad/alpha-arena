import { readFile } from 'node:fs/promises';
import { createPublicKey, verify } from 'node:crypto';

const validAmount = (value) => Number.isSafeInteger(value) && value >= 0;
const hour = 3600000;
export function paidCallProfit(gross, providerCost) {
  if (!validAmount(gross) || !validAmount(providerCost)) return null;
  // The reserve receives the first and every other USDC base unit.
  return Math.floor(gross / 2) + (gross % 2) - providerCost;
}
export function validateRevenue(snapshot, now = Date.now()) {
  const { asOf, chainId, blockNumber, blockHash, characters } = snapshot;
  const time = Date.parse(asOf);
  if (
    !Number.isFinite(time) ||
    time > now + 60_000 ||
    ![295, 296].includes(chainId) ||
    !validAmount(blockNumber) ||
    !/^0x[a-f0-9]{64}$/i.test(blockHash) ||
    !Array.isArray(characters) ||
    characters.length > 10000
  )
    throw Error('Invalid revenue watermark');
  const rows = new Map();
  for (const {
    id,
    grossUsdMicros,
    settledSeconds,
    providerCostUsdMicros,
  } of characters) {
    if (
      !/^[a-zA-Z0-9-]{1,80}$/.test(id) ||
      rows.has(id) ||
      !validAmount(grossUsdMicros) ||
      !validAmount(settledSeconds) ||
      (providerCostUsdMicros !== undefined &&
        !validAmount(providerCostUsdMicros)) ||
      (settledSeconds === 0 && grossUsdMicros !== 0)
    )
      throw Error('Invalid character revenue');
    rows.set(id, {
      profitUsdMicros: paidCallProfit(grossUsdMicros, providerCostUsdMicros),
      revenueUsdMicros: grossUsdMicros,
      revenuePerSecondUsdMicros: settledSeconds
        ? Math.round(grossUsdMicros / settledSeconds)
        : null,
      settledSeconds,
    });
  }
  return { rows, time, asOf, chainId, blockNumber, blockHash };
}
// Only a projection signed by the operator's independently verified settlement ledger is eligible.
export function revenueReader({
  file = process.env.ARENA_REVENUE_FILE,
  publicKey = process.env.ARENA_REVENUE_PUBLIC_KEY,
} = {}) {
  let last;
  return async function read() {
    let bad = false;
    if (file && publicKey)
      try {
        const envelope = JSON.parse(await readFile(file, 'utf8'));
        if (
          typeof envelope.payload !== 'string' ||
          envelope.payload.length > 2_000_000 ||
          typeof envelope.signature !== 'string' ||
          !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)
        )
          throw Error();
        const key = createPublicKey(publicKey.replaceAll('\\n', '\n'));
        if (
          key.asymmetricKeyType !== 'ed25519' ||
          !verify(
            null,
            Buffer.from(envelope.payload),
            key,
            Buffer.from(envelope.signature, 'base64'),
          )
        )
          throw Error();
        const next = validateRevenue(JSON.parse(envelope.payload));
        if (
          last &&
          (next.chainId !== last.chainId ||
            next.blockNumber < last.blockNumber ||
            next.time < last.time ||
            (next.blockNumber === last.blockNumber &&
              next.blockHash !== last.blockHash))
        )
          throw Error();
        last = next;
      } catch {
        bad = true;
      }
    const projection = last;
    const status = !projection
      ? 'unavailable'
      : bad || Date.now() - projection.time > 24 * hour
        ? 'stale'
        : 'verified';
    return (id) => {
      const row = projection?.rows.get(id);
      return row
        ? {
            ...row,
            revenueStatus: status,
            revenueNetwork:
              projection.chainId === 295 ? 'hedera:mainnet' : 'hedera:testnet',
            revenueVerifiedAt: projection.asOf,
            revenueWatermark: {
              chainId: projection.chainId,
              blockNumber: projection.blockNumber,
              blockHash: projection.blockHash,
            },
          }
        : {
            profitUsdMicros: null,
            revenueUsdMicros: null,
            revenuePerSecondUsdMicros: null,
            settledSeconds: null,
            revenueStatus: 'unavailable',
            revenueNetwork: null,
            revenueVerifiedAt: null,
            revenueWatermark: null,
          };
    };
  };
}
