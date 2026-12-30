<script setup>
import { isItemVisibleAtTime } from '../../../arena/agdlClient.js';
import { useWorldTimeStore } from '../../stores/worldTime.js';
import { monthlyQuakes as quakes } from '../../../arena/monthlyQuakes.js';
import { computed, onMounted } from 'vue';
import { t } from '../../../i18n/index.js';
import { usePersonalSourcesStore } from '../../stores/personalSources.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';

const store = usePersonalSourcesStore();
const panelChrome = usePanelChromeStore();

const clock = useWorldTimeStore();
const quakeCount = computed(() => {
  const items = store.itemsBySource[quakes.id];
  if (!items?.length) return '';
  const now = clock.time.timeMs;
  const visible = items.filter(item => isItemVisibleAtTime(item, now, quakes.playerConfig).visible);
  return visible.length + ' / ' + items.length;
});

const hasSources = computed(() => store.sources.length > 0);

function openSettings() {
  // Navigate to Arena Settings where Personal Data Sources are managed
  window.history?.pushState?.({}, '', '/settings');
  window.dispatchEvent(new PopStateEvent('popstate'));
  panelChrome.act?.('open', 'arena-browser');
}

function toggleSettings(id) {
  store.settingsOpenId = store.settingsOpenId === id ? null : id;
}

function countLabel(src) {
  const loaded = store.itemsBySource[src.id]?.length;
  if (typeof loaded === 'number') return `${loaded}`;
  const cached = src.manifestCache?.itemCount;
  return typeof cached === 'number' ? `${cached}` : '';
}

async function onPrefChange(id, field, value) {
  try {
    await store.updatePlayerConfig(id, { [field]: value });
  } catch {
    // Error is surfaced by store
  }
}

onMounted(() => {
  if (!store.sources.length && !store.loading) store.load();
});
</script>

<template>
  <section class="aa-personal-layers">
    <div class="aa-pl-row">
      <label class="aa-pl-toggle">
        <input type="checkbox" :checked="store.activeIds.includes(quakes.id)"
          @change="store.toggleLayer(quakes.id)" />
        <span class="aa-pl-dot" :style="{ background: quakes.playerConfig.accentColor }"></span>
        <span class="aa-pl-name">{{ quakes.name }}</span>
      </label>
      <span class="aa-pl-count">{{ quakeCount }}</span>
    </div>
    <div v-if="store.activeIds.includes(quakes.id)" class="aa-pl-status" role="status">
      <template v-if="store.errorBySource[quakes.id]">{{ store.errorBySource[quakes.id] }} · Toggle to retry</template>
      <template v-else-if="store.statusBySource[quakes.id] === 'loading'">Loading USGS…</template>
      <template v-else-if="!store.itemsBySource[quakes.id]?.length">No qualifying events</template>
      <template v-else>7 days up to globe time · Select a dot for details</template>
    </div>
  </section>
  <section v-if="store.authenticated" class="aa-personal-layers">
    <div class="aa-personal-layers__head">
      <span class="aa-personal-layers__title">{{ t('PERSONAL DATA') }}</span>
      <button type="button" class="aa-personal-layers__add" @click="openSettings">
        + {{ t('Connect') }}
      </button>
    </div>

    <p v-if="!hasSources" class="aa-personal-layers__empty">
      {{ t('Connect your S3 bucket or personal API server (e.g. Apple Photos) in Settings.') }}
    </p>

    <div v-else class="aa-personal-layers__list">
      <div v-for="src in store.sources" :key="src.id" class="aa-pl-item">
        <div class="aa-pl-row">
          <label class="aa-pl-toggle">
            <input
              type="checkbox"
              :checked="store.activeIds.includes(src.id)"
              @change="store.toggleLayer(src.id)"
            />
            <span
              class="aa-pl-dot"
              :style="{ background: store.effectivePlayerConfig(src.id).accentColor }"
            ></span>
            <span class="aa-pl-name">{{ src.name }}</span>
          </label>
          <span class="aa-pl-badge">{{ src.transport.toUpperCase() }}</span>
          <span v-if="countLabel(src)" class="aa-pl-count">{{ countLabel(src) }}</span>
          <button
            type="button"
            class="aa-pl-gear"
            :aria-expanded="store.settingsOpenId === src.id"
            :title="t('Player settings')"
            @click="toggleSettings(src.id)"
          >
            ⚙
          </button>
        </div>

        <div v-if="store.statusBySource[src.id] === 'loading'" class="aa-pl-status">
          {{ t('Loading dataset…') }}
        </div>
        <div v-else-if="store.errorBySource[src.id]" class="aa-pl-status is-err">
          {{ store.errorBySource[src.id] }}
        </div>

        <!-- Per-dataset Time-Machine Player Preferences -->
        <div v-if="store.settingsOpenId === src.id" class="aa-pl-prefs">
          <label class="aa-pl-pref">
            <span>{{ t('Style') }}</span>
            <select
              :value="store.effectivePlayerConfig(src.id).renderStyle"
              @change="onPrefChange(src.id, 'renderStyle', $event.target.value)"
            >
              <option value="thumbnail-pin">{{ t('Thumbnail Pin') }}</option>
              <option value="dot">{{ t('Dot') }}</option>
              <option value="icon">{{ t('Icon') }}</option>
              <option value="path">{{ t('Path') }}</option>
            </select>
          </label>
          <label class="aa-pl-pref">
            <span>{{ t('Persistence') }}</span>
            <select
              :value="store.effectivePlayerConfig(src.id).persistence"
              @change="onPrefChange(src.id, 'persistence', $event.target.value)"
            >
              <option value="stay">{{ t('Stay on globe') }}</option>
              <option value="fade">{{ t('Fade out') }}</option>
              <option value="window">{{ t('Time window') }}</option>
            </select>
          </label>
          <label class="aa-pl-pref">
            <span>{{ t('Camera') }}</span>
            <select
              :value="store.effectivePlayerConfig(src.id).cameraBehavior"
              @change="onPrefChange(src.id, 'cameraBehavior', $event.target.value)"
            >
              <option value="center">{{ t('Center on item') }}</option>
              <option value="fly-to">{{ t('Fly to item') }}</option>
              <option value="none">{{ t('Do not move') }}</option>
            </select>
          </label>
          <label class="aa-pl-pref">
            <span>{{ t('Pin size') }}</span>
            <select
              :value="store.effectivePlayerConfig(src.id).pinSize"
              @change="onPrefChange(src.id, 'pinSize', $event.target.value)"
            >
              <option value="sm">{{ t('Small') }}</option>
              <option value="md">{{ t('Medium') }}</option>
              <option value="lg">{{ t('Large') }}</option>
            </select>
          </label>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.aa-personal-layers {
  padding: 8px 10px;
  border-bottom: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.18));
  background: rgba(8, 16, 24, 0.7);
}
.aa-personal-layers__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}
.aa-personal-layers__title {
  font: 700 10px/1 var(--aa-font-mono, monospace);
  letter-spacing: 0.08em;
  color: var(--aa-cyan, #22d3ee);
}
.aa-personal-layers__add {
  background: transparent;
  border: 1px solid var(--aa-border-default, #334650);
  color: var(--aa-text-primary, #e2edf0);
  font: 600 10px/1 var(--aa-font-mono, monospace);
  padding: 3px 6px;
  border-radius: 2px;
  cursor: pointer;
}
.aa-personal-layers__add:hover {
  border-color: var(--aa-cyan, #22d3ee);
  color: var(--aa-cyan, #22d3ee);
}
.aa-personal-layers__empty {
  margin: 0;
  font-size: 11px;
  color: var(--aa-text-secondary, #92aab5);
}
.aa-personal-layers__list {
  display: grid;
  gap: 5px;
}
.aa-pl-item {
  border: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.14));
  border-radius: 2px;
  padding: 5px 7px;
  background: var(--aa-surface-inset, #070c11);
}
.aa-pl-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aa-pl-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  cursor: pointer;
  font-size: 11.5px;
  color: var(--aa-text-primary, #e2edf0);
}
.aa-pl-toggle input {
  accent-color: var(--aa-cyan, #22d3ee);
}
.aa-pl-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.aa-pl-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aa-pl-badge {
  font: 700 9px/1 var(--aa-font-mono, monospace);
  padding: 2px 4px;
  border-radius: 2px;
  background: rgba(34, 211, 238, 0.14);
  color: var(--aa-cyan, #22d3ee);
}
.aa-pl-count {
  font: 600 10px/1 var(--aa-font-mono, monospace);
  color: var(--aa-text-secondary, #92aab5);
}
.aa-pl-gear {
  background: transparent;
  border: none;
  color: var(--aa-text-secondary, #92aab5);
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
}
.aa-pl-gear:hover {
  color: var(--aa-cyan, #22d3ee);
}
.aa-pl-status {
  margin-top: 4px;
  font-size: 10px;
  color: var(--aa-text-secondary, #92aab5);
}
.aa-pl-status.is-err {
  color: #f87171;
}
.aa-pl-prefs {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed rgba(148, 182, 194, 0.2);
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px;
}
.aa-pl-pref {
  display: grid;
  gap: 2px;
  font-size: 10px;
  color: var(--aa-text-secondary, #92aab5);
}
.aa-pl-pref select {
  background: #0b141d;
  color: var(--aa-text-primary, #e2edf0);
  border: 1px solid var(--aa-border-default, #334650);
  border-radius: 2px;
  padding: 2px 4px;
  font-size: 10.5px;
}
</style>
