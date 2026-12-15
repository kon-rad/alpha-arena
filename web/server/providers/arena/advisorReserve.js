import { networks, splitSettings } from './callBilling.js';
import { readResponseJsonCapped } from '../common/http.js';

// Report the configured reserve address's holdings. A shared wallet may serve multiple personas.
function configuredWallet(personaId, env) {
  const settings = splitSettings(env);
  const split = settings?.splits.get(personaId);
  const net = networks[env.ARENA_CALL_NETWORK];
  if (!net) return null;
  let address = split?.reserve;
  if (!address) {
    try {
      const wallets = JSON.parse(env.ARENA_ADVISOR_WALLETS_JSON || '{}');
      address = wallets[personaId];
    } catch {}
  }
  if (!/^0x[0-9a-f]{40}$/i.test(address) || /^0x0{40}$/i.test(address))
    return null;
  return { network: env.ARENA_CALL_NETWORK, token: net.asset, address };
}
export function leaderboardWalletReader(env = process.env, fetchImpl = fetch) {
  const cache = new Map();
  return function walletFor(personaId) {
    const wallet = configuredWallet(personaId, env);
    if (!wallet) return { status: 'unconfigured' };
    const key = wallet.network + ':' + wallet.address.toLowerCase();
    const cached = cache.get(key);
    if (cached && cached.until > Date.now()) return cached.result;
    const result = readWallet(wallet, fetchImpl);
    cache.set(key, { result, until: Date.now() + 30000 });
    return result;
  };
}
export async function advisorReserve(personaId, env, fetchImpl, signal) {
  const wallet = configuredWallet(personaId, env);
  return wallet
    ? readWallet(wallet, fetchImpl, signal)
    : { status: 'unconfigured' };
}
async function readWallet(wallet, fetchImpl, signal) {
  const deadline = AbortSignal.timeout(4000);
  const life = signal ? AbortSignal.any([signal, deadline]) : deadline;
  async function read(path) {
    const response = await fetchImpl(
      networks[wallet.network].mirror + '/api/v1/accounts/' + path,
      { signal: life, redirect: 'error' },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw Error('Mirror unavailable');
    }
    return readResponseJsonCapped(response, 65536, life);
  }
  try {
    const account = await read(wallet.address);
    if (account.deleted || !/^0\.0\.[1-9]\d*$/.test(account.account))
      throw Error('Invalid account');
    const page = await read(
      account.account + '/tokens?token.id=' + wallet.token,
    );
    const token = page.tokens?.find((row) => row.token_id === wallet.token);
    if (!Number.isSafeInteger(token?.balance) || token.balance < 0)
      throw Error('Missing token balance');
    return {
      ...wallet,
      status: 'observed',
      balanceUsdcMicros: token.balance,
      readAt: new Date().toISOString(),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ...wallet, status: 'unavailable' };
  }
}
