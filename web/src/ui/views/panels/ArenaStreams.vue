<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { createUsgsEarthquakeSource } from '../../../layers/earthquakes/source.js';
import { useProviderSettingsStore } from '../../stores/providerSettings.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';

const emit = defineEmits(['close']);
const settings = useProviderSettingsStore();
const panels = usePanelChromeStore();
const feeds = [
  { id: 'earthquakes', title: t('Earthquakes'), provider: 'USGS', scope: t('Worldwide · past 24 hours'),
    url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php',
    async read(signal) {
      const rows = await createUsgsEarthquakeSource().getSnapshot({ signal });
      return { count: rows.length, at: Date.now() };
    } },
  { id: 'fire-perimeters', title: t('Fire perimeters'), provider: 'NIFC · WFIGS', scope: t('United States · mapped boundaries'),
    url: 'https://www.nifc.gov/fire-information/maps',
    async read(signal) {
      const data = await readJson('/api/fire-perimeters', signal);
      if (!Array.isArray(data.rows)) throw Error();
      return { count: data.rows.length, at: data.fetchedAt, stale: data.stale };
    } },
  { id: 'local-firms', title: t('Active fires'), provider: 'NASA FIRMS', scope: t('Worldwide · satellite detections'),
    url: 'https://firms.modaps.eosdis.nasa.gov/api/map_key/',
    async read(signal) {
      const status = await readJson('/api/firms/status', signal);
      if (status.hasKey === false) return { missing: true };
      if (!status.hasKey) throw Error();
      const data = await readJson('/api/firms', signal);
      if (!Array.isArray(data.fires)) throw Error();
      return { count: data.fires.length, at: data.fetchedAt, stale: data.stale };
    } },
];
const results = ref({});
const busy = ref(false);
let request;
async function readJson(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error(String(response.status));
  return response.json();
}
async function check() {
  if (busy.value) return;
  busy.value = true;
  request = new AbortController();
  const controller = request;
  const { signal } = controller;
  const timeout = setTimeout(() => controller.abort(), 35000);
  await Promise.all(feeds.map(async feed => {
    try {
      results.value[feed.id] = await feed.read(signal);
    } catch (error) {
      results.value[feed.id] = { error: String(error).includes('429') ? t('Rate limited') : t('Unavailable') };
    }
  }));
  clearTimeout(timeout);
  busy.value = false;
}
function status(row) {
  if (!row) return t('Checking…');
  if (row.missing) return t('Key required');
  return row.error || (row.stale ? t('Cached · stale') : t('Connected'));
}
function openLayers() {
  emit('close');
  panels.act('open', 'data-panel');
}
onMounted(check);
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <div class="streams">
    <div class="tools">
      <strong>{{ t('Risk & Weather') }}</strong>
      <button type="button" :disabled="busy" @click="check">{{ busy ? t('Checking…') : t('Refresh') }}</button>
    </div>
    <div aria-live="polite" :aria-busy="busy">
      <article v-for="feed in feeds" :key="feed.id" :data-stream="feed.id">
        <div class="summary">
          <strong>{{ feed.title }}</strong>
          <span :class="{ ok: results[feed.id]?.count != null && !results[feed.id]?.stale }">{{ status(results[feed.id]) }}</span>
        </div>
        <div class="meta"><a :href="feed.url" target="_blank" rel="noopener noreferrer">{{ feed.provider }} ↗</a> · {{ feed.scope }}</div>
        <div v-if="results[feed.id]?.count != null" class="reading">
          <b>{{ results[feed.id].count.toLocaleString() }}</b> {{ t('records') }}
          <small v-if="results[feed.id].at">{{ t('Fetched') }} {{ new Date(results[feed.id].at).toISOString().slice(0,16).replace('T',' ') }} UTC</small>
        </div>
        <div v-if="feed.id !== 'local-firms'" class="hint">{{ t('No API key needed') }}</div>
        <div v-else-if="results[feed.id]?.missing" class="setup">
          <p>{{ t('Request a free MAP_KEY by email. Save it under NASA FIRMS in Provider Settings, then reopen this window.') }}</p>
          <a :href="feed.url" target="_blank" rel="noopener noreferrer">{{ t('Get NASA key') }} ↗</a>
          <button v-if="settings.view?.available && settings.controls" type="button" @click="settings.controls.open()">{{ t('Provider Settings') }}</button>
        </div>
      </article>
    </div>
    <div class="tools bottom">
      <span>{{ t('Manage visibility on the globe') }}</span>
      <button type="button" @click="openLayers">{{ t('Data layers') }} →</button>
    </div>
  </div>
</template>

<style scoped>
.streams { font: 12px/1.5 var(--font-mono, monospace); color: #dce6e6; }
.tools,.summary,.reading { display:flex; align-items:center; flex-wrap:wrap; justify-content:space-between; gap:6px; }
.tools { padding:3px 5px 9px; color:#b7cfd4; }
.tools strong { color:#86dce5; letter-spacing:.06em; text-transform:uppercase; }
.streams article { border-top:1px solid #384950; padding:13px 5px; }
.summary strong { font-size:14px; }
.summary span { color:#f4c181; }
.summary .ok,.streams a { color:#a3d8c8; }
.meta,.hint,.reading small,.bottom { font-size:11px; color:#adc1ca; }
.meta,.reading,.hint { margin-top:5px; }
.reading { justify-content:flex-start; }
.reading b { font-size:17px; color:#e9f6fd; }
.reading small { margin-left:auto; }
.streams button { cursor:pointer; background:#1b323b; border:1px solid #48636a; padding:6px 10px; font:inherit; color:#cff5ec; }
.streams button:hover,.streams button:focus-visible { border-color:#65d6e1; background:#294751; }
.streams button:disabled { opacity:.7; }
.setup { padding:9px 12px; margin-top:10px; border-left:2px solid #d6ad73; background:#ffffff08; }
.setup p { margin:0 0 8px; }
.setup button { margin-left:10px; }
.bottom { border-top:1px solid #384950; padding-top:10px; }
@media (pointer:coarse) { .streams button { min-height:40px; } }
</style>
