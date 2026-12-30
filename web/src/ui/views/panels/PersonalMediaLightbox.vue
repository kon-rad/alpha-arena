<script setup>
import { monthlyQuakes } from '../../../arena/monthlyQuakes.js';
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { t } from '../../../i18n/index.js';
import { usePersonalSourcesStore } from '../../stores/personalSources.js';
import { useSplatsStore } from '../../stores/splats.js';

const store = usePersonalSourcesStore();
const splatsStore = useSplatsStore();
const box = computed(() => store.lightbox);

const isQuake = computed(() => box.value?.sourceId === monthlyQuakes.id);
const isVideo = computed(() => box.value?.item?.media?.type === 'video');
const isSplat = computed(() => box.value?.item?.media?.type === 'splat');

function openIn3DSplatViewer(fullscreen = false) {
  const b = box.value;
  if (!b?.fullUrl) return;
  const coords = b.item?.geometry?.coordinates || [];
  store.closeLightbox();
  splatsStore.openSplat(
    {
      id: `agdl_${b.item.id}`,
      title: b.item.title || b.item.placeName || 'Personal 3D Splat',
      description: b.item.caption || '',
      placeName: b.item.placeName || '',
      lat: Number(coords[1] || 0),
      lon: Number(coords[0] || 0),
      altM: Number(coords[2] || 0),
      format: b.item.media?.format || 'spz',
      assetUrl: b.fullUrl,
      splatCount: b.item.media?.splatCount ?? null,
      cameraPose: b.item.media?.defaultCamera || { flipY: false },
      isCurated: false,
      canManage: false,
    },
    { fullscreen },
  );
}
const formattedDate = computed(() => {
  const ts = box.value?.item?.timestampMs ?? Date.parse(box.value?.item?.timestamp || '');
  return Number.isFinite(ts) ? new Date(ts).toLocaleString() : '';
});
const coordsText = computed(() => {
  const c = box.value?.item?.geometry?.coordinates;
  if (!Array.isArray(c) || c.length < 2) return '';
  return `${c[1].toFixed(4)}, ${c[0].toFixed(4)}`;
});

function onKey(e) {
  if (!box.value) return;
  if (e.key === 'Escape') store.closeLightbox();
  else if (e.key === 'ArrowLeft') store.stepLightbox(-1);
  else if (e.key === 'ArrowRight') store.stepLightbox(1);
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div v-if="box" class="aa-lightbox" role="dialog" aria-modal="true" @click.self="store.closeLightbox()">
    <div class="aa-lightbox__card" :class="{ 'aa-quake': isQuake }">
      <header class="aa-lightbox__head">
        <div>
          <strong>{{ box.item.title || box.item.placeName || t('Personal Media') }}</strong>
          <small>{{ formattedDate }} <span v-if="coordsText">· {{ coordsText }}</span></small>
        </div>
        <div class="aa-lightbox__nav">
          <span class="aa-lightbox__idx">{{ box.index + 1 }} / {{ box.total }}</span>
          <button type="button" class="aa-btn aa-btn--sm" :disabled="box.index <= 0" @click="store.stepLightbox(-1)">‹</button>
          <button type="button" class="aa-btn aa-btn--sm" :disabled="box.index >= box.total - 1" @click="store.stepLightbox(1)">›</button>
          <button type="button" class="aa-btn aa-btn--sm" @click="store.closeLightbox()">✕</button>
        </div>
      </header>

      <div v-if="isQuake" class="aa-lightbox__foot">
        <p>{{ box.item.caption }} · {{ new Date(box.item.timestampMs).toUTCString() }}</p>
        <a v-if="box.item.properties.eventUrl" :href="box.item.properties.eventUrl" target="_blank" rel="noopener noreferrer">USGS event report ↗</a>
      </div>
      <div v-else class="aa-lightbox__media">
        <div v-if="isSplat && box.fullUrl" class="aa-lightbox__splat">
          <p>{{ t('3D Gaussian Splat Asset') }} ({{ (box.item.media?.format || 'spz').toUpperCase() }})</p>
          <div class="aa-lightbox__splat-btns">
            <button type="button" class="aa-btn" @click="openIn3DSplatViewer(false)">
              ◈ {{ t('Explore in 3D Viewer') }}
            </button>
            <button type="button" class="aa-btn" @click="openIn3DSplatViewer(true)">
              ⤢ {{ t('Full Screen 3D') }}
            </button>
          </div>
        </div>
        <video v-else-if="isVideo" :src="box.fullUrl" controls autoplay playsinline class="aa-lightbox__asset" />
        <img v-else-if="box.fullUrl" :src="box.fullUrl" :alt="box.item.title || ''" class="aa-lightbox__asset" />
        <div v-else class="aa-lightbox__empty">{{ t('No media preview available') }}</div>
      </div>

      <footer v-if="!isQuake && (box.item.caption || box.item.placeName)" class="aa-lightbox__foot">
        <p v-if="box.item.caption">{{ box.item.caption }}</p>
        <small v-if="box.item.placeName">{{ box.item.placeName }}</small>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.aa-lightbox {
  position: fixed;
  inset: 0;
  z-index: 9000;
  background: rgba(4, 8, 13, 0.82);
  display: grid;
  place-items: center;
  padding: 20px;
}
.aa-lightbox__card {
  width: min(860px, 95vw);
  max-height: 90vh;
  display: grid;
  grid-template-rows: auto 1fr auto;
  background: #0a121a;
  border: 1px solid var(--aa-border-default, #334650);
  border-radius: 3px;
  overflow: hidden;
  color: var(--aa-text-primary, #e2edf0);
}
.aa-lightbox__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.2));
}
.aa-lightbox__head small {
  display: block;
  font-size: 11px;
  color: var(--aa-text-secondary, #92aab5);
  font-family: var(--aa-font-mono, monospace);
}
.aa-lightbox__nav {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aa-lightbox__idx {
  font: 600 11px/1 var(--aa-font-mono, monospace);
  color: var(--aa-text-secondary, #92aab5);
}
.aa-lightbox__media {
  display: grid;
  place-items: center;
  background: #04070b;
  overflow: hidden;
  min-height: 260px;
}
.aa-lightbox__asset {
  max-width: 100%;
  max-height: 72vh;
  object-fit: contain;
}
.aa-lightbox__empty {
  color: var(--aa-text-secondary, #92aab5);
  font-size: 12px;
}
.aa-lightbox__splat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 28px 16px;
  color: #dce6e6;
  font: 600 12px/1.3 var(--aa-font-mono, monospace);
}
.aa-lightbox__splat-btns {
  display: flex;
  gap: 8px;
}
.aa-lightbox__foot {
  padding: 10px 14px;
  border-top: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.2));
  font-size: 12px;
}
.aa-lightbox__foot p { margin: 0 0 4px; }
.aa-lightbox__foot small { color: var(--aa-text-secondary, #92aab5); }
.aa-lightbox__card.aa-quake { width: min(540px, 95vw); }
.aa-quake a { color: #7dd3fc; }
</style>
