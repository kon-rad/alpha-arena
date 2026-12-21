<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import {
  DEFAULT_ENABLED_TICKERS,
  TICKER_CHANNELS,
  readPrefsCookie,
  writePrefsCookie,
} from '../../arenaPrefsCookie.js';
import { useProviderSettingsStore } from '../../stores/providerSettings.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';
import { useStoriesStore } from '../../stores/stories.js';
import PersonalSourcesPanel from './PersonalSourcesPanel.vue';

const providerSettings = useProviderSettingsStore();
const panelChrome = usePanelChromeStore();
const stories = useStoriesStore();

const initial = readPrefsCookie();
const enabled = ref([...initial.enabled]);
const paused = ref(initial.paused);
const savedAt = ref('');

function save() {
  writePrefsCookie({ enabled: enabled.value, paused: paused.value });
  savedAt.value = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function toggleTicker(id) {
  if (enabled.value.includes(id)) {
    enabled.value = enabled.value.filter((item) => item !== id);
  } else {
    enabled.value = [...enabled.value, id];
  }
  save();
}

function togglePaused() {
  paused.value = !paused.value;
  save();
}

function resetDefaults() {
  enabled.value = [...DEFAULT_ENABLED_TICKERS];
  paused.value = false;
  save();
}

function onExternalUpdate(event) {
  const detail = event?.detail;
  if (!detail) return;
  enabled.value = [...detail.enabled];
  paused.value = !!detail.paused;
}

function openAttribution() {
  document.getElementById('gev-credits-trigger')?.click();
}

function openPanel(id) {
  if (id === 'stories') {
    stories.controller?.openExplore?.();
    return;
  }
  panelChrome.act('open', id);
}

onMounted(() => window.addEventListener('arena:prefs-updated', onExternalUpdate));
onBeforeUnmount(() => window.removeEventListener('arena:prefs-updated', onExternalUpdate));
</script>

<template>
  <article class="aa-settings">
    <section class="aa-card aa-settings__sec">
      <div class="aa-settings__eyebrow">01 // {{ t('TICKER CHANNELS · LOCAL COOKIE PREFERENCES') }}</div>
      <p class="aa-settings__desc">
        {{ t('Choose which live tickers appear below the top command bar. Your choices are saved automatically in a local browser cookie.') }}
      </p>

      <div class="aa-settings__list">
        <label v-for="ch in TICKER_CHANNELS" :key="ch.id" class="aa-settings__row">
          <input
            type="checkbox"
            :checked="enabled.includes(ch.id)"
            @change="toggleTicker(ch.id)"
          />
          <div class="aa-settings__row-body">
            <div class="aa-settings__row-top">
              <strong>{{ t(ch.label) }}</strong>
              <span class="aa-badge aa-badge--pack">{{ ch.source }}</span>
            </div>
            <small>{{ t(ch.summary) }}</small>
          </div>
        </label>
      </div>

      <div class="aa-settings__actions">
        <button type="button" class="aa-btn aa-btn--sm" :aria-pressed="paused" @click="togglePaused">
          {{ paused ? t('Resume ticker scroll') : t('Pause ticker scroll') }}
        </button>
        <button type="button" class="aa-btn aa-btn--sm" @click="resetDefaults">
          {{ t('Reset defaults') }}
        </button>
        <span class="aa-settings__saved">
          {{ savedAt ? t('Saved to cookie · {time}', { time: savedAt }) : t('Stored in local cookie') }}
        </span>
      </div>
    </section>

    <section class="aa-card aa-settings__sec">
      <div class="aa-settings__eyebrow">02 // {{ t('STORY MODE & PLAYABLE STORIES') }}</div>
      <p class="aa-settings__desc">
        {{ t('Browse interactive playable stories on the 3D globe or launch Story Creator to capture camera shots, tag, export, and share your own stories.') }}
      </p>
      <div class="aa-settings__actions">
        <button type="button" class="aa-btn aa-btn--sm aa-btn--primary" :disabled="!stories.available || !stories.controller" @click="openPanel('stories')">
          {{ t('Open Story Mode') }}
        </button>
        <button type="button" class="aa-btn aa-btn--sm" @click="openPanel('scene-panel')">
          {{ t('Open Story Creator') }}
        </button>
      </div>
    </section>

    <PersonalSourcesPanel />

    <section class="aa-card aa-settings__sec">
      <div class="aa-settings__eyebrow">04 // {{ t('GLOBE TOOLS & DATA ATTRIBUTION') }}</div>
      <div class="aa-settings__actions">
        <button type="button" class="aa-btn aa-btn--sm" @click="openPanel('pp-toggles')">{{ t('Visual Presets') }}</button>
        <button type="button" class="aa-btn aa-btn--sm" @click="openPanel('utilities-panel')">{{ t('Utilities') }}</button>
        <button type="button" class="aa-btn aa-btn--sm" @click="openAttribution">{{ t('Data Attribution') }}</button>
        <button
          v-if="providerSettings.view?.available !== false && providerSettings.controls"
          type="button"
          class="aa-btn aa-btn--sm"
          @click="providerSettings.controls.open()"
        >
          {{ t('Operator Provider Keys') }}
        </button>
      </div>
    </section>
  </article>
</template>

<style scoped>
.aa-settings { display: grid; gap: 10px; font-size: 12px; color: var(--aa-text-primary, #e2edf0); }
.aa-settings__sec { display: grid; gap: 8px; }
.aa-settings__eyebrow { font: 700 10px/1 var(--aa-font-mono, monospace); letter-spacing: 0.08em; color: var(--aa-cyan, #22d3ee); }
.aa-settings__desc { margin: 0; font-size: 11.5px; line-height: 1.45; color: var(--aa-text-secondary, #92aab5); }
.aa-settings__list { display: grid; gap: 6px; }
.aa-settings__row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px;
  background: var(--aa-surface-inset, #070c11);
  border: 1px solid var(--aa-border-subtle, rgba(148,182,194,0.16));
  border-radius: 2px;
  cursor: pointer;
}
.aa-settings__row:hover { border-color: var(--aa-border-default, #334650); }
.aa-settings__row input { margin-top: 2px; accent-color: var(--aa-cyan, #22d3ee); }
.aa-settings__row-body { display: grid; gap: 3px; flex: 1; min-width: 0; }
.aa-settings__row-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; font: 600 11.5px/1.2 var(--aa-font-mono, monospace); }
.aa-settings__row-body small { font-size: 10.5px; color: var(--aa-text-secondary, #92aab5); }
.aa-settings__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.aa-settings__saved { margin-left: auto; font: 500 10px/1 var(--aa-font-mono, monospace); color: var(--aa-mint, #a6ead5); }
</style>
