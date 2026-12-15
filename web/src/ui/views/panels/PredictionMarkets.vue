<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';

const props = defineProps({ active: Boolean });
const categories = [
  ['weather', 'All'], ['temperature', 'Temperature'], ['precipitation', 'Precipitation'],
  ['drought', 'Drought'], ['global', 'Global'], ['tornadoes', 'Tornadoes'],
  ['hurricanes', 'Hurricanes'], ['earthquakes', 'Earthquakes'],
  ['volcanoes', 'Volcanoes'], ['pandemics', 'Pandemics'],
];
const category = ref('weather');
const markets = ref([]);
const loading = ref(false);
const error = ref(false);
const more = ref(false);
const stale = ref(false);
const page = ref(0);
let request;
async function load(reset = false) {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  if (reset) { markets.value = []; page.value = 0; more.value = false; stale.value = false; }
  loading.value = true;
  error.value = false;
  try {
    const next = page.value + 1;
    const params = new URLSearchParams({ category: category.value, page: String(next) });
    const response = await fetch(`/api/v1/weather-markets?${params}`, { signal: controller.signal });
    if (!response.ok) throw new Error('Feed unavailable');
    const result = await response.json();
    if (controller.signal.aborted) return;
    const items = new Map(markets.value.map((item) => [item.id, item]));
    for (const item of result.items || []) items.set(item.id, item);
    markets.value = [...items.values()];
    page.value = next;
    more.value = result.more;
    stale.value = stale.value || !!result.stale;
  } catch (err) {
    if (err.name !== 'AbortError') error.value = true;
  } finally {
    if (request === controller) loading.value = false;
  }
}
function selectCategory(value) {
  if (category.value === value) return;
  category.value = value;
  load(true);
}
watch(() => props.active, (active) => {
  if (active && !page.value) load(true);
  else if (!active) { request?.abort(); loading.value = false; }
}, { immediate: true });
onBeforeUnmount(() => request?.abort());
const price = (value) => Number.isFinite(value) ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value * 100)}¢` : t('Unavailable');
</script>

<template>
  <section class="prediction-markets">
    <p>{{ t('Weather markets') }} · Polymarket</p>
    <div class="categories" role="group" :aria-label="t('Weather categories')">
      <button v-for="[value, label] in categories" :key="value" type="button" :aria-pressed="category === value" @click="selectCategory(value)">{{ t(label) }}</button>
    </div>
    <p v-if="stale" role="status">{{ t('Showing cached data.') }}</p>
    <p v-if="loading" role="status">{{ t('Loading…') }}</p>
    <p v-if="error" role="status">{{ t('Source unavailable.') }} <button type="button" @click="load(false)">{{ t('Retry') }}</button></p>
    <p v-if="!loading && !error && !markets.length && !more">{{ t('No entries.') }}</p>
    <ul><li v-for="market in markets" :key="market.id"><a :href="`/markets/${market.id}`">{{ market.title }}</a><div><span v-for="outcome in market.outcomes" :key="outcome.id || outcome.name">{{ outcome.name }} {{ price(outcome.price) }} </span></div></li></ul>
    <button v-if="more && !loading && !error" class="load-more" type="button" @click="load(false)">{{ t('Load more') }}</button>
    <p><a href="https://polymarket.com/weather" target="_blank" rel="noopener noreferrer">{{ t('Weather markets') }} · Polymarket ↗</a></p>
  </section>
</template>

<style scoped>
.prediction-markets { color: #b6c9cc; font: 12px/1.5 var(--font-mono, monospace); }
.categories { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 12px; }
button { color: #dce6e6; background: rgba(10,15,20,.7); border: 1px solid #647a80; border-radius: 4px; padding: 5px 8px; cursor: pointer; font: inherit; }
button[aria-pressed="true"] { color: #a6ead5; border-color: #80c8b6; background: rgba(70,130,116,.2); }
button:focus-visible, a:focus-visible { outline: 2px solid #31d3df; outline-offset: 2px; }
ul { margin: 0; padding: 0; list-style: none; }
li { padding: 12px 0; border-bottom: 1px solid rgba(157,193,201,.2); }
a { color: #a3d8c8; text-decoration: underline; overflow-wrap: anywhere; }
li div { color: #a6d5ca; margin-top: 4px; }
.load-more { margin-top: 12px; }
</style>
