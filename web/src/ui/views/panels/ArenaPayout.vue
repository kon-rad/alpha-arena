<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../../../i18n/index.js';
const props = defineProps({ personaId: { type: String, required: true } });
const snapshot = ref(null),
  busy = ref(false),
  error = ref(''),
  opened = ref(false);
const saved = ref(null),
  controller = new AbortController();
const path =
  '/api/v1/agents/' + encodeURIComponent(props.personaId) + '/payout';
const key = () =>
  [
    'arena.release',
    props.personaId,
    snapshot.value.chainId,
    snapshot.value.receiver,
  ].join(':');
const hashPattern = /^0x[\da-f]{64}$/i,
  addressPattern = /^0x[\da-f]{40}$/i;
const releaseSelector = '0x86d1a69f';
let walletRevision = 0,
  receiptTimer;
const walletChanged = () => walletRevision++;
onMounted(() => {
  receiptTimer = setInterval(() => {
    if (opened.value && waiting.value && !document.hidden) run(refresh);
  }, 8000);
  for (const event of ['accountsChanged', 'chainChanged'])
    window.ethereum?.on?.(event, walletChanged);
});
onBeforeUnmount(() => {
  controller.abort();
  clearInterval(receiptTimer);
  for (const event of ['accountsChanged', 'chainChanged'])
    window.ethereum?.removeListener?.(event, walletChanged);
});
function amount(value) {
  const n = BigInt(value),
    tail = (n % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (n / 1000000n).toLocaleString() + (tail ? '.' + tail : '') + ' USDC';
}
const label = (role) =>
  ({
    owner: t('Owner'),
    reserve: t('Compute reserve'),
    treasury: t('Platform treasury'),
  })[role];
async function read(hash = '') {
  const res = await fetch(path + (hash ? '/' + hash : ''), {
    signal: controller.signal,
    cache: 'no-store',
  });
  if (!res.ok) throw Error(t('Source unavailable.'));
  const data = await res.json();
  if (
    ![295, 296].includes(data.chainId) ||
    !addressPattern.test(data.receiver) ||
    data.transaction?.to?.toLowerCase() !== data.receiver ||
    data.transaction?.data !== releaseSelector ||
    data.transaction?.value !== '0x0'
  )
    throw Error(t('Source unavailable.'));
  return data;
}
function remember(value, storageKey = key()) {
  saved.value = value;
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {}
}
async function refresh() {
  const base = await read();
  snapshot.value = base;
  if (!saved.value) {
    try {
      const stored = JSON.parse(localStorage.getItem(key()));
      if (hashPattern.test(stored?.hash) && addressPattern.test(stored?.from))
        saved.value = stored;
    } catch {}
  }
  if (saved.value) {
    const data = await read(saved.value.hash);
    if (
      data.receipt?.sender &&
      data.receipt.sender.toLowerCase() !== saved.value.from.toLowerCase()
    )
      throw Error(t('Release sender mismatch.'));
    snapshot.value = data;
  }
}
async function run(fn) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    if (!controller.signal.aborted) error.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function distribute() {
  const wallet = window.ethereum;
  if (!wallet?.request) throw Error(t('Connect wallet'));
  const previous = snapshot.value;
  await refresh();
  const next = snapshot.value;
  if (
    next.receiver !== previous.receiver ||
    next.chainId !== previous.chainId ||
    next.pending === '0' ||
    (saved.value && !['confirmed', 'reverted'].includes(next.receipt?.status))
  )
    return;
  const [from] = await wallet.request({ method: 'eth_requestAccounts' });
  const revision = walletRevision;
  const [chain, [current], identity] = await Promise.all([
    wallet.request({ method: 'eth_chainId' }),
    wallet.request({ method: 'eth_accounts' }),
    fetch('/api/v1/auth/session', {
      signal: controller.signal,
      cache: 'no-store',
    }).then((res) => {
      if (!res.ok) throw Error(t('Source unavailable.'));
      return res.json();
    }),
  ]);
  if (controller.signal.aborted) return;
  if (
    revision !== walletRevision ||
    !addressPattern.test(from) ||
    from.toLowerCase() !== current?.toLowerCase() ||
    Number(chain) !== next.chainId ||
    (identity.authenticated &&
      from.toLowerCase() !== identity.address?.toLowerCase())
  )
    throw Error(t('Select the matching Hedera network and account.'));
  const storageKey = key();
  const hash = await wallet.request({
    method: 'eth_sendTransaction',
    params: [
      {
        to: next.receiver,
        from,
        data: releaseSelector,
        value: '0x0',
        chainId: '0x' + next.chainId.toString(16),
      },
    ],
  });
  if (!hashPattern.test(hash)) throw Error(t('Invalid transaction hash.'));
  remember({ hash, from }, storageKey);
  if (!controller.signal.aborted) await refresh();
}
const waiting = computed(
  () =>
    saved.value &&
    !['confirmed', 'reverted'].includes(snapshot.value?.receipt?.status),
);
</script>
<template>
  <details
    class="split-payout"
    @toggle="
      opened = $event.target.open;
      if (opened && !snapshot) run(refresh);
    "
  >
    <summary>{{ t('Call payouts') }}</summary>
    <p v-if="busy" role="status">{{ t('Loading…') }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="snapshot">
      <small>{{ snapshot.network }} · {{ snapshot.payTo }}</small>
      <dl>
        <div>
          <dt>{{ t('Gross received') }}</dt>
          <dd>{{ amount(snapshot.gross) }}</dd>
        </div>
        <div>
          <dt>{{ t('Paid out') }}</dt>
          <dd>{{ amount(snapshot.released) }}</dd>
        </div>
      </dl>
      <section v-for="row in snapshot.recipients" :key="row.wallet">
        <strong>
          {{ row.roles.map(label).join(' / ') }} · {{ row.percent }}%
        </strong>
        <code>{{ row.wallet }}</code>
        <div>
          {{ t('Pending') }} {{ amount(row.pending) }} · {{ t('Paid out') }}
          {{ amount(row.released) }}
        </div>
      </section>
      <p>{{ t('Your wallet pays the Hedera network fee.') }}</p>
      <button
        type="button"
        :disabled="busy || waiting || snapshot.pending === '0'"
        @click="run(distribute)"
      >
        {{ t('Release to recipients') }}
      </button>
      <div v-if="saved">
        <small>{{ t('Transaction hash') }}</small>
        <code>{{ saved.hash }}</code>
        <p role="status">
          {{
            snapshot.receipt?.status === 'confirmed'
              ? t('Release confirmed')
              : snapshot.receipt?.status === 'reverted'
                ? t('Release reverted')
                : t('Pending')
          }}
          <span v-if="snapshot.receipt?.status === 'confirmed'">
            · {{ amount(snapshot.receipt.distributed) }}
          </span>
        </p>
      </div>
    </template>
    <button type="button" :disabled="busy" @click="run(refresh)">
      {{ t('Refresh') }}
    </button>
  </details>
</template>
<style scoped>
.split-payout {
  margin: 8px 0;
  padding: 6px 0;
  border-block: 1px solid #425258;
  color: #cfddda;
  font: 10px/1.4 var(--font-mono);
}
summary,
button {
  cursor: pointer;
}
section,
dl {
  margin: 5px 0;
}
dl > div {
  display: flex;
  justify-content: space-between;
}
code {
  display: block;
  overflow-wrap: anywhere;
  color: #99b6ad;
}
dd,
p {
  margin: 3px 0;
}
button {
  margin: 3px;
  padding: 3px 5px;
  background: #20322e;
  color: inherit;
  border: 1px solid #546a61;
  font: inherit;
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
