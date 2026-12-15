// Unsigned deployment preparation and read-only Hedera verification.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const requireWeb = createRequire(
  new URL("../../web/package.json", import.meta.url),
);
const { keccak_256 } = requireWeb("@noble/hashes/sha3");
const hash = (value) => "0x" + Buffer.from(keccak_256(value)).toString("hex");
const hexHash = (value) => hash(Buffer.from(value.slice(2), "hex"));
const selector = (signature) => hash(Buffer.from(signature)).slice(0, 10);
const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const mirror = {
  295: "https://mainnet-public.mirrornode.hedera.com",
  296: "https://testnet.mirrornode.hedera.com",
};
const canonicalTestnet = {
  identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
};
const proxySlot =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
function insist(ok, message) {
  if (!ok) throw Error(message);
}
function address(value) {
  insist(
    typeof value === "string" &&
      /^0x[\da-f]{40}$/i.test(value) &&
      !/^0x0+$/i.test(value),
    "Invalid EVM address",
  );
  return value.toLowerCase();
}
export function tokenAddress(id) {
  insist(
    typeof id === "string" && /^0\.0\.[1-9]\d*$/.test(id),
    "Expected a canonical 0.0.x token ID",
  );
  const n = BigInt(id.split(".")[2]);
  insist(n < 2n ** 63n, "Token number is out of range");
  return "0x" + n.toString(16).padStart(40, "0");
}
function chain(c) {
  insist(
    c.chainId === 295 || c.chainId === 296,
    "Select Hedera chain ID 295 or 296",
  );
  return "0x" + c.chainId.toString(16);
}
function fields(c, vault) {
  const token = tokenAddress(c.tokenId),
    treasury = address(c.treasury);
  if (vault) return { token, treasury };
  insist(/^[a-zA-Z0-9-]{1,80}$/.test(c.personaId), "Invalid character ID");
  return {
    personaKey: hash(Buffer.from(c.personaId)),
    token,
    reserve: address(c.reserve),
    owner: address(c.owner),
    treasury,
  };
}
async function artifact(name) {
  const a = JSON.parse(
    await readFile(
      new URL("../out/" + name + ".sol/" + name + ".json", import.meta.url),
      "utf8",
    ),
  );
  insist(
    /^0x(?:[\da-f]{2})+$/i.test(a.bytecode.object),
    "Invalid compilation artifact",
  );
  return a;
}
export function deployTransaction(c, compiled, vault = false) {
  const values = fields(c, vault);
  return {
    chainId: chain(c),
    value: "0x0",
    data:
      compiled.bytecode.object +
      Object.values(values)
        .map((v) => word(v))
        .join(""),
  };
}
// Solidity inserts immutable values at compiler-declared offsets. Compare every
// other runtime byte, then read all constructor arguments back through the ABI.
export function matchesRuntime(compiled, deployed) {
  const template = compiled.deployedBytecode.object;
  if (
    !/^0x(?:[\da-f]{2})+$/i.test(deployed) ||
    template.length !== deployed.length
  )
    return false;
  const actual = Buffer.from(deployed.slice(2), "hex"),
    expected = Buffer.from(template.slice(2), "hex");
  for (const ranges of Object.values(
    compiled.deployedBytecode.immutableReferences || {},
  )) {
    let first;
    for (const range of ranges) {
      const { start, length } = range;
      insist(
        Number.isSafeInteger(start) &&
          Number.isSafeInteger(length) &&
          length > 0 &&
          start >= 0 &&
          start + length <= actual.length,
        "Invalid immutable references",
      );
      const value = actual.subarray(start, start + length).toString("hex");
      if (first !== undefined && value !== first) return false;
      first = value;
      actual.fill(0, start, start + length);
      expected.fill(0, start, start + length);
    }
  }
  return actual.equals(expected);
}
function connection(c) {
  chain(c);
  const endpoint = new URL(c.rpcUrl);
  insist(
    endpoint.protocol === "https:" ||
      (endpoint.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(endpoint.hostname)),
    "Use an HTTPS RPC or local relay",
  );
  return async (method, params) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    insist(response.ok, "RPC request failed");
    const json = await response.json();
    insist(
      !json.error && Object.hasOwn(json, "result"),
      "RPC failed for " + method,
    );
    return json.result;
  };
}
async function mirrorGet(chainId, path) {
  const res = await fetch(mirror[chainId] + "/api/v1/" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  insist(res.ok, "Mirror verification failed for " + path);
  return res.json();
}
async function verifySplit(c, addr, vault, codeOnly = false) {
  const name = vault ? "CallMeterVault" : "CallRevenueSplit",
    compiled = await artifact(name);
  const rpc = connection(c),
    token = tokenAddress(c.tokenId),
    targets = fields(c, vault);
  insist(Number(await rpc("eth_chainId", [])) === c.chainId, "Wrong RPC chain");
  const code = await rpc("eth_getCode", [addr, "latest"]);
  insist(
    matchesRuntime(compiled, code),
    "Deployed runtime differs from the local artifact",
  );
  for (const [k, value] of Object.entries(targets)) {
    const data = selector(k + "()");
    const stored = await rpc("eth_call", [{ to: addr, data }, "latest"]);
    insist(
      stored?.toLowerCase() === "0x" + word(value),
      "Deployment field mismatch: " + k,
    );
  }
  if (codeOnly)
    return { evmAddress: addr, codeHash: hexHash(code), ...targets };
  const [info, currency] = await Promise.all([
    mirrorGet(c.chainId, "contracts/" + addr),
    mirrorGet(c.chainId, "tokens/" + c.tokenId),
  ]);
  const id = info.contract_id;
  insist(
    /^0\.0\.[1-9]\d*$/.test(id) &&
      address(info.evm_address) === addr &&
      !info.deleted,
    "Contract ID mismatch",
  );
  insist(
    currency.token_id === c.tokenId &&
      Number(currency.decimals) === 6 &&
      currency.type === "FUNGIBLE_COMMON" &&
      !currency.deleted,
    "Expected active six-decimal HTS currency",
  );
  const association = async (account) => {
    const rel = await mirrorGet(
      c.chainId,
      "accounts/" + account + "/tokens?token.id=" + c.tokenId,
    );
    insist(
      rel.tokens?.some(
        (r) =>
          r.token_id === c.tokenId &&
          r.freeze_status !== "FROZEN" &&
          r.kyc_status !== "REVOKED",
      ),
      "Missing active HTS association for " + account,
    );
  };
  await association(id);
  const recipients = vault
    ? [targets.treasury]
    : [targets.reserve, targets.owner, targets.treasury];
  for (const recipient of new Set(recipients)) {
    const destination = await mirrorGet(c.chainId, "accounts/" + recipient);
    insist(
      !destination.deleted && /^0\.0\.[1-9]\d*$/.test(destination.account),
      "Invalid payout account",
    );
    await association(destination.account);
  }
  if (c.rateUsdMicrosPerSecond !== undefined)
    insist(
      Number.isSafeInteger(c.rateUsdMicrosPerSecond) &&
        c.rateUsdMicrosPerSecond > 0 &&
        c.rateUsdMicrosPerSecond <= 1_000_000,
      "Invalid character rate",
    );
  return {
    ...(vault
      ? {}
      : {
          personaId: c.personaId,
          rateUsdMicrosPerSecond: c.rateUsdMicrosPerSecond,
        }),
    chainId: c.chainId,
    tokenId: c.tokenId,
    payTo: id,
    evmAddress: addr,
    codeHash: hexHash(code),
    ...targets,
  };
}
async function registryManifest(c) {
  const rpc = connection(c);
  insist(Number(await rpc("eth_chainId", [])) === c.chainId, "Wrong RPC chain");
  // The upstream deployment list currently identifies the Hedera testnet pair.
  // For a different deployment the operator must explicitly supply its addresses.
  const identity = address(
    c.identityRegistry ||
      (c.chainId === 296 && canonicalTestnet.identityRegistry),
  );
  const reputation = address(
    c.reputationRegistry ||
      (c.chainId === 296 && canonicalTestnet.reputationRegistry),
  );
  const code = async (addr) => {
    const result = await rpc("eth_getCode", [addr, "latest"]);
    insist(/^0x(?:[\da-f]{2})+$/i.test(result), "Missing registry runtime");
    return hexHash(result);
  };
  const proxy = async (addr) => {
    const slot = await rpc("eth_getStorageAt", [addr, proxySlot, "latest"]);
    insist(/^0x[\da-f]{64}$/i.test(slot), "Malformed implementation slot");
    if (BigInt(slot) === 0n) return {};
    const implementation = address("0x" + slot.slice(-40));
    return { address: implementation, codeHash: await code(implementation) };
  };
  const linked = await rpc("eth_call", [
    { to: reputation, data: selector("getIdentityRegistry()") },
    "latest",
  ]);
  insist(
    linked?.toLowerCase() === "0x" + word(identity),
    "Reputation and identity deployments differ",
  );
  return {
    chainId: c.chainId,
    rpcUrl: c.rpcUrl,
    identityRegistry: identity,
    codeHash: await code(identity),
    identityImplementation: await proxy(identity),
    reputationRegistry: reputation,
    reputationCodeHash: await code(reputation),
    reputationImplementation: await proxy(reputation),
  };
}
export async function main([task, file, argument]) {
  insist(file, "Supply a deployment JSON file");
  const c = JSON.parse(await readFile(file, "utf8"));
  chain(c);
  if (task === "registry-manifest") return registryManifest(c);
  const vault = ["prepare-vault", "verify-vault"].includes(task);
  if (task === "prepare-split" || task === "prepare-vault")
    return deployTransaction(
      c,
      await artifact(vault ? "CallMeterVault" : "CallRevenueSplit"),
      vault,
    );
  const addr = address(argument);
  if (task === "prepare-association")
    return {
      chainId: chain(c),
      to: addr,
      value: "0x0",
      data: selector("associateToken()"),
    };
  if (task === "prepare-release")
    return {
      chainId: chain(c),
      to: addr,
      value: "0x0",
      data: selector("release()"),
    };
  if (task === "verify-split-code") return verifySplit(c, addr, false, true);
  if (task === "verify-split" || task === "verify-vault")
    return verifySplit(c, addr, vault);
  throw Error("Unknown operation");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
