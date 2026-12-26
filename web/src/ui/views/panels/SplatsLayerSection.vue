<script setup>
import { computed, onMounted } from 'vue';
import { t } from '../../../i18n/index.js';
import { useSplatsStore } from '../../stores/splats.js';

const store = useSplatsStore();

const totalCount = computed(() => store.allItems.length);

function formatCoords(s) {
  if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return '';
  return `${s.lat.toFixed(2)}, ${s.lon.toFixed(2)}`;
}

function inspectOnGlobe(splat) {
  store.layerEnabled = true;
  store.flyToSplat(splat);
}

function open3D(splat) {
  store.layerEnabled = true;
  store.openSplat(splat, { fullscreen: false });
}

onMounted(() => {
  if (!store.items.length && !store.loading) {
    store.load();
  }
});
</script>

<template>
  <section class="aa-splats-layer" aria-label="3D Gaussian Splats">
    <div class="aa-splats-layer__head">
      <label class="aa-splats-layer__toggle">
        <input v-model="store.layerEnabled" type="checkbox" />
        <span class="aa-splats-layer__dot" :class="{ 'is-on': store.layerEnabled }"></span>
        <span class="aa-splats-layer__title">{{ t('GAUSSIAN SPLATS 3D') }}</span>
        <span class="aa-splats-layer__count">{{ totalCount }}</span>
      </label>
      <button
        type="button"
        class="aa-splats-layer__add"
        :title="t('Upload or pin a 3D Gaussian Splat (.spz, .sog, .ply)')"
        @click="store.openCreateModal()"
      >
        + {{ t('Add Splat') }}
      </button>
    </div>

    <div v-if="store.loading && !totalCount" class="aa-splats-layer__status">
      {{ t('Loading 3D splat pins…') }}
    </div>
    <div v-else-if="store.error && !totalCount" class="aa-splats-layer__status is-err">
      {{ store.error }}
    </div>

    <div v-else-if="store.layerEnabled && totalCount" class="aa-splats-layer__list">
      <div v-for="splat in store.allItems" :key="splat.id" class="aa-splat-row">
        <button
          type="button"
          class="aa-splat-row__main"
          :title="t('Explore pin in 3D')"
          @click="open3D(splat)"
        >
          <span class="aa-splat-row__badge" :class="{ 'is-local': splat.isLocal }">
            {{ splat.isLocal ? 'LOC' : (splat.format || '3D').toUpperCase() }}
          </span>
          <span class="aa-splat-row__text">
            <span class="aa-splat-row__name">{{ splat.title }}</span>
            <span class="aa-splat-row__meta">
              {{ splat.placeName || formatCoords(splat) }}
            </span>
          </span>
        </button>
        <div class="aa-splat-row__actions">
          <button
            type="button"
            class="aa-splat-mini"
            :title="t('Fly globe to this pin')"
            @click="inspectOnGlobe(splat)"
          >
            ◎
          </button>
          <button
            type="button"
            class="aa-splat-mini is-accent"
            :title="t('Open interactive 3D Gaussian Splat viewer')"
            @click="open3D(splat)"
          >
            3D
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.aa-splats-layer {
  padding: 8px 10px;
  border-bottom: 1px solid var(--aa-border-subtle, rgba(157, 193, 201, 0.2));
  background: rgba(8, 15, 22, 0.72);
}
.aa-splats-layer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aa-splats-layer__toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  min-width: 0;
}
.aa-splats-layer__toggle input {
  margin: 0;
  accent-color: #31d3df;
}
.aa-splats-layer__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgba(157, 193, 201, 0.35);
  flex: 0 0 auto;
}
.aa-splats-layer__dot.is-on {
  background: #31d3df;
  box-shadow: 0 0 6px rgba(49, 211, 223, 0.75);
}
.aa-splats-layer__title {
  font: 600 10.5px/1 var(--font-mono, monospace);
  letter-spacing: 0.06em;
  color: #dce6e6;
}
.aa-splats-layer__count {
  font: 600 10px/1 var(--font-mono, monospace);
  color: #a3d8c8;
  padding: 2px 5px;
  border-radius: 3px;
  background: rgba(49, 211, 223, 0.12);
  border: 1px solid rgba(49, 211, 223, 0.26);
}
.aa-splats-layer__add {
  font: 600 10px/1 var(--font-mono, monospace);
  padding: 4px 7px;
  border-radius: 4px;
  border: 1px solid rgba(49, 211, 223, 0.42);
  background: rgba(49, 211, 223, 0.14);
  color: #a6ead5;
  cursor: pointer;
  white-space: nowrap;
}
.aa-splats-layer__add:hover {
  background: rgba(49, 211, 223, 0.25);
  border-color: #31d3df;
}
.aa-splats-layer__status {
  margin-top: 6px;
  font: 500 11px/1.3 var(--font-mono, monospace);
  color: #92aab5;
}
.aa-splats-layer__status.is-err {
  color: #f6b26b;
}
.aa-splats-layer__list {
  margin-top: 7px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 168px;
  overflow-y: auto;
  padding-right: 2px;
}
.aa-splat-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 4px;
  border: 1px solid rgba(157, 193, 201, 0.16);
  background: rgba(12, 21, 29, 0.72);
}
.aa-splat-row:hover {
  border-color: rgba(49, 211, 223, 0.36);
  background: rgba(16, 29, 39, 0.88);
}
.aa-splat-row__main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  background: transparent;
  border: 0;
  padding: 0;
  text-align: left;
  cursor: pointer;
  color: inherit;
}
.aa-splat-row__badge {
  flex: 0 0 auto;
  font: 700 9px/1 var(--font-mono, monospace);
  padding: 3px 4px;
  border-radius: 3px;
  color: #31d3df;
  background: rgba(49, 211, 223, 0.12);
  border: 1px solid rgba(49, 211, 223, 0.3);
}
.aa-splat-row__badge.is-local {
  color: #a6ead5;
  background: rgba(166, 234, 213, 0.14);
  border-color: rgba(166, 234, 213, 0.34);
}
.aa-splat-row__text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.aa-splat-row__name {
  font: 600 11px/1.2 var(--font-mono, monospace);
  color: #dce6e6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aa-splat-row__meta {
  font: 400 10px/1.2 var(--font-mono, monospace);
  color: #92aab5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aa-splat-row__actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}
.aa-splat-mini {
  font: 600 10px/1 var(--font-mono, monospace);
  padding: 3px 6px;
  border-radius: 3px;
  border: 1px solid rgba(157, 193, 201, 0.25);
  background: rgba(9, 16, 22, 0.8);
  color: #c5d6db;
  cursor: pointer;
}
.aa-splat-mini:hover {
  border-color: rgba(157, 193, 201, 0.55);
  color: #ffffff;
}
.aa-splat-mini.is-accent {
  border-color: rgba(49, 211, 223, 0.42);
  color: #31d3df;
}
.aa-splat-mini.is-accent:hover {
  background: rgba(49, 211, 223, 0.22);
  color: #e6fbff;
}
</style>
