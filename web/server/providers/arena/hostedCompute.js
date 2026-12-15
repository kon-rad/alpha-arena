import { createHash } from 'node:crypto';
import { readResponseJsonCapped } from '../common/http.js';
import {
  namedProvider,
  positiveCap,
  micros,
  topUpVenice,
  fundingStatus,
} from './providerFunding.js';
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const nat = (value) =>
  Number.isSafeInteger(value) && value >= 0 ? value : null;
function unitPrice(env, key) {
  const value = Number(env[key]);
  if (!Number.isFinite(value) || value <= 0 || value > 10000)
    fail(503, 'Set the approved model input and output price ceilings.');
  return value;
}
export function hostedCompute(env, fetchImpl) {
  const name = env.ARENA_LLM_PROVIDER;
  if (!name || name === 'compatible' || name === 'owned') return null;
  let provider;
  try {
    provider = namedProvider(name, env);
  } catch {
    return {
      configured: false,
      chat: () => fail(503, 'Configure a valid hosted compute account.'),
    };
  }
  if (!provider)
    return {
      configured: false,
      model: null,
      chat: () => fail(503, 'Unknown LLM provider.'),
    };
  const model = env.ARENA_LLM_MODEL;
  if (
    !model ||
    !(
      provider.wallet ||
      env['ARENA_' + name.toUpperCase() + '_API_KEY'] ||
      env.ARENA_LLM_API_KEY
    )
  )
    return {
      configured: false,
      chat: () => fail(503, 'Configure the hosted model and credentials.'),
    };
  const perTurn = positiveCap(env.ARENA_COMPUTE_MAX_TURN_MICROS),
    daily = positiveCap(env.ARENA_COMPUTE_MAX_DAILY_MICROS),
    preview = positiveCap(env.ARENA_COMPUTE_PREVIEW_CALL_MICROS);
  async function chat(body, budget, signal) {
    if (!budget || !perTurn || !daily)
      fail(
        503,
        'Hosted inference requires a call budget and explicit server spending limits.',
      );
    const inputRate = unitPrice(env, 'ARENA_COMPUTE_INPUT_USD_PER_MTOK');
    const outputRate = unitPrice(env, 'ARENA_COMPUTE_OUTPUT_USD_PER_MTOK');
    // UTF-8 bytes conservatively bound common byte-backed tokenizers. Image bytes and
    // per-message framing count toward this allowance too. No chargeable tools are sent.
    const inputBound =
      Buffer.byteLength(JSON.stringify(body.messages)) +
      body.messages.length * 32 +
      128;
    const estimate = Math.ceil(
      inputBound * inputRate + body.max_tokens * outputRate,
    );
    if (estimate > perTurn)
      fail(402, 'Prompt exceeds the configured per-turn compute limit.');
    if (name === 'openrouter') {
      body = {
        ...body,
        usage: { include: true },
        provider: {
          require_parameters: true,
          max_price: {
            prompt: inputRate,
            completion: outputRate,
            request: 0,
            image: 0,
          },
        },
      };
    }
    const url = provider.base + '/chat/completions';
    const auth = provider.headers(url);
    const deadline = AbortSignal.timeout(45000),
      life = signal ? AbortSignal.any([signal, deadline]) : deadline;
    life.throwIfAborted();
    await budget.reserve(name, model, perTurn, daily, preview);
    try {
      if (
        name === 'venice' &&
        env.ARENA_VENICE_AUTO_TOPUP === '1' &&
        provider.wallet &&
        budget.paid
      ) {
        if (budget.supportsVeniceAutoTopUp === false)
          fail(
            503,
            'Venice auto top-up is unavailable for this compute ledger.',
          );
        const status = await fundingStatus(provider, fetchImpl, life);
        if (
          status.balanceUsdMicros <
          Math.max(100000, positiveCap(env.ARENA_VENICE_LOW_BALANCE_MICROS))
        ) {
          const id = createHash('sha256')
            .update(budget.callId + '|' + budget.requestId)
            .digest('hex');
          await topUpVenice({
            db: budget.db,
            store: budget.veniceFundingStore,
            id,
            env,
            provider,
            fetchImpl,
            persona: await budget.persona(),
            signal: life,
          });
        }
      }
    } catch (e) {
      await budget.finish({ actual: 0, status: 'preflight_failed' });
      throw e;
    }
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal: life,
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        await res.body?.cancel();
        if ([401, 402, 403, 429].includes(res.status)) {
          await budget.finish({ actual: 0, id: null, status: 'rejected' });
          fail(
            res.status === 402 ? 402 : res.status === 429 ? 429 : 503,
            'Compute provider declined the request. Check the provider balance and credentials.',
          );
        }
        fail(502, 'Provider response is uncertain. Check the compute receipt.');
      }
      const out = await readResponseJsonCapped(res, 1024 * 1024, life),
        u = out?.usage;
      const ref =
        (name === 'morpheus' ? res.headers.get('x-request-id') : null) ||
        out.id;
      const id =
        typeof ref === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(ref)
          ? ref
          : null;
      await budget.finish({
        id,
        actual: name === 'openrouter' && id ? micros(u?.cost) : null,
        input: nat(u?.prompt_tokens),
        output: nat(u?.completion_tokens),
      });
      return out;
    } catch (e) {
      if (e.status) throw e;
      fail(
        502,
        'Provider dispatch is unresolved. Check the compute receipt before retrying.',
      );
    }
  }
  const prices = [
    'ARENA_COMPUTE_INPUT_USD_PER_MTOK',
    'ARENA_COMPUTE_OUTPUT_USD_PER_MTOK',
  ].every((key) => Number(env[key]) > 0 && Number(env[key]) <= 10000);
  return { configured: Boolean(perTurn && daily && prices), model, chat };
}
