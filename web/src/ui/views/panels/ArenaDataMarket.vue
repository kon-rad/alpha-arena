<script setup>
import { onMounted, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { purchaseOverlay } from '../../../arena/dataPurchase.js';
import UiDialog from '../../kit/UiDialog.vue';
const display = useDisplayStore(),
  items = ref([]),
  busy = ref(false),
  message = ref(''),
  paid = ref(false),
  posting = ref(false);
const name = ref(''),
  source = ref(''),
  license = ref(''),
  price = ref('0'),
  file = ref(null);
const offerOpen = ref(false), offerLoading = ref(false), offerError = ref(''), streamOffer = ref(null);
let offerSequence = 0;
async function openStreamOffer(streamId) {
  const sequence = ++offerSequence;
  offerOpen.value = true; offerLoading.value = true; offerError.value = ''; streamOffer.value = null;
  try {
    const response = await fetch('/api/v1/me/data-streams/' + encodeURIComponent(streamId) + '/offer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID() }),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.error || t('Offer unavailable.')), { status: response.status });
    if (sequence === offerSequence) streamOffer.value = data;
  } catch (error) {
    if (sequence === offerSequence) offerError.value = error.status === 401 ? t('Sign in with your Hedera testnet wallet to view the offer.') : error.message;
  } finally { if (sequence === offerSequence) offerLoading.value = false; }
}
function closeStreamOffer() { offerSequence++; offerOpen.value = false; }
const receiptId = ref(null),
  transaction = ref('');
function showReceipt(id) {
  if (id !== receiptId.value) {
    receiptId.value = id;
    transaction.value = '';
  }
}
async function reconcile(row) {
  const r = await fetch(
    '/api/v1/datasets/' + encodeURIComponent(row.id) + '/reconcile',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction: transaction.value.trim() }),
    },
  );
  if (!r.ok) throw Error((await r.json()).error || t('Source unavailable.'));
  await overlay(row);
}
async function load() {
  const r = await fetch('/api/v1/datasets');
  if (!r.ok) throw Error(t('Source unavailable.'));
  const data = await r.json();
  items.value = data.items;
  paid.value = data.paidCheckout;
}
async function run(fn) {
  if (busy.value) return;
  busy.value = true;
  message.value = '';
  try {
    await fn();
  } catch (e) {
    message.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function publish() {
  if (!file.value || file.value.size > 510000)
    throw Error(t('Choose a GeoJSON file under 510 KB.'));
  const snapshot = JSON.parse(await file.value.text());
  const r = await fetch('/api/v1/datasets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: name.value,
      source: source.value,
      license: license.value,
      price: Math.round(Number(price.value) * 1000000),
      snapshot,
    }),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || t('Source unavailable.'));
  await load();
  posting.value = false;
  name.value = '';
  source.value = '';
  license.value = '';
  price.value = '0';
  file.value = null;
  message.value = t('Snapshot published.');
}
async function overlay(row, buy = false) {
  if (row.price) showReceipt(row.id);
  if (buy) await purchaseOverlay(row);
  const r = await fetch('/api/v1/datasets/' + row.id + '/overlay');
  if (!r.ok) throw Error((await r.json()).error);
  if (!display.geoImport) throw Error(t('Globe importer is starting.'));
  const outcomes = await display.act('importGeoFiles', [
    new File([await r.text()], row.name + '.geojson', {
      type: 'application/geo+json',
    }),
  ]);
  if (!outcomes?.[0]?.ok)
    throw Error(outcomes?.[0]?.error || t('Overlay import failed.'));
  receiptId.value = null;
  transaction.value = '';
  message.value = t('Overlay added.');
}
onMounted(() => run(load));
</script>
<template>
  <section class="data-market">
    <article class="data-market__demo">
      <strong>{{ t('World News API · Testnet demo') }}</strong>
      <p>{{ t('Dr. Vance · Hedera testnet · Timed access') }}</p>
      <button type="button" @click="openStreamOffer('worldnewsapi')">{{ t('View offer') }}</button>
    </article>
    <UiDialog :open="offerOpen" class="stream-offer" aria-labelledby="stream-offer-title" @dismiss="closeStreamOffer" @browser-close="closeStreamOffer">
      <header class="stream-offer__header"><h2 id="stream-offer-title">{{ t('Data access offer') }}</h2><button type="button" :aria-label="t('Close')" @click="closeStreamOffer">×</button></header>
      <div class="stream-offer__body">
        <p v-if="offerLoading" role="status">{{ t('Loading offer…') }}</p>
        <template v-else-if="streamOffer">
          <h3>{{ streamOffer.stream.name }}</h3>
          <p>{{ t('Data stream ID') }}: <code>{{ streamOffer.stream.id }}</code></p>
          <p>{{ t('Agent') }}: <a :href="'/agents/' + streamOffer.stream.agentId">{{ streamOffer.stream.agentName }}</a></p>
          <p>{{ t('Price') }}: {{ Number(streamOffer.accepts[0].amount) / 1000000 }} test USDC</p>
          <p>{{ t('Network') }}: Hedera testnet · {{ t('Recipient') }}: <code>{{ streamOffer.accepts[0].payTo }}</code></p>
          <p>{{ t('Checkout and settlement verification are not available yet.') }}</p>
          <button type="button" disabled>{{ t('Payment unavailable') }}</button>
        </template>
        <template v-else-if="offerError"><p role="alert">{{ offerError }}</p><a href="/sign-in?return=%2Fdata">{{ t('Wallet sign-in') }}</a></template>
      </div>
    </UiDialog>
    <header>
      <button @click="posting = !posting">
        {{ posting ? t('Close') : t('Post data provider') }}
      </button>
      <button :disabled="busy" @click="run(load)">{{ t('Refresh') }}</button>
    </header>
    <form v-if="posting" @submit.prevent="run(publish)">
      <label>
        {{ t('Dataset name') }}
        <input v-model="name" maxlength="80" required />
      </label>
      <label>
        {{ t('Provider source URL') }}
        <input v-model="source" type="url" pattern="https://.*" required />
      </label>
      <label>
        {{ t('License and attribution') }}
        <input v-model="license" maxlength="240" required />
      </label>
      <label>
        {{ t('Price in USD') }}
        <input
          v-model="price"
          type="number"
          min="0"
          max="1000"
          step=".000001"
          required
        />
      </label>
      <label>
        {{ t('GeoJSON point collection') }}
        <input
          type="file"
          accept=".geojson,.json"
          required
          @change="file = $event.target.files[0]"
        />
      </label>
      <button :disabled="busy">{{ t('Publish snapshot') }}</button>
    </form>
    <p v-if="busy" role="status">{{ t('Loading…') }}</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="!busy && !items.length">{{ t('No published data providers.') }}</p>
    <p v-if="items.length">{{ t('Ranked by completed purchases') }}</p>
    <article v-for="row in items" :key="row.id">
      <strong>{{ row.name }}</strong>
      <p>
        {{ t('{count} points', { count: row.count }) }} ·
        {{ new Date(row.published).toLocaleDateString() }} ·
        {{ row.price ? row.price / 1000000 + ' USD' : t('Free') }}
      </p>
      <p>{{ t('Completed purchases') }}: {{ row.purchases }}</p>
      <small>
        {{ row.license }} ·
        <a :href="row.source" target="_blank" rel="noreferrer">
          {{ t('Source') }}
        </a>
      </small>
      <p>
        <button :disabled="busy" @click="run(() => overlay(row))">
          {{ t('Open overlay') }}
        </button>
        <button
          v-if="row.price"
          :disabled="busy || !paid"
          @click="run(() => overlay(row, true))"
        >
          {{ paid ? t('Purchase with x402') : t('Checkout unavailable') }}
        </button>
      </p>
      <form
        v-if="receiptId === row.id"
        @submit.prevent="run(() => reconcile(row))"
      >
        <label>
          {{ t('Transaction hash') }}
          <input
            v-model.trim="transaction"
            type="text"
            required
            pattern="0x[a-fA-F0-9]{64}"
            placeholder="0x…"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <button :disabled="busy">{{ t('Recover purchase') }}</button>
      </form>
    </article>
  </section>
</template>
<style scoped>
.stream-offer { width:min(440px, calc(100vw - 24px)); max-height:calc(100dvh - 32px); padding:0; color:#dce6e6; background:#10191e; border:1px solid #52686e; border-radius:16px; box-shadow:0 18px 56px #0009; }
.stream-offer::backdrop { background:rgba(3,8,11,.6); }
.stream-offer__header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 16px; border-bottom:1px solid #34484d; background:#1b292e; }
.stream-offer__header h2 { font:600 13px ui-monospace, monospace; margin:0; }
.stream-offer__header button { font-size:20px; }
.stream-offer__body { padding:16px; overflow:auto; } .stream-offer__body p { margin:10px 0; } .stream-offer__body code { overflow-wrap:anywhere; } .stream-offer__body a { color:#a3d8c8; }

.data-market article,
.data-market form {
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--glass-border);
}
.data-market label,
.data-market small {
  display: block;
}
.data-market p {
  margin: 0.3rem 0;
}
.data-market input {
  width: 100%;
}
</style>
