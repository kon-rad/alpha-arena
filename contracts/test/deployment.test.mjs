import assert from "node:assert/strict";
import test from "node:test";
import {
  deployTransaction,
  matchesRuntime,
  tokenAddress,
  main,
} from "../bin/arena-contracts.mjs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const addr = (n) => "0x" + BigInt(n).toString(16).padStart(40, "0");
test("prepare split emits unsigned constructor data using immutable destinations and the HTS token id", () => {
  const config = {
    chainId: 296,
    tokenId: "0.0.429274",
    personaId: "mira",
    reserve: addr(1),
    owner: addr(2),
    treasury: addr(3),
  };
  const compiled = { bytecode: { object: "0xabcd" } };
  const tx = deployTransaction(config, compiled);
  assert.equal(tx.chainId, "0x128");
  assert.equal(tx.value, "0x0");
  assert.equal(tx.data.length, 6 + 64 * 5);
  const words = tx.data.slice(6).match(/.{64}/g);
  assert.equal(BigInt("0x" + words[1]), 429274n);
  assert.deepEqual(
    words.slice(2).map((x) => Number(BigInt("0x" + x))),
    [1, 2, 3],
  );
  assert.throws(() => deployTransaction({ ...config, chainId: 1 }, compiled));
  assert.throws(() =>
    deployTransaction({ ...config, owner: addr(0) }, compiled),
  );
  assert.throws(() => tokenAddress("0.0.0"));
  assert.throws(() => tokenAddress("1.2.43"));
});
test("runtime verifier masks only compiler-declared identical immutable values", () => {
  const compiled = {
    deployedBytecode: {
      object: "0x10000020",
      immutableReferences: {
        123: [
          { start: 1, length: 1 },
          { start: 2, length: 1 },
        ],
      },
    },
  };
  assert.equal(matchesRuntime(compiled, "0x10111120"), true);
  for (const code of ["0x10111220", "0x11111120", "0x11", "0x"])
    assert.equal(matchesRuntime(compiled, code), false);
});
test("contract preparation defaults to upstream Hedera testnet registry and rejects an unrelated reputation deployment", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hedera-manifest-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "deploy.json");
  await writeFile(
    file,
    JSON.stringify({ chainId: 296, rpcUrl: "http://localhost:1882" }),
  );
  const identity = "0x8004A818BFB912233c491871b3d84c89A494BD9e".toLowerCase();
  let linked = identity;
  t.mock.method(globalThis, "fetch", async (url, opt) => {
    const { method } = JSON.parse(opt.body);
    return Response.json({
      result: {
        eth_chainId: "0x128",
        eth_getCode: "0x42",
        eth_getStorageAt: "0x" + "0".repeat(64),
        eth_call: "0x" + linked.slice(2).padStart(64, "0"),
      }[method],
    });
  });
  const out = await main(["registry-manifest", file]);
  assert.equal(out.identityRegistry, identity);
  assert.equal(out.reputationCodeHash.length, 66);
  assert.deepEqual(out.identityImplementation, {});
  linked = addr(4);
  await assert.rejects(
    () => main(["registry-manifest", file]),
    /deployments differ/,
  );
});
test("discrete receiver rounding allocates every possible atomic balance monotonically, independent of release frequency", () => {
  let previous = [0, 0, 0];
  for (let gross = 1; gross <= 30000; gross++) {
    const c = Math.floor(gross / 10),
      tail = gross % 10;
    const r = c * 5 + Math.floor((tail + 1) / 2),
      o = c * 3 + Math.floor((tail + 2) / 4),
      f = gross - r - o;
    const now = [r, o, f];
    assert.equal(
      now.reduce((sum, n) => sum + n, 0),
      gross,
    );
    assert.ok(now.every((v, i) => v >= previous[i] && v <= previous[i] + 1));
    if (gross % 10 === 0)
      assert.deepEqual(now, [gross * 0.5, gross * 0.3, gross * 0.2]);
    previous = now;
  }
});
