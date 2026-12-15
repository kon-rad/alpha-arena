// Publish a verified gross call-revenue snapshot produced by the settlement ledger.
// Usage: ARENA_REVENUE_SIGNING_KEY_FILE=/path/ed25519.pem node scripts/publish-arena-revenue.mjs snapshot.json signed.json
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { validateRevenue } from '../server/providers/arena/revenue.js';
const [source, destination] = process.argv.slice(2);
if (!source || !destination || !process.env.ARENA_REVENUE_SIGNING_KEY_FILE)
  throw Error(
    'Supply a snapshot path, destination path and ARENA_REVENUE_SIGNING_KEY_FILE',
  );
const payload = await readFile(source, 'utf8');
validateRevenue(JSON.parse(payload));
const key = createPrivateKey(
  await readFile(process.env.ARENA_REVENUE_SIGNING_KEY_FILE),
);
if (key.asymmetricKeyType !== 'ed25519')
  throw Error('The ledger signing key must use Ed25519');
const signature = sign(null, Buffer.from(payload), key).toString('base64');
const temp = destination + '.' + randomUUID() + '.tmp';
try {
  await writeFile(temp, JSON.stringify({ payload, signature }), {
    flag: 'wx',
    mode: 0o600,
  });
  await rename(temp, destination);
} finally {
  await rm(temp, { force: true });
}
