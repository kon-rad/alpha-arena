import { monthlyQuakes, fetchMonthlyQuakes } from '../../arena/monthlyQuakes.js';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { worldClock } from '../../time/worldClock.js';
import {
  clearSourceClientCache,
  fetchChunk,
  fetchItemsDirect,
  fetchManifest,
  findAdjacentMark,
  itemTimestampMs,
  mergePlayerConfig,
  resolveMediaUrl,
} from '../../arena/agdlClient.js';

export const usePersonalSourcesStore = defineStore('arena-personal-sources', () => {
  const sources = ref([]);
  const authenticated = ref(false);
  const loading = ref(false);
  const error = ref('');

  // Active layer IDs currently toggled on in DATA LAYERS
  const activeIds = ref([]);
  // sourceId -> manifest
  const manifests = ref({});
  // sourceId -> sorted items[]
  const itemsBySource = ref({});
  // sourceId -> status text ('idle' | 'loading' | 'ready' | 'error')
  const statusBySource = ref({});
  const errorBySource = ref({});

  // Time-machine playback controls
  const autoCenter = ref(true);
  const followPausedByUser = ref(false);
  const eventStepActive = ref(false);
  let eventStepTimer = null;

  // Lightbox state
  const lightbox = ref(null); // { sourceId, item, fullUrl, index, list }
  const settingsOpenId = ref(null);

  // Public playback shares the renderer, but never enters account settings.
  const storyLayers = ref([]);
  const playable = computed(() => [monthlyQuakes, ...sources.value, ...storyLayers.value]);
  function setStoryLayers(layers) {
    const old = new Set(storyLayers.value.map(s => s.id));
    const items = {...itemsBySource.value};
    for (const id of old) delete items[id];
    storyLayers.value = layers.map(({name, items: rows}, index) => {
      const id = 'event-story-' + index;
      items[id] = rows.map(row => ({
        id: row.id, title: row.title, timestampMs: row.at,
        timestamp: new Date(row.at).toISOString(),
        geometry: {type: 'Point', coordinates: [row.lon, row.lat]},
        properties: {eventUrl: row.url},
      })).sort((a,b) => a.timestampMs-b.timestampMs);
      return {id, name, playerConfig: {renderStyle:'dot', persistence:'stay',
        accentColor:['#68e1d1','#ffbd77','#b4a1ff','#fa8da4'][index%4],
        cameraBehavior:'center'}};
    });
    itemsBySource.value = items;
    activeIds.value = [...activeIds.value.filter(id => !old.has(id)), ...storyLayers.value.map(s=>s.id)];
  }
  let monthlyRequest;
  const activeSources = computed(() =>
    playable.value.filter((s) => activeIds.value.includes(s.id)),
  );
  const hasActiveLayers = computed(() => activeIds.value.length > 0);

  const allActiveItemsSorted = computed(() => {
    const out = [];
    for (const id of activeIds.value) {
      const list = itemsBySource.value[id] || [];
      for (const item of list) out.push({ sourceId: id, item, ts: itemTimestampMs(item) });
    }
    out.sort((a, b) => a.ts - b.ts);
    return out;
  });

  function watchLayers(onChange) {
    return watch([activeIds, itemsBySource, sources], onChange, { deep: true });
  }

  function effectivePlayerConfig(sourceId) {
    const src = playable.value.find((s) => s.id === sourceId);
    const man = manifests.value[sourceId] || src?.manifestCache;
    return mergePlayerConfig(man?.defaultPlayerConfig || {}, src?.playerConfig || {});
  }

  async function load() {
    loading.value = true;
    error.value = '';
    try {
      const res = await fetch('/api/v1/personal-sources', { credentials: 'same-origin' });
      if (res.status === 401) {
        authenticated.value = false;
        sources.value = [];
        activeIds.value = activeIds.value.filter(id => id === monthlyQuakes.id || storyLayers.value.some(s => s.id === id));
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      authenticated.value = true;
      sources.value = Array.isArray(data.items) ? data.items : [];
      // Remove any active IDs that no longer exist
      const valid = new Set(playable.value.map((s) => s.id));
      activeIds.value = activeIds.value.filter((id) => valid.has(id));
    } catch (err) {
      error.value = err?.message || 'Failed to load personal sources';
    } finally {
      loading.value = false;
    }
  }

  async function createSource(payload) {
    const res = await fetch('/api/v1/personal-sources', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    await load();
    return data.item || data;
  }

  async function updateSource(id, patch) {
    const res = await fetch(`/api/v1/personal-sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    clearSourceClientCache(id);
    await load();
    return data.item || data;
  }

  async function deleteSource(id) {
    const res = await fetch(`/api/v1/personal-sources/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    clearSourceClientCache(id);
    sources.value = sources.value.filter((source) => source.id !== id);
    activeIds.value = activeIds.value.filter((x) => x !== id);
    delete manifests.value[id];
    delete itemsBySource.value[id];
    delete statusBySource.value[id];
    delete errorBySource.value[id];
    if (lightbox.value?.sourceId === id) closeLightbox();
    if (!activeIds.value.length) stopEventStep();
    await load();
  }

  async function testSource(id) {
    const src = sources.value.find((s) => s.id === id);
    if (src?.transport === 'api') {
      // Browser-direct test for local/CORS API servers
      const manifest = await fetchManifest(src);
      if (sources.value.some((s) => s.id === id)) {
        manifests.value = { ...manifests.value, [id]: manifest };
      }
      return { ok: true, manifest };
    }
    const res = await fetch(`/api/v1/personal-sources/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      credentials: 'same-origin',
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Connection test failed');
    if (data.manifest) {
      manifests.value = { ...manifests.value, [id]: data.manifest };
    }
    await load();
    return data;
  }

  async function loadSourceData(source) {
    const connected = () => sources.value.some((s) => s.id === source.id);
    statusBySource.value = { ...statusBySource.value, [source.id]: 'loading' };
    errorBySource.value = { ...errorBySource.value, [source.id]: '' };
    try {
      const manifest = await fetchManifest(source);
      if (!connected()) return;
      manifests.value = { ...manifests.value, [source.id]: manifest };
      let items = [];
      if (Array.isArray(manifest.chunks) && manifest.chunks.length > 0) {
        // Load chunks (cap initial parallel fetch batches to 4)
        for (let i = 0; i < manifest.chunks.length; i += 4) {
          const batch = manifest.chunks.slice(i, i + 4);
          const loaded = await Promise.all(batch.map((ch) => fetchChunk(source, ch)));
          if (!connected()) return;
          for (const chunkData of loaded) {
            if (Array.isArray(chunkData?.items)) items.push(...chunkData.items);
          }
        }
      } else if (source.transport === 'api') {
        const page = await fetchItemsDirect(source, { limit: 2000 });
        items = Array.isArray(page?.items) ? page.items : [];
      }
      if (!connected()) return;
      items.sort((a, b) => itemTimestampMs(a) - itemTimestampMs(b));
      itemsBySource.value = { ...itemsBySource.value, [source.id]: items };
      statusBySource.value = { ...statusBySource.value, [source.id]: 'ready' };

      // Jump timeline to the start of the dataset if currently live
      if (items.length && worldClock.getState().live) {
        const firstTs = itemTimestampMs(items[0]);
        if (Number.isFinite(firstTs)) worldClock.seek(firstTs);
      }
    } catch (err) {
      if (!connected()) return;
      statusBySource.value = { ...statusBySource.value, [source.id]: 'error' };
      errorBySource.value = {
        ...errorBySource.value,
        [source.id]: err?.message || 'Failed to load dataset',
      };
    }
  }

  async function loadMonthly() {
    const { id } = monthlyQuakes;
    const request = new AbortController();
    monthlyRequest = request;
    statusBySource.value[id] = 'loading';
    errorBySource.value[id] = '';
    try {
      const items = await fetchMonthlyQuakes(AbortSignal.any([request.signal, AbortSignal.timeout(20000)]));
      if (request.signal.aborted) return;
      itemsBySource.value[id] = items;
      statusBySource.value[id] = 'ready';
    } catch (err) {
      if (request.signal.aborted) return;
      statusBySource.value[id] = 'error';
      errorBySource.value[id] = err.message || 'USGS unavailable';
    } finally {
      if (monthlyRequest === request) monthlyRequest = null;
    }
  }

  async function toggleLayer(id, forceState) {
    const isOn = activeIds.value.includes(id);
    const next = typeof forceState === 'boolean' ? forceState : !isOn;
    if (next && !isOn) {
      activeIds.value = [...activeIds.value, id];
      if (id === monthlyQuakes.id) return loadMonthly();
      const src = sources.value.find((s) => s.id === id);
      if (src && !itemsBySource.value[id]) {
        await loadSourceData(src);
      }
    } else if (!next && isOn) {
      if (id === monthlyQuakes.id) {
        monthlyRequest?.abort();
        delete itemsBySource.value[id];
        delete statusBySource.value[id];
        delete errorBySource.value[id];
        if (lightbox.value?.sourceId === id) closeLightbox();
      }
      activeIds.value = activeIds.value.filter((x) => x !== id);
      if (!activeIds.value.length) stopEventStep();
    }
  }

  async function updatePlayerConfig(id, partialConfig) {
    const current = effectivePlayerConfig(id);
    const nextConfig = mergePlayerConfig(current, partialConfig);
    await updateSource(id, { playerConfig: nextConfig });
  }

  function skipItem(direction) {
    const marks = allActiveItemsSorted.value
      .map((entry) => entry.ts)
      .filter(Number.isFinite);
    if (!marks.length) return;
    const nowMs = worldClock.getState().timeMs;
    const target = findAdjacentMark(marks, nowMs, direction);
    if (Number.isFinite(target)) {
      followPausedByUser.value = false;
      worldClock.seek(target);
    }
  }

  function startEventStep(intervalMs = 2500) {
    stopEventStep();
    eventStepActive.value = true;
    followPausedByUser.value = false;
    worldClock.pause();
    eventStepTimer = setInterval(() => {
      const marks = allActiveItemsSorted.value
        .map((entry) => entry.ts)
        .filter(Number.isFinite);
      if (!marks.length) return;
      const current = worldClock.getState().timeMs;
      const next = marks.find((t) => t > current);
      if (Number.isFinite(next)) {
        worldClock.seek(next);
      } else {
        stopEventStep();
      }
    }, intervalMs);
  }

  function stopEventStep() {
    if (eventStepTimer) {
      clearInterval(eventStepTimer);
      eventStepTimer = null;
    }
    eventStepActive.value = false;
  }

  function toggleEventStep() {
    if (eventStepActive.value) stopEventStep();
    else startEventStep();
  }

  function resumeFollow() {
    autoCenter.value = true;
    followPausedByUser.value = false;
  }

  async function openLightbox(sourceId, item) {
    if (storyLayers.value.some(s => s.id === sourceId)) {
      worldClock.seek(item.timestampMs);
      return;
    }
    const src = playable.value.find((s) => s.id === sourceId);
    const list = itemsBySource.value[sourceId] || [];
    const index = list.findIndex((x) => x.id === item.id);
    const rawUrl = item.media?.fullUrl || item.media?.thumbUrl || '';
    const fullUrl = src && rawUrl ? await resolveMediaUrl(src, rawUrl) : rawUrl;
    if (!src || (sourceId === monthlyQuakes.id
      ? !activeIds.value.includes(sourceId)
      : !sources.value.some((s) => s.id === sourceId))) return;
    lightbox.value = { sourceId, item, fullUrl, index, total: list.length };
  }

  async function stepLightbox(delta) {
    if (!lightbox.value) return;
    const { sourceId, index } = lightbox.value;
    const list = itemsBySource.value[sourceId] || [];
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    await openLightbox(sourceId, list[nextIdx]);
  }

  function closeLightbox() {
    lightbox.value = null;
  }

  return {
    sources,
    authenticated,
    loading,
    error,
    activeIds,
    activeSources,
    setStoryLayers,
    hasActiveLayers,
    manifests,
    itemsBySource,
    statusBySource,
    errorBySource,
    allActiveItemsSorted,
    autoCenter,
    followPausedByUser,
    eventStepActive,
    lightbox,
    settingsOpenId,
    effectivePlayerConfig,
    watchLayers,
    load,
    createSource,
    updateSource,
    deleteSource,
    testSource,
    toggleLayer,
    updatePlayerConfig,
    skipItem,
    startEventStep,
    stopEventStep,
    toggleEventStep,
    resumeFollow,
    openLightbox,
    stepLightbox,
    closeLightbox,
  };
});
