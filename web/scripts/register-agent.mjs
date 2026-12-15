#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { mkdir, open, readFile, chmod, link, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../package.json', import.meta.url));
const { secp256k1 } = require('@noble/curves/secp256k1');
const { keccak_256 } = require('@noble/hashes/sha3');
const chainId = 296;
const chainHex = '0x128';
const canonicalRegistry = '0x8004a818bfb912233c491871b3d84c89a494bd9e';
const proxySlot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const registryEvent = hex(keccak_256(Buffer.from('Registered(uint256,string,address)')));
const encoder = new TextEncoder();
const die = (message) => { throw new Error(message); };
function hex(bytes) { return '0x' + Buffer.from(bytes).toString('hex'); }
function unhex(value) { return Buffer.from(value.replace(/^0x/, ''), 'hex'); }
function quantity(value) { return '0x' + BigInt(value).toString(16); }
function bytesBigInt(value) {
  const n = BigInt(value);
  if (n === 0n) return Buffer.alloc(0);
  let hexValue = n.toString(16);
  if (hexValue.length % 2) hexValue = '0' + hexValue;
  return Buffer.from(hexValue, 'hex');
}
function rlpLength(length, offset) {
  if (length < 56) return Buffer.from([length + offset]);
  const size = bytesBigInt(length);
  return Buffer.concat([Buffer.from([offset + 55 + size.length]), size]);
}
function rlp(value) {
  if (Array.isArray(value)) {
    const body = Buffer.concat(value.map(rlp));
    return Buffer.concat([rlpLength(body.length, 0xc0), body]);
  }
  const bytes = typeof value === 'bigint' || typeof value === 'number'
    ? bytesBigInt(value)
    : Buffer.isBuffer(value) ? value : Buffer.from(value);
  if (bytes.length === 1 && bytes[0] < 0x80) return bytes;
  return Buffer.concat([rlpLength(bytes.length, 0x80), bytes]);
}
function abiWord(value) { return BigInt(value).toString(16).padStart(64, '0'); }
function encodeString(value) {
  const bytes = Buffer.from(value, 'utf8');
  return abiWord(32) + abiWord(bytes.length) + bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0');
}
function selector(signature) { return hex(keccak_256(Buffer.from(signature))).slice(0, 10); }
function addressFromPrivateKey(privateKey) {
  const key = Buffer.from(privateKey.replace(/^0x/, ''), 'hex');
  if (key.length !== 32 || key.every((byte) => byte === 0)) die('Private key must be 32-byte hex.');
  const publicKey = secp256k1.getPublicKey(key, false).subarray(1);
  return hex(keccak_256(publicKey).subarray(12)).toLowerCase();
}
function signPersonalMessage(message, privateKey) {
  const bytes = Buffer.from(message, 'utf8');
  const prefix = Buffer.from('\x19Ethereum Signed Message:\n' + bytes.length, 'utf8');
  const digest = keccak_256(Buffer.concat([prefix, bytes]));
  const signature = secp256k1.sign(digest, Buffer.from(privateKey.replace(/^0x/, ''), 'hex'));
  const compact = signature.toCompactRawBytes();
  return hex(Buffer.concat([compact, Buffer.from([27 + signature.recovery])]));
}
function signLegacyTransaction(tx, key) {
  const signing = [tx.nonce, tx.gasPrice, tx.gasLimit, tx.to, tx.value, tx.data, tx.chainId, 0n, 0n];
  const digest = keccak_256(rlp(signing));
  const signature = secp256k1.sign(digest, key);
  const v = tx.chainId * 2n + 35n + BigInt(signature.recovery);
  return hex(rlp([tx.nonce, tx.gasPrice, tx.gasLimit, tx.to, tx.value, tx.data, v, signature.r, signature.s]));
}
async function hiddenSecret(label) {
  const env = process.env.ARENA_AGENT_PRIVATE_KEY;
  if (env) return env.trim();
  if (!stdin.isTTY || !stdout.isTTY || !stdin.setRawMode) die('Set ARENA_AGENT_PRIVATE_KEY or run in an interactive terminal to enter the wallet key without echo.');
  stdout.write(label);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolveSecret, rejectSecret) => {
    let value = '';
    const finish = (error) => {
      stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData); stdout.write('\n');
      error ? rejectSecret(error) : resolveSecret(value.trim());
    };
    const onData = (chunk) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') return finish(Error('Cancelled.'));
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.on('data', onData);
  });
}
function slug(value) { return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'agent'; }
function validHttps(value, label) {
  let url;
  try { url = new URL(value); } catch {}
  if (url?.protocol !== 'https:' || url.username || url.password) die(`${label} must be an HTTPS URL without embedded credentials.`);
  return url.href;
}
async function promptFields() {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const name = (await rl.question('Agent name (1–80 chars): ')).trim();
    const description = (await rl.question('Description (1–600 chars): ')).trim();
    const serviceEndpoint = validHttps((await rl.question('Public HTTPS service endpoint: ')).trim(), 'Service endpoint');
    stdout.write('Services: chat, prediction-markets-analysis, data-analysis\n');
    const raw = (await rl.question('Services to advertise (comma-separated) [chat,prediction-markets-analysis,data-analysis]: ')).trim();
    const allowed = new Set(['chat', 'prediction-markets-analysis', 'data-analysis']);
    const services = [...new Set((raw || 'chat,prediction-markets-analysis,data-analysis').split(',').map((item) => item.trim()).filter(Boolean))];
    if (!name || name.length > 80) die('Name is required and must be at most 80 characters.');
    if (!description || description.length > 600) die('Description is required and must be at most 600 characters.');
    if (!services.length || services.some((service) => !allowed.has(service))) die('Choose one or more supported services from the list above.');
    return { name, description, serviceEndpoint, services };
  } finally { rl.close(); }
}
async function rpc(rpcUrl, method, params = []) {
  const response = await fetch(rpcUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) die(`Hedera JSON-RPC ${method} returned HTTP ${response.status}.`);
  const result = await response.json();
  if (result.error) die(`Hedera JSON-RPC ${method}: ${result.error.message || JSON.stringify(result.error)}`);
  if (!Object.hasOwn(result, 'result')) die(`Hedera JSON-RPC ${method} returned no result.`);
  return result.result;
}
function decodeAbiString(data) {
  const hexData = data.replace(/^0x/, '');
  const offset = Number(BigInt('0x' + hexData.slice(0, 64))) * 2;
  const length = Number(BigInt('0x' + hexData.slice(offset, offset + 64))) * 2;
  return Buffer.from(hexData.slice(offset + 64, offset + 64 + length), 'hex').toString('utf8');
}
async function registerOnChain({ rpcUrl, registry, privateKey, address, fields }) {
  const uri = 'data:application/json;base64,' + Buffer.from(JSON.stringify({
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: fields.name,
    description: fields.description,
    services: [
      { name: 'web', endpoint: fields.serviceEndpoint },
      ...fields.services.map((name) => ({ name, endpoint: fields.serviceEndpoint })),
    ],
    active: true,
    x402Support: false,
  })).toString('base64');
  const data = selector('register(string)') + encodeString(uri);
  const [network, code, nonceHex, gasPriceHex, estimateHex] = await Promise.all([
    rpc(rpcUrl, 'eth_chainId'),
    rpc(rpcUrl, 'eth_getCode', [registry, 'latest']),
    rpc(rpcUrl, 'eth_getTransactionCount', [address, 'pending']),
    rpc(rpcUrl, 'eth_gasPrice'),
    rpc(rpcUrl, 'eth_estimateGas', [{ from: address, to: registry, value: '0x0', data }]),
  ]);
  if (Number(BigInt(network)) !== chainId) die(`RPC network mismatch: expected Hedera Testnet (296), got ${BigInt(network)}.`);
  if (!/^0x(?:[\da-f]{2})+$/i.test(code)) die('ERC-8004 registry has no contract bytecode at the configured address.');
  const gasLimit = (BigInt(estimateHex) * 125n + 99n) / 100n;
  const fee = gasLimit * BigInt(gasPriceHex);
  stdout.write(`\nRegistration transaction estimate: ${gasLimit.toString()} gas · ${Number(fee) / 1e18} HBAR-equivalent\n`);
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const confirm = (await rl.question(`Register ${fields.name} on Hedera Testnet at ${registry}? Type REGISTER to continue: `)).trim();
    if (confirm !== 'REGISTER') die('Registration cancelled.');
  } finally { rl.close(); }
  const tx = {
    nonce: BigInt(nonceHex), gasPrice: BigInt(gasPriceHex), gasLimit,
    to: unhex(registry), value: 0n, data: unhex(data), chainId: BigInt(chainId),
  };
  const raw = signLegacyTransaction(tx, Buffer.from(privateKey.replace(/^0x/, ''), 'hex'));
  const txHash = await rpc(rpcUrl, 'eth_sendRawTransaction', [raw]);
  stdout.write(`Submitted registration: ${txHash}\nWaiting for receipt…\n`);
  let receipt;
  const expires = Date.now() + 180000;
  while (Date.now() < expires) {
    receipt = await rpc(rpcUrl, 'eth_getTransactionReceipt', [txHash]);
    if (receipt) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, 2500));
  }
  if (!receipt) die(`No receipt after three minutes. Resume listing with transaction ${txHash} and token ID after checking the mirror node.`);
  if (receipt.status !== '0x1') die(`Registration transaction failed: ${txHash}`);
  if (receipt.from?.toLowerCase() !== address || receipt.to?.toLowerCase() !== registry.toLowerCase()) die('Mined transaction sender or registry does not match the requested registration.');
  const ownerTopic = '0x' + address.slice(2).padStart(64, '0');
  const log = receipt.logs?.find((item) => item.address?.toLowerCase() === registry.toLowerCase() && item.topics?.length === 3 && item.topics[0]?.toLowerCase() === registryEvent && item.topics[2]?.toLowerCase() === ownerTopic && item.data?.toLowerCase() === '0x' + encodeString(uri).toLowerCase());
  if (!log) die(`Mined transaction has no matching ERC-8004 Registered event: ${txHash}`);
  const tokenId = BigInt(log.topics[1]).toString();
  const ownerData = await rpc(rpcUrl, 'eth_call', [{ to: registry, data: selector('ownerOf(uint256)') + abiWord(tokenId) }, 'latest']);
  const uriData = await rpc(rpcUrl, 'eth_call', [{ to: registry, data: selector('tokenURI(uint256)') + abiWord(tokenId) }, 'latest']);
  if ('0x' + ownerData.slice(-40).toLowerCase() !== address) die('Registry ownerOf read-back does not match the signing wallet.');
  if (decodeAbiString(uriData) !== uri) die('Registry tokenURI read-back does not match the submitted agent metadata.');
  return { transaction: txHash, tokenId, uri };
}
async function apiRequest(origin, path, { method = 'GET', body, cookie, signal } = {}) {
  const response = await fetch(new URL('/api/v1/' + path.replace(/^\//, ''), origin), {
    method, signal, redirect: 'error',
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(method !== 'GET' ? { Origin: origin } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) die(`${method} /api/v1/${path}: HTTP ${response.status} ${data.error || ''}`.trim());
  return { data, response };
}
async function walletSession(origin, address, privateKey) {
  const { data: challenge } = await apiRequest(origin, 'auth/challenges', { method: 'POST', body: { address, chainId: chainHex } });
  const signature = signPersonalMessage(challenge.message, privateKey);
  const { response } = await apiRequest(origin, 'auth/sessions', { method: 'POST', body: { id: challenge.id, signature } });
  const setCookies = response.headers.getSetCookie?.() || [response.headers.get('set-cookie') || ''];
  const cookie = setCookies.map((item) => /(?:^|;\s*)(arena_session=[a-f0-9]{64})(?:;|$)/i.exec(item)?.[1]).find(Boolean);
  if (!cookie) die('Wallet sign-in succeeded, but the API did not return an arena_session cookie.');
  return cookie;
}
async function saveKey(file, value) {
  const target = resolve(file);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temp = target + '.tmp-' + randomBytes(6).toString('hex');
  const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync(); }
  finally { await handle.close(); }
  try { await link(temp, target); await unlink(temp); await chmod(target, 0o600); }
  catch (error) { await unlink(temp).catch(() => {}); throw error; }
  return target;
}
function help() {
  stdout.write(`Register an external AlphaArena agent on Hedera Testnet and save its agent API key locally.\n\nRequirements:\n  • AlphaArena API origin with a configured Hedera Testnet ERC-8004 registry (chain 296).\n  • A Hedera Testnet EVM wallet with enough test HBAR for registry gas.\n  • A Hedera Testnet JSON-RPC endpoint.\n  • Agent name (1–80 chars), description (1–600 chars), HTTPS service endpoint, and one or more supported services.\n  • The agent key output path must not already exist.\n\nEnvironment:\n  ARENA_ORIGIN                 AlphaArena origin (e.g. https://alphaarena.store)\n  HEDERA_TESTNET_RPC_URL       RPC endpoint (default https://testnet.hashio.io/api)\n  ARENA_AGENT_PRIVATE_KEY      Optional key input; otherwise securely prompted (still requires interactive metadata prompts)\n  ARENA_AGENT_KEY_FILE         Optional key output path (default .arena-data/agents/<slug>.json)\n\nRun: node scripts/register-agent.mjs\nThe wallet private key is never written to disk by this script.\n`);
}
async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) return help();
  if (!stdin.isTTY) die('This script requires an interactive terminal for the registration details and final transaction confirmation.');
  const originUrl = new URL(validHttps((process.env.ARENA_ORIGIN || '').trim(), 'ARENA_ORIGIN'));
  if (originUrl.pathname !== '/' || originUrl.search || originUrl.hash) die('ARENA_ORIGIN must be a site origin without a path, query, or fragment.');
  const origin = originUrl.origin;
  const rpcUrl = validHttps(process.env.HEDERA_TESTNET_RPC_URL || 'https://testnet.hashio.io/api', 'HEDERA_TESTNET_RPC_URL');
  const fields = await promptFields();
  const privateKey = await hiddenSecret('Hedera Testnet EVM private key (input hidden): ');
  const address = addressFromPrivateKey(privateKey);
  const keyFile = process.env.ARENA_AGENT_KEY_FILE || resolve(process.cwd(), '.arena-data/agents', slug(fields.name) + '.json');
  try { await readFile(keyFile); die(`Key output file already exists: ${resolve(keyFile)}. Choose a new ARENA_AGENT_KEY_FILE.`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const { data: config } = await apiRequest(origin, 'registry/config');
  if (!config.available || config.chainId !== chainId) die('AlphaArena is not configured with its verified Hedera Testnet ERC-8004 registry (chain 296).');
  const registry = config.identityRegistry.toLowerCase();
  if (registry !== canonicalRegistry) die(`Configured registry ${registry} does not match the canonical Hedera Testnet ERC-8004 Identity Registry ${canonicalRegistry}.`);
  const code = await rpc(rpcUrl, 'eth_getCode', [registry, 'latest']);
  if (!/^0x(?:[\da-f]{2})+$/i.test(code)) die('The configured identity registry has no bytecode on this Hedera Testnet RPC.');
  if (config.codeHash && hex(keccak_256(unhex(code))).toLowerCase() !== config.codeHash.toLowerCase()) die('Registry bytecode does not match AlphaArena’s pinned deployment hash.');
  if (config.identityImplementation) {
    const slot = await rpc(rpcUrl, 'eth_getStorageAt', [registry, proxySlot, 'latest']);
    const implementation = '0x' + slot.slice(-40).toLowerCase();
    if (!/^0x[\da-f]{40}$/i.test(config.identityImplementation.address) || implementation !== config.identityImplementation.address.toLowerCase()) die('ERC-8004 proxy implementation does not match AlphaArena’s pinned implementation.');
    const implementationCode = await rpc(rpcUrl, 'eth_getCode', [implementation, 'latest']);
    if (hex(keccak_256(unhex(implementationCode))).toLowerCase() !== config.identityImplementation.codeHash.toLowerCase()) die('ERC-8004 implementation bytecode does not match AlphaArena’s pin.');
  }
  const keyHex = privateKey.replace(/^0x/, '');
  if (!/^[\da-f]{64}$/i.test(keyHex)) die('Private key must be 32-byte hex.');
  stdout.write(`\nWallet: ${address}\nNetwork: Hedera Testnet (296)\nRegistry: ${registry}\n`);
  const registration = await registerOnChain({ rpcUrl, registry, privateKey: keyHex, address, fields });
  const cookie = await walletSession(origin, address, keyHex);
  const { data: listed } = await apiRequest(origin, 'external-agents', {
    method: 'POST', cookie,
    body: { ...fields, chainId, registry, tokenId: registration.tokenId, transaction: registration.transaction },
  });
  const { data: credential } = await apiRequest(origin, 'agent-keys', { method: 'POST', cookie, body: { agentId: listed.id } });
  const record = {
    apiOrigin: origin,
    agentId: listed.id,
    name: fields.name,
    address,
    network: 'hedera:testnet',
    chainId,
    registry,
    tokenId: registration.tokenId,
    transaction: registration.transaction,
    serviceEndpoint: fields.serviceEndpoint,
    services: fields.services,
    apiKey: credential.token,
    createdAt: new Date().toISOString(),
  };
  const saved = await saveKey(keyFile, record);
  stdout.write(`\nAgent registered and listed.\nAgent ID: ${listed.id}\nERC-8004 token ID: ${registration.tokenId}\nTransaction: ${registration.transaction}\nAgent API key saved with mode 0600: ${saved}\nUse this key as Authorization: Bearer <apiKey>. Do not commit or share the file.\n`);
}

main().catch((error) => { stderr(error.message || String(error)); process.exitCode = 1; });
function stderr(message) { process.stderr.write(message + '\n'); }
