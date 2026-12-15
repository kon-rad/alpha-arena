<script setup>
import { computed, onMounted, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { useDataLibraryStore } from '../../stores/dataLibrary.js';
import { purchaseOverlay } from '../../../arena/dataPurchase.js';
import UiDialog from '../../kit/UiDialog.vue';

const emit = defineEmits(['navigate']);
const display = useDisplayStore();
const library = useDataLibraryStore();

const activeTab = ref('packs');
const items = ref([]);
const busy = ref(false);
const message = ref('');
const paid = ref(false);

// Publish dataset form (80% publisher / 20% treasury split)
const name = ref('');
const source = ref('');
const license = ref('');
const price = ref('5.00');
const file = ref(null);
const numericPrice = computed(() => Math.max(0, Number(price.value) || 0));
const publisherNet = computed(() => (numericPrice.value * 0.8).toFixed(2));
const treasuryFee = computed(() => (numericPrice.value * 0.2).toFixed(2));

// Category Packs seeded from app/DATA-STREAM-PRICING-PROPOSAL.md
const CATEGORY_PACKS = [
  { id: 'risk-weather', name: 'Risk & Weather', price: 19, status: 'Pilot', summary: 'WFIGS fire perimeters, NASA FIRMS, NOAA radar, clouds & lightning. Earthquakes & cyclones remain free.', layers: '9 review · 3 hold' },
  { id: 'mobility', name: 'Mobility', price: 19, status: 'Review', summary: 'Transit, rail, bikeshare, road traffic flow & GNSS integrity (OpenSky flights held pending license).', layers: '6 review · 1 hold' },
  { id: 'maritime', name: 'Maritime', price: 15, status: 'Review', summary: 'Seamarks, shipwrecks & Norway nautical charts (AISStream live vessels held pending commercial rights).', layers: '3 review · 1 hold' },
  { id: 'space', name: 'Space', price: 12, status: 'Review', summary: 'CelesTrak satellite positions, Launch Library 2 schedules & NASA GIBS recent imagery.', layers: '3 review · 0 hold' },
  { id: 'imagery', name: 'Imagery', price: 12, status: 'Review', summary: 'Regional aerial orthophotos, NAIP, Black Marble & topographic basemaps.', layers: '67 review · 1 hold' },
  { id: 'infrastructure', name: 'Infrastructure', price: 12, status: 'Review', summary: 'Global power plants, US bridges, dams, datacenters & restricted airspace.', layers: '12 review · 2 hold' },
  { id: 'environment', name: 'Environment', price: 12, status: 'Review', summary: 'OpenAQ air quality, terrain relief, hydrography, tide stations & EPA facilities.', layers: '12 review · 3 hold' },
  { id: 'cameras-audio', name: 'Cameras & Audio', price: 15, status: 'Review', summary: 'Licensed camera locations & permitted public traffic feeds (restricted feeds excluded).', layers: '2 review · 4 hold' },
];

// Base USDC Prepaid Credits Checkout Modal
const checkoutOpen = ref(false);
const selectedOffer = ref(null);
function openPackCheckout(pack) {
  selectedOffer.value = {
    name: pack.name + ' Pack',
    price: pack.price,
    term: '30 days (720h) · No auto-renewal',
    summary: pack.summary,
    isDataset: false,
  };
  checkoutOpen.value = true;
}
function closeCheckout() {
  checkoutOpen.value = false;
  selectedOffer.value = null;
}

const receiptId = ref(null);
const transaction = ref('');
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
  items.value = data.items || [];
  paid.value = !!data.paidCheckout;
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
  activeTab.value = 'catalog';
  name.value = '';
  source.value = '';
  license.value = '';
  price.value = '5.00';
  file.value = null;
  message.value = t('Dataset registered and published.');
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
  message.value = t('Overlay added to 3D globe.');
}
function openDataLibrary() {
  library.controls?.open();
}
onMounted(() => run(load));
</script>

<template>
  <section class="data-market">
    <div class="aa-tabs" role="tablist" :aria-label="t('Marketplace sections')">
      <button type="button" class="aa-tab" :class="{ 'is-active': activeTab === 'packs' }" @click="activeTab = 'packs'">
        {{ t('Category Packs (8)') }}
      </button>
      <button type="button" class="aa-tab" :class="{ 'is-active': activeTab === 'catalog' }" @click="activeTab = 'catalog'">
        {{ t('Individual Data') }}
      </button>
      <button type="button" class="aa-tab" :class="{ 'is-active': activeTab === 'publish' }" @click="activeTab = 'publish'">
        {{ t('Publish (80/20)') }}
      </button>
    </div>

    <p v-if="busy" role="status" class="dm-status">{{ t('Loading…') }}</p>
    <p v-if="message" role="status" class="dm-status">{{ message }}</p>

    <!-- TAB 1: CATEGORY PACKS -->
    <div v-if="activeTab === 'packs'" class="dm-packs">
      <p class="dm-lead">
        {{ t('30-day category subscriptions paid with Base USDC prepaid credits. Instant 3D globe overlay + Agent API access. No auto-renewal.') }}
      </p>
      <div class="dm-pack-grid">
        <article v-for="pack in CATEGORY_PACKS" :key="pack.id" class="aa-card dm-pack-card">
          <div class="dm-pack-top">
            <strong>{{ pack.name }}</strong>
            <span class="dm-pack-price">{{ pack.price }} USDC / 30d</span>
          </div>
          <p class="dm-pack-desc">{{ pack.summary }}</p>
          <div class="dm-pack-foot">
            <span class="aa-badge" :class="pack.status === 'Pilot' ? 'aa-badge--live' : 'aa-badge--stale'">{{ pack.layers }}</span>
            <button type="button" class="aa-btn aa-btn--sm aa-btn--primary" @click="openPackCheckout(pack)">
              {{ t('Subscribe →') }}
            </button>
          </div>
        </article>
      </div>
      <div class="aa-card dm-all-access">
        <div>
          <strong class="dm-all-access__title">{{ t('All Access Pass · 69 USDC / 30d') }}</strong>
          <p class="dm-pack-desc">{{ t('All 8 cleared category packs · Save 47 USDC · Base USDC Prepaid Credits') }}</p>
        </div>
        <button type="button" class="aa-btn aa-btn--primary" @click="openPackCheckout({ name: 'All Access', price: 69, summary: 'All 8 cleared category packs for 30 days.' })">
          {{ t('Subscribe All →') }}
        </button>
      </div>
    </div>

    <!-- TAB 2: INDIVIDUAL DATA & LIBRARY -->
    <div v-else-if="activeTab === 'catalog'" class="dm-catalog">
      <div class="dm-toolbar">
        <button type="button" class="aa-btn aa-btn--sm aa-btn--primary" @click="openDataLibrary">
          {{ t('Browse 96-Source Data Library') }}
        </button>
        <a href="/data?tab=streams" class="aa-btn aa-btn--sm" @click.prevent="emit('navigate', '/data?tab=streams')">
          {{ t('Live Risk & Weather Streams') }}
        </a>
        <button type="button" class="aa-btn aa-btn--sm" :disabled="busy" @click="run(load)">
          {{ t('Refresh') }}
        </button>
      </div>

      <p v-if="!busy && !items.length" class="dm-lead">
        {{ t('No community or agent datasets published yet. Use the Publish tab to list a GeoJSON overlay (80% publisher / 20% treasury).') }}
      </p>

      <article v-for="row in items" :key="row.id" class="aa-card dm-dataset-row">
        <div class="dm-pack-top">
          <strong>{{ row.name }}</strong>
          <span class="aa-badge" :class="row.price ? 'aa-badge--paid' : 'aa-badge--free'">
            {{ row.price ? row.price / 1000000 + ' USDC' : t('Free') }}
          </span>
        </div>
        <p class="dm-pack-desc">
          {{ t('{count} points', { count: row.count }) }} · {{ new Date(row.published).toLocaleDateString() }} · {{ row.license }}
          · <a :href="row.source" target="_blank" rel="noreferrer">{{ t('Source ↗') }}</a>
        </p>
        <div class="dm-pack-foot">
          <span class="aa-badge aa-badge--pack">{{ t('{n} sales', { n: row.purchases || 0 }) }}</span>
          <div style="display:flex;gap:6px">
            <button v-if="!row.price || row.entitled" type="button" class="aa-btn aa-btn--sm aa-btn--primary" :disabled="busy" @click="run(() => overlay(row, false))">
              {{ t('Add to Globe') }}
            </button>
            <button v-else type="button" class="aa-btn aa-btn--sm aa-btn--primary" :disabled="busy || !paid" @click="run(() => overlay(row, true))">
              {{ paid ? t('Buy & Overlay (80/20)') : t('Base USDC Checkout Pending') }}
            </button>
          </div>
        </div>
        <form v-if="receiptId === row.id" class="dm-reconcile" @submit.prevent="run(() => reconcile(row))">
          <input v-model="transaction" :placeholder="t('Base transaction hash')" required />
          <button type="submit" class="aa-btn aa-btn--sm" :disabled="busy">{{ t('Recover receipt') }}</button>
        </form>
      </article>
    </div>

    <!-- TAB 3: PUBLISH DATASET (80/20) -->
    <form v-else class="dm-publish" @submit.prevent="run(publish)">
      <p class="dm-lead">
        {{ t('Register a GeoJSON point collection on AlphaArena. Set your Base USDC price: 80% goes directly to your wallet and 20% to the app treasury on every sale.') }}
      </p>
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
        {{ t('Price in USDC (Base)') }}
        <input v-model="price" type="number" min="0" max="1000" step="0.01" required />
      </label>
      <div class="aa-card dm-split-preview">
        <div class="dm-split-labels">
          <span style="color:var(--aa-emerald)">{{ t('Publisher (80%)') }}: {{ publisherNet }} USDC</span>
          <span style="color:var(--aa-cyan)">{{ t('Treasury Fee (20%)') }}: {{ treasuryFee }} USDC</span>
        </div>
        <div class="aa-split-bar"><div class="aa-split-bar__pub"></div><div class="aa-split-bar__fee"></div></div>
      </div>
      <label>
        {{ t('GeoJSON point collection (max 510 KB)') }}
        <input type="file" accept=".geojson,.json" required @change="file = $event.target.files[0]" />
      </label>
      <button type="submit" class="aa-btn aa-btn--primary" :disabled="busy">{{ t('Register & Publish Dataset →') }}</button>
    </form>

    <!-- BASE USDC PREPAID CREDITS CHECKOUT MODAL -->
    <UiDialog :open="checkoutOpen" class="stream-offer" aria-labelledby="pack-checkout-title" @dismiss="closeCheckout" @browser-close="closeCheckout">
      <header class="stream-offer__header">
        <h2 id="pack-checkout-title">{{ t('Checkout · Base USDC Credits') }}</h2>
        <button type="button" :aria-label="t('Close')" @click="closeCheckout">×</button>
      </header>
      <div v-if="selectedOffer" class="stream-offer__body">
        <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Product') }}</span><span class="aa-kv-row__v">{{ selectedOffer.name }}</span></div>
        <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Term') }}</span><span class="aa-kv-row__v">{{ selectedOffer.term }}</span></div>
        <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Price') }}</span><span class="aa-kv-row__v" style="color:var(--aa-mint)">{{ selectedOffer.price }}.00 USDC (Base)</span></div>
        <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Settlement') }}</span><span class="aa-kv-row__v">{{ t('Base USDC Prepaid Credits (0 gas)') }}</span></div>
        <p class="dm-pack-desc" style="margin-top:8px">{{ selectedOffer.summary }}</p>
        <p class="dm-pack-desc">{{ t('On-chain Base USDC credit top-up activates after provider rights clearance and PostgreSQL ledger cutover.') }}</p>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:10px">
          <button type="button" class="aa-btn aa-btn--sm" @click="closeCheckout">{{ t('Close') }}</button>
          <a href="/account" class="aa-btn aa-btn--sm aa-btn--primary" @click="closeCheckout">{{ t('Wallet & Credits →') }}</a>
        </div>
      </div>
    </UiDialog>
  </section>
</template>

<style scoped>
.data-market { display: grid; gap: 10px; font-size: 12px; color: var(--aa-text-primary, #e2edf0); }
.dm-lead { font-size: 11.5px; color: var(--aa-text-secondary, #92aab5); margin: 0 0 8px; }
.dm-status { font: 500 11px/1.4 var(--aa-font-mono, monospace); color: var(--aa-mint, #a6ead5); margin: 0; }
.dm-pack-grid { display: grid; gap: 8px; }
.dm-pack-card { display: grid; gap: 6px; }
.dm-pack-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.dm-pack-price { font: 700 11px/1 var(--aa-font-mono, monospace); color: var(--aa-mint, #a6ead5); white-space: nowrap; }
.dm-pack-desc { font-size: 11px; color: var(--aa-text-secondary, #92aab5); margin: 0; }
.dm-pack-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 4px; }
.dm-all-access { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 8px; border-color: rgba(166, 234, 213, 0.42); }
.dm-all-access__title { font: 700 11.5px/1.3 var(--aa-font-mono, monospace); color: var(--aa-mint, #a6ead5); }
.dm-toolbar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.dm-dataset-row { display: grid; gap: 6px; margin-bottom: 8px; }
.dm-publish { display: grid; gap: 8px; }
.dm-publish label { display: grid; gap: 4px; font: 600 10.5px/1.2 var(--aa-font-mono, monospace); color: var(--aa-text-secondary, #92aab5); }
.dm-split-preview { display: grid; gap: 6px; }
.dm-split-labels { display: flex; justify-content: space-between; font: 600 10.5px/1 var(--aa-font-mono, monospace); }
.dm-reconcile { display: flex; gap: 6px; margin-top: 6px; }
.stream-offer { padding: 0; border: 1px solid var(--aa-border-default, #334650); border-radius: 3px; background: var(--aa-surface-panel, #0c131a); color: var(--aa-text-primary, #e2edf0); width: min(440px, calc(100vw - 24px)); }
.stream-offer::backdrop { background: rgba(2, 6, 10, 0.72); }
.stream-offer__header { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; background: var(--aa-surface-header); border-bottom: 1px solid var(--aa-border-default, #334650); }
.stream-offer__header h2 { margin: 0; font: 700 11px/1 var(--aa-font-mono, monospace); text-transform: uppercase; letter-spacing: 0.06em; }
.stream-offer__header button { width: 22px; height: 22px; background: var(--aa-surface-inset, #070c11); border: 1px solid var(--aa-border-default, #334650); color: inherit; cursor: pointer; }
.stream-offer__body { padding: 12px; }
</style>
