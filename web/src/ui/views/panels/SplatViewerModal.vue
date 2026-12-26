<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useSplatsStore } from '../../stores/splats.js';

const store = useSplatsStore();

const dialogEl = ref(null);
const canvasEl = ref(null);

const loading = ref(false);
const loadPct = ref(0);
const loadError = ref('');
const navMode = ref('orbit'); // 'orbit' | 'fly'
const flipY = ref(false);
const autoRotate = ref(false);
const gridVisible = ref(true);
const liveSplatCount = ref(null);
const thumbSaving = ref(false);
const thumbSaved = ref(false);

let controller = null;
let loadSeq = 0;

const splat = computed(() => store.activeSplat);
const isFullscreen = computed(() => store.viewerFullscreen);
const canPrev = computed(() => store.activeIndex > 0);
const canNext = computed(
  () => store.activeIndex >= 0 && store.activeIndex < store.allItems.length - 1,
);

const coordsText = computed(() => {
  const s = splat.value;
  if (!s || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return '';
  return `${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}`;
});

const splatCountLabel = computed(() => {
  const n = liveSplatCount.value ?? splat.value?.splatCount;
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M SPLATS`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K SPLATS`;
  return `${n} SPLATS`;
});

function teardownController() {
  if (controller) {
    controller.dispose();
    controller = null;
  }
}

async function mountCurrentSplat() {
  const current = splat.value;
  const seq = ++loadSeq;
  teardownController();
  loadError.value = '';
  thumbSaved.value = false;
  liveSplatCount.value = null;

  if (!current) {
    store.setGlobePaused(false);
    return;
  }

  loading.value = true;
  loadPct.value = 0;
  navMode.value = 'orbit';
  autoRotate.value = false;
  flipY.value = Boolean(current.cameraPose?.flipY);
  store.setGlobePaused(true);

  await nextTick();
  if (seq !== loadSeq || !canvasEl.value) return;

  try {
    // Lazy dynamic import: keeps Three.js + SparkJS out of the initial globe bundle
    const { mountSplatViewport } = await import('../../../arena/splatRenderer.js');
    if (seq !== loadSeq || !canvasEl.value) return;

    controller = await mountSplatViewport({
      canvas: canvasEl.value,
      url: current.assetUrl,
      format: current.format,
      cameraPose: current.cameraPose,
      onProgress: (fraction) => {
        if (seq !== loadSeq) return;
        loadPct.value = Math.round(fraction * 100);
      },
      onReady: ({ splatCount }) => {
        if (seq !== loadSeq) return;
        loading.value = false;
        loadPct.value = 100;
        if (Number.isFinite(splatCount)) liveSplatCount.value = splatCount;
      },
      onError: (err) => {
        if (seq !== loadSeq) return;
        loading.value = false;
        loadError.value = err?.message || 'Unable to decode Gaussian Splat file';
      },
    });
    controller.setGridVisible(gridVisible.value);
  } catch (err) {
    if (seq !== loadSeq) return;
    loading.value = false;
    loadError.value = err?.message || 'Unable to initialize WebGL2 3D Splat renderer';
  }
}

watch(
  () => splat.value?.id,
  () => {
    mountCurrentSplat();
  },
  { immediate: true },
);

watch(isFullscreen, async () => {
  await nextTick();
  controller?.resize();
});

function setMode(nextMode) {
  navMode.value = nextMode;
  if (nextMode === 'fly') autoRotate.value = false;
  controller?.setMode(nextMode);
}

function toggleFlipY() {
  flipY.value = !flipY.value;
  controller?.setFlipY(flipY.value);
}

function toggleAutoRotate() {
  autoRotate.value = !autoRotate.value;
  if (autoRotate.value) navMode.value = 'orbit';
  controller?.setAutoRotate(autoRotate.value);
}

function toggleGrid() {
  gridVisible.value = !gridVisible.value;
  controller?.setGridVisible(gridVisible.value);
}

function resetView() {
  controller?.resetCamera();
}

async function toggleFullscreen() {
  const next = !store.viewerFullscreen;
  store.viewerFullscreen = next;
  const el = dialogEl.value;
  try {
    if (next && el?.requestFullscreen && !document.fullscreenElement) {
      await el.requestFullscreen();
    } else if (!next && document.fullscreenElement) {
      await document.exitFullscreen();
    }
  } catch {
    // Viewport fullscreen CSS still applies cleanly when native Fullscreen API is blocked
  }
  await nextTick();
  controller?.resize();
}

function onFullscreenChange() {
  if (!document.fullscreenElement && store.viewerFullscreen) {
    // Keep user in windowed modal if they pressed browser fullscreen exit
    store.viewerFullscreen = false;
  }
  controller?.resize();
}

async function snapPinThumbnail() {
  if (!controller || !splat.value || thumbSaving.value) return;
  thumbSaving.value = true;
  thumbSaved.value = false;
  try {
    const blob = await controller.captureThumbnailBlob();
    if (blob) {
      await store.uploadThumbnail(splat.value.id, blob);
      thumbSaved.value = true;
    }
  } finally {
    thumbSaving.value = false;
  }
}

async function onDelete() {
  if (!splat.value || !store.canDelete(splat.value)) return;
  try {
    await store.deleteSplat(splat.value.id);
  } catch (err) {
    loadError.value = err?.message || 'Delete failed';
  }
}

function flyToPin() {
  const current = splat.value;
  close();
  store.flyToSplat(current);
}

function close() {
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  }
  store.closeViewer();
}

function onKey(e) {
  if (!splat.value) return;
  if (e.key === 'Escape') {
    if (store.viewerFullscreen) {
      toggleFullscreen();
    } else {
      close();
    }
  } else if (e.key === 'f' || e.key === 'F') {
    if (!['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName || '') && navMode.value !== 'fly') {
      toggleFullscreen();
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey);
  document.addEventListener('fullscreenchange', onFullscreenChange);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  document.removeEventListener('fullscreenchange', onFullscreenChange);
  ++loadSeq;
  teardownController();
  store.setGlobePaused(false);
});
</script>

<template>
  <div
    v-if="splat"
    ref="dialogEl"
    class="aa-splat-modal"
    :class="{ 'is-fullscreen': isFullscreen }"
    role="dialog"
    aria-modal="true"
    :aria-label="splat.title || '3D Gaussian Splat Viewer'"
    @click.self="!isFullscreen && close()"
  >
    <div class="aa-splat-card">
      <header class="aa-splat-head">
        <div class="aa-splat-head__info">
          <span class="aa-splat-head__mark">◈ 3D SPLAT</span>
          <strong class="aa-splat-head__title">{{ splat.title }}</strong>
          <span v-if="splat.placeName || coordsText" class="aa-splat-head__meta">
            {{ splat.placeName }}<template v-if="splat.placeName && coordsText"> · </template>{{ coordsText }}
          </span>
          <span v-if="splatCountLabel" class="aa-splat-chip">{{ splatCountLabel }}</span>
          <span v-if="splat.format" class="aa-splat-chip">{{ splat.format.toUpperCase() }}</span>
        </div>

        <div class="aa-splat-head__actions">
          <template v-if="store.activeIndex >= 0 && store.allItems.length > 1">
            <span class="aa-splat-idx">{{ store.activeIndex + 1 }} / {{ store.allItems.length }}</span>
            <button
              type="button"
              class="aa-sv-btn"
              :disabled="!canPrev"
              :title="t('Previous splat pin')"
              @click="store.stepViewer(-1)"
            >
              ‹
            </button>
            <button
              type="button"
              class="aa-sv-btn"
              :disabled="!canNext"
              :title="t('Next splat pin')"
              @click="store.stepViewer(1)"
            >
              ›
            </button>
          </template>
          <button
            type="button"
            class="aa-sv-btn"
            :title="t('Fly globe camera to this pin')"
            @click="flyToPin"
          >
            ◎ {{ t('PIN') }}
          </button>
          <button
            type="button"
            class="aa-sv-btn is-accent"
            :aria-pressed="isFullscreen"
            :title="isFullscreen ? t('Exit fullscreen 3D (Esc)') : t('Enter fullscreen 3D navigation')"
            @click="toggleFullscreen"
          >
            {{ isFullscreen ? '⤡ ' + t('WINDOW') : '⤢ ' + t('FULLSCREEN') }}
          </button>
          <button
            type="button"
            class="aa-sv-btn"
            :aria-label="t('Close 3D viewer')"
            @click="close"
          >
            ✕
          </button>
        </div>
      </header>

      <!-- Interactive 3D WebGL2 SparkJS Stage -->
      <div class="aa-splat-stage">
        <canvas ref="canvasEl" class="aa-splat-canvas"></canvas>

        <div v-if="loading" class="aa-splat-overlay">
          <div class="aa-splat-loader">
            <span>{{ t('Loading 3D Gaussian Splat…') }} <strong v-if="loadPct > 0">{{ loadPct }}%</strong></span>
            <div class="aa-splat-bar">
              <div class="aa-splat-bar__fill" :style="{ width: `${Math.max(8, loadPct)}%` }"></div>
            </div>
          </div>
        </div>

        <div v-else-if="loadError" class="aa-splat-overlay">
          <div class="aa-splat-error" role="alert">
            <strong>{{ t('Unable to render 3D Gaussian Splat') }}</strong>
            <p>{{ loadError }}</p>
          </div>
        </div>
      </div>

      <!-- Bottom 3D Navigation HUD -->
      <footer class="aa-splat-foot">
        <div class="aa-splat-controls">
          <div class="aa-seg" role="group" aria-label="Navigation mode">
            <button
              type="button"
              :class="{ 'is-active': navMode === 'orbit' }"
              @click="setMode('orbit')"
            >
              {{ t('ORBIT') }}
            </button>
            <button
              type="button"
              :class="{ 'is-active': navMode === 'fly' }"
              @click="setMode('fly')"
            >
              {{ t('FLY (WASD)') }}
            </button>
          </div>

          <button
            type="button"
            class="aa-sv-btn"
            :class="{ 'is-active': flipY }"
            :title="t('Flip Y axis for COLMAP / OpenCV captures')"
            @click="toggleFlipY"
          >
            {{ t('FLIP Y') }}
          </button>
          <button
            type="button"
            class="aa-sv-btn"
            :class="{ 'is-active': autoRotate }"
            :title="t('Toggle smooth 3D orbit turntable')"
            @click="toggleAutoRotate"
          >
            {{ t('SPIN') }}
          </button>
          <button
            type="button"
            class="aa-sv-btn"
            :class="{ 'is-active': gridVisible }"
            :title="t('Toggle floor reference grid')"
            @click="toggleGrid"
          >
            {{ t('GRID') }}
          </button>
          <button type="button" class="aa-sv-btn" @click="resetView">
            {{ t('RESET VIEW') }}
          </button>

          <button
            v-if="store.canDelete(splat)"
            type="button"
            class="aa-sv-btn"
            :disabled="thumbSaving"
            :title="t('Save current 3D view as the globe pin thumbnail')"
            @click="snapPinThumbnail"
          >
            {{ thumbSaved ? t('PIN THUMB SAVED') : thumbSaving ? t('SAVING…') : t('SET PIN THUMB') }}
          </button>
          <button
            v-if="store.canDelete(splat)"
            type="button"
            class="aa-sv-btn is-danger"
            @click="onDelete"
          >
            {{ t('DELETE') }}
          </button>
        </div>

        <div class="aa-splat-hint">
          <span v-if="navMode === 'orbit'">
            {{ t('Drag: Orbit · Right-drag: Pan · Scroll: Zoom · F: Fullscreen') }}
          </span>
          <span v-else>
            {{ t('WASD / Arrows: Fly · Q/E: Down/Up · Drag: Look · Shift: Boost') }}
          </span>
          <span v-if="splat.description" class="aa-splat-desc"> · {{ splat.description }}</span>
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.aa-splat-modal {
  position: fixed;
  inset: 0;
  z-index: 9060;
  background: rgba(4, 9, 14, 0.84);
  backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  padding: 16px;
}
.aa-splat-modal.is-fullscreen {
  padding: 0;
  background: #04080d;
}
.aa-splat-card {
  width: min(1040px, calc(100vw - 32px));
  height: min(740px, 90vh);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  background: rgba(9, 15, 21, 0.96);
  border: 1px solid rgba(157, 193, 201, 0.34);
  border-radius: 14px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72);
  overflow: hidden;
  color: #dce6e6;
}
.aa-splat-modal.is-fullscreen .aa-splat-card {
  width: 100vw;
  height: 100vh;
  border-radius: 0;
  border: 0;
}
.aa-splat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  background: linear-gradient(180deg, rgba(34, 48, 56, 0.98), rgba(20, 31, 38, 0.98));
  border-bottom: 1px solid rgba(157, 193, 201, 0.24);
  flex-wrap: wrap;
}
.aa-splat-head__info {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.aa-splat-head__mark {
  font: 700 10px/1 var(--font-mono, monospace);
  color: #31d3df;
  letter-spacing: 0.06em;
}
.aa-splat-head__title {
  font: 600 12.5px/1.2 var(--font-mono, monospace);
  color: #edf5f7;
}
.aa-splat-head__meta {
  font: 400 11px/1.2 var(--font-mono, monospace);
  color: #9bb1b8;
}
.aa-splat-chip {
  font: 600 9.5px/1 var(--font-mono, monospace);
  padding: 3px 6px;
  border-radius: 3px;
  color: #a6ead5;
  background: rgba(49, 211, 223, 0.12);
  border: 1px solid rgba(49, 211, 223, 0.28);
}
.aa-splat-head__actions {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
}
.aa-splat-idx {
  font: 600 10.5px/1 var(--font-mono, monospace);
  color: #92aab5;
  margin-right: 3px;
}
.aa-splat-stage {
  position: relative;
  min-height: 0;
  background: #060b10;
  overflow: hidden;
}
.aa-splat-canvas {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
  cursor: grab;
}
.aa-splat-canvas:active {
  cursor: grabbing;
}
.aa-splat-overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(6, 11, 16, 0.72);
  pointer-events: none;
}
.aa-splat-loader {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(300px, 80%);
  padding: 14px 16px;
  border-radius: 8px;
  background: rgba(11, 19, 27, 0.94);
  border: 1px solid rgba(49, 211, 223, 0.36);
  font: 600 11px/1.2 var(--font-mono, monospace);
  color: #dce6e6;
}
.aa-splat-bar {
  height: 5px;
  border-radius: 99px;
  background: rgba(157, 193, 201, 0.16);
  overflow: hidden;
}
.aa-splat-bar__fill {
  height: 100%;
  background: linear-gradient(90deg, #31d3df, #a6ead5);
  transition: width 140ms ease;
}
.aa-splat-error {
  max-width: 420px;
  padding: 14px 16px;
  border-radius: 8px;
  background: rgba(25, 16, 14, 0.94);
  border: 1px solid rgba(246, 178, 107, 0.5);
  color: #ffd39b;
  font: 500 11.5px/1.4 var(--font-mono, monospace);
}
.aa-splat-error p {
  margin: 6px 0 0;
  color: #e6c6a2;
}
.aa-splat-foot {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  background: rgba(8, 14, 20, 0.96);
  border-top: 1px solid rgba(157, 193, 201, 0.22);
}
.aa-splat-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.aa-seg {
  display: inline-flex;
  border: 1px solid rgba(157, 193, 201, 0.3);
  border-radius: 5px;
  overflow: hidden;
}
.aa-seg button {
  padding: 5px 9px;
  border: 0;
  background: rgba(12, 20, 28, 0.85);
  color: #9bb1b8;
  font: 600 10px/1 var(--font-mono, monospace);
  cursor: pointer;
}
.aa-seg button.is-active {
  background: rgba(49, 211, 223, 0.24);
  color: #e9ffff;
}
.aa-sv-btn {
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid rgba(157, 193, 201, 0.28);
  background: rgba(12, 20, 28, 0.85);
  color: #d0dfe3;
  font: 600 10px/1 var(--font-mono, monospace);
  cursor: pointer;
}
.aa-sv-btn:hover:not(:disabled) {
  border-color: rgba(157, 193, 201, 0.6);
  color: #ffffff;
}
.aa-sv-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.aa-sv-btn.is-active,
.aa-sv-btn.is-accent {
  border-color: rgba(49, 211, 223, 0.56);
  background: rgba(49, 211, 223, 0.18);
  color: #a6ead5;
}
.aa-sv-btn.is-danger {
  border-color: rgba(244, 114, 114, 0.45);
  color: #fca5a5;
}
.aa-sv-btn.is-danger:hover {
  background: rgba(244, 114, 114, 0.18);
}
.aa-splat-hint {
  font: 400 10.5px/1.3 var(--font-mono, monospace);
  color: #8ea7b2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aa-splat-desc {
  color: #b2c7cf;
}
@media (max-width: 600px), (max-height: 500px) {
  .aa-splat-hint, .aa-splat-head__meta, .aa-splat-chip { display: none; }
  .aa-splat-head__title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .aa-splat-foot { max-height: 28vh; overflow-y: auto; }
}
</style>
