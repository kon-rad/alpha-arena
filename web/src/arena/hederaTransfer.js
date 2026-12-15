// Restricted HIP-820 codec for a single facilitator-sponsored HTS transfer.
// Field numbers and zig-zag amounts follow the Hedera HAPI protobuf schema.
import { PbfReader, PbfWriter } from 'pbf';
const invalid = () => {
  throw Error('Invalid Hedera call payment transaction');
};
const encode = (fn) => {
  const p = new PbfWriter();
  fn(p);
  return p.finish();
};
export const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value) => {
  if (typeof value !== 'string' || value.length > 16384 || !value.length)
    invalid();
  const result = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  if (toBase64(result) !== value) invalid();
  return result;
};

function numericId(value) {
  const m = /^0\.0\.([1-9]\d{0,14})$/.exec(value);
  if (!m) invalid();
  return encode((p) => p.writeVarintField(3, Number(m[1])));
}
function accountAmount(id, amount) {
  return encode((p) => {
    p.writeBytesField(1, numericId(id));
    p.writeSVarintField(2, amount);
  });
}
export function buildCallTransfer(
  { buyer, payTo, asset, amount, memo, feePayer, node, validSeconds = 120 },
  now = Date.now(),
) {
  const units = Number(amount);
  if (
    !Number.isSafeInteger(units) ||
    units <= 0 ||
    !Number.isSafeInteger(units * 2) ||
    buyer === payTo ||
    buyer === feePayer ||
    typeof memo !== 'string' ||
    !memo ||
    new TextEncoder().encode(memo).length > 100 ||
    !Number.isInteger(validSeconds) ||
    validSeconds < 5 ||
    validSeconds > 180
  )
    invalid();
  const seconds = Math.floor(now / 1000) - 2;
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  const nanos = (now % 1000) * 1000000 + (random[0] % 1000000);
  const start = encode((p) => {
    p.writeVarintField(1, seconds);
    p.writeVarintField(2, nanos);
  });
  const id = encode((p) => {
    p.writeBytesField(1, start);
    p.writeBytesField(2, numericId(feePayer));
  });
  const list = encode((p) => {
    p.writeBytesField(1, numericId(asset));
    p.writeBytesField(2, accountAmount(buyer, -units));
    p.writeBytesField(2, accountAmount(payTo, units));
  });
  const body = encode((p) => {
    p.writeBytesField(1, id);
    p.writeBytesField(2, numericId(node));
    p.writeVarintField(3, 100000000); // facilitator's maximum fee, one HBAR
    p.writeBytesField(
      4,
      encode((duration) => duration.writeVarintField(1, validSeconds)),
    );
    p.writeStringField(6, memo);
    p.writeBytesField(
      14,
      encode((transfer) => transfer.writeBytesField(2, list)),
    );
  });
  return {
    body: toBase64(body),
    transactionId:
      feePayer + '@' + seconds + '.' + String(nanos).padStart(9, '0'),
  };
}
export function signEnvelope(body, signatureMap) {
  const signed = encode((p) => {
    p.writeBytesField(1, fromBase64(body));
    p.writeBytesField(2, fromBase64(signatureMap));
  });
  return toBase64(
    encode((p) =>
      p.writeBytesField(
        1,
        encode((tx) => tx.writeBytesField(5, signed)),
      ),
    ),
  );
}

// Reject unknown fields (allowances, extra operations, batch keys, aliases),
// duplicates, truncated messages and unsafe 64-bit values before forwarding.
function fields(bytes, allowed, repeat = 0) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) invalid();
  const p = new PbfReader(bytes),
    out = {};
  while (p.pos < p.length) {
    const tag = p.readVarint(),
      k = Math.floor(tag / 8),
      type = tag % 8;
    if (
      !Object.hasOwn(allowed, k) ||
      allowed[k] !== type ||
      (Object.hasOwn(out, k) && repeat !== k)
    )
      invalid();
    const v = type === 0 ? p.readVarint() : p.readBytes();
    if (p.pos > p.length || (type === 0 && !Number.isSafeInteger(v))) invalid();
    if (k === repeat) (out[k] ??= []).push(v);
    else out[k] = v;
  }
  return out;
}
function idText(bytes) {
  const parts = fields(bytes, { 1: 0, 2: 0, 3: 0 });
  if (parts[1] || parts[2] || !parts[3]) invalid();
  return '0.0.' + parts[3];
}
export function decodeCallTransfer(base64) {
  const list = fields(fromBase64(base64), { 1: 2 });
  const envelope = fields(list[1], { 5: 2 });
  const signed = fields(envelope[5], { 1: 2, 2: 2 });
  const sigMap = fields(signed[2], { 1: 2 }, 1);
  if (!sigMap[1]?.length) invalid();
  for (const bytes of sigMap[1]) {
    const pair = fields(bytes, { 1: 2, 3: 2, 6: 2 });
    if (
      Boolean(pair[3]) === Boolean(pair[6]) ||
      (pair[3] || pair[6]).length !== 64
    )
      invalid();
  }
  const body = fields(signed[1], { 1: 2, 2: 2, 3: 0, 4: 2, 6: 2, 14: 2 });
  const id = fields(body[1], { 1: 2, 2: 2 }),
    stamp = fields(id[1], { 1: 0, 2: 0 });
  if (!stamp[1] || (stamp[2] || 0) >= 1000000000) invalid();
  const feePayer = idText(id[2]),
    node = idText(body[2]),
    duration = fields(body[4], { 1: 0 });
  const transfer = fields(body[14], { 2: 2 }),
    token = fields(transfer[2], { 1: 2, 2: 2 }, 2);
  if (
    token[2]?.length !== 2 ||
    !body[3] ||
    !body[6]?.length ||
    body[6].length > 100 ||
    !duration[1]
  )
    invalid();
  const entries = token[2].map((entry) => {
    const f = fields(entry, { 1: 2, 2: 0 }),
      z = f[2];
    if (!z) invalid();
    return { id: idText(f[1]), value: z % 2 === 1 ? -(z + 1) / 2 : z / 2 };
  });
  const debit = entries.find((e) => e.value < 0),
    credit = entries.find((e) => e.value > 0);
  if (
    !debit ||
    !credit ||
    debit.id === credit.id ||
    debit.id === feePayer ||
    debit.value + credit.value !== 0
  )
    invalid();
  return {
    transactionId:
      feePayer + '@' + stamp[1] + '.' + String(stamp[2] || 0).padStart(9, '0'),
    feePayer,
    node,
    validSeconds: duration[1],
    fee: String(body[3]),
    memo: new TextDecoder('utf-8', { fatal: true }).decode(body[6]),
    buyer: debit.id,
    payTo: credit.id,
    amount: String(credit.value),
    asset: idText(token[1]),
  };
}
