<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { detectSplatFormat, useSplatsStore } from '../../stores/splats.js';

const store = useSplatsStore();

const sourceTab = ref('file'); // 'file' | 'url'
const selectedFile = ref(null);
const externalUrl = ref('');
const externalFormat = ref('spz');
const title = ref('');
const placeName = ref('');
const description = ref('');
const lat = ref('35.6586');
const lon = ref('139.7454');
const altM = ref('0');
const visibility = ref('public');
const flipY = ref(true);
const submitting = ref(false);
const errorMsg = ref('');
const dragOver = ref(false);

const fileInput = ref(null);

const detectedFormat = computed(() =>
  selectedFile.value ? detectSplatFormat(selectedFile.value.name) : '',
);

const fileSizeText = computed(() => {
  const bytes = selectedFile.value?.size;
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
});

watch(
  () => store.pickedCoords,
  (coords) => {
    if (!coords) return;
    lat.value = String(coords.lat);
    lon.value = String(coords.lon);
  },
);

watch(
  () => store.createOpen,
  (open) => {
    if (!open) return;
    errorMsg.value = '';
    const cam = store.getCurrentCameraCoords();
    if (cam && !store.pickedCoords) {
      lat.value = cam.lat.toFixed(5);
      lon.value = cam.lon.toFixed(5);
    }
  },
);

function acceptFile(file) {
  errorMsg.value = '';
  if (!file) return;
  const fmt = detectSplatFormat(file.name);
  if (!fmt) {
    errorMsg.value = t(
      'Unsupported file format. Please choose a .spz, .sog, .ply, .splat, or .ksplat file.',
    );
    return;
  }
  if (file.size > 40 * 1024 * 1024) {
    errorMsg.value = t('File exceeds 40 MB upload limit. Compress to .spz (~10x smaller) or preview locally.');
  }
  selectedFile.value = file;
  if (!title.value.trim()) {
    title.value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 80);
  }
  // COLMAP/3DGS .ply files are commonly +Y down; .spz/.sog vary, toggle stays editable live in viewer
  flipY.value = fmt === 'ply';
}

function onFileChange(e) {
  const f = e.target?.files?.[0];
  if (f) acceptFile(f);
}

function onDrop(e) {
  dragOver.value = false;
  const f = e.dataTransfer?.files?.[0];
  if (f) acceptFile(f);
}

function useCurrentCamera() {
  const cam = store.getCurrentCameraCoords();
  if (!cam) {
    errorMsg.value = t('Move the globe over Earth to capture camera coordinates.');
    return;
  }
  lat.value = cam.lat.toFixed(5);
  lon.value = cam.lon.toFixed(5);
  errorMsg.value = '';
}

function validateCoords() {
  const la = Number(lat.value);
  const lo = Number(lon.value);
  if (!Number.isFinite(la) || la < -90 || la > 90) {
    throw new Error('Latitude must be between -90 and 90');
  }
  if (!Number.isFinite(lo) || lo < -180 || lo > 180) {
    throw new Error('Longitude must be between -180 and 180');
  }
  return { la, lo };
}

function previewLocally() {
  errorMsg.value = '';
  try {
    if (!selectedFile.value) throw new Error('Choose a Gaussian Splat file first');
    const { la, lo } = validateCoords();
    const record = store.addLocalPreview({
      file: selectedFile.value,
      title: title.value || selectedFile.value.name,
      description: description.value,
      placeName: placeName.value,
      lat: la,
      lon: lo,
      altM: Number(altM.value) || 0,
      flipY: flipY.value,
    });
    store.closeCreateModal();
    store.openSplat(record, { fullscreen: false });
  } catch (err) {
    errorMsg.value = err?.message || 'Failed to open local splat preview';
  }
}

async function publishSplat() {
  errorMsg.value = '';
  submitting.value = true;
  try {
    const { la, lo } = validateCoords();
    if (!title.value.trim()) throw new Error('Please enter a title for this 3D pin');
    let created;
    if (sourceTab.value === 'file') {
      if (!selectedFile.value) throw new Error('Choose a .spz, .sog, .ply, .splat, or .ksplat file');
      if (selectedFile.value.size > 40 * 1024 * 1024) {
        throw new Error('File exceeds 40 MB server upload limit. Use Preview Locally or compress to .spz.');
      }
      created = await store.uploadSplat({
        file: selectedFile.value,
        title: title.value,
        description: description.value,
        placeName: placeName.value,
        lat: la,
        lon: lo,
        altM: Number(altM.value) || 0,
        visibility: visibility.value,
        flipY: flipY.value,
      });
    } else {
      const url = externalUrl.value.trim();
      if (!url) throw new Error('Enter an HTTPS URL to a .spz, .sog, .ply, .splat, or .ksplat file');
      const fmt = detectSplatFormat(url) || externalFormat.value;
      created = await store.registerExternalUrl({
        assetUrl: url,
        format: fmt,
        title: title.value,
        description: description.value,
        placeName: placeName.value,
        lat: la,
        lon: lo,
        altM: Number(altM.value) || 0,
        visibility: visibility.value,
        flipY: flipY.value,
      });
    }
    store.closeCreateModal();
    if (created) {
      store.openSplat(created, { fullscreen: false });
    }
  } catch (err) {
    errorMsg.value = err?.message || 'Failed to publish splat pin';
  } finally {
    submitting.value = false;
  }
}

function onKey(e) {
  if (e.key === 'Escape') {
    if (store.pickingLocation) {
      store.cancelLocationPick();
    } else if (store.createOpen) {
      store.closeCreateModal();
    }
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <!-- Non-blocking banner while user clicks on the globe to pick a pin coordinate -->
  <div v-if="store.createOpen && store.pickingLocation" class="aa-pick-banner" role="status">
    <span class="aa-pick-banner__dot"></span>
    <span>{{ t('Click anywhere on the 3D globe to place your Gaussian Splat pin') }}</span>
    <button type="button" class="aa-splat-btn" @click="store.cancelLocationPick()">
      {{ t('Cancel (Esc)') }}
    </button>
  </div>

  <!-- Create / Upload Splat Modal -->
  <div
    v-else-if="store.createOpen"
    class="aa-splat-create-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Create 3D Gaussian Splat Pin"
    @click.self="store.closeCreateModal()"
  >
    <div class="aa-splat-create">
      <header class="aa-splat-create__head">
        <div class="aa-splat-create__title">
          <span class="aa-splat-create__icon">◈</span>
          <span>{{ t('ADD 3D GAUSSIAN SPLAT PIN') }}</span>
        </div>
        <button
          type="button"
          class="aa-splat-close"
          :aria-label="t('Close')"
          @click="store.closeCreateModal()"
        >
          ×
        </button>
      </header>

      <div class="aa-splat-create__body">
        <div class="aa-splat-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            :aria-selected="sourceTab === 'file'"
            :class="{ 'is-active': sourceTab === 'file' }"
            @click="sourceTab = 'file'"
          >
            {{ t('UPLOAD FILE (.SPZ / .SOG / .PLY)') }}
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="sourceTab === 'url'"
            :class="{ 'is-active': sourceTab === 'url' }"
            @click="sourceTab = 'url'"
          >
            {{ t('LINK HTTPS URL') }}
          </button>
        </div>

        <!-- File dropzone -->
        <div
          v-if="sourceTab === 'file'"
          class="aa-dropzone"
          :class="{ 'is-over': dragOver, 'has-file': Boolean(selectedFile) }"
          @dragover.prevent="dragOver = true"
          @dragleave="dragOver = false"
          @drop.prevent="onDrop"
          @click="fileInput?.click()"
        >
          <input
            ref="fileInput"
            type="file"
            accept=".spz,.sog,.ply,.splat,.ksplat"
            hidden
            @change="onFileChange"
          />
          <template v-if="selectedFile">
            <strong>{{ selectedFile.name }}</strong>
            <small>{{ detectedFormat.toUpperCase() }} · {{ fileSizeText }} · {{ t('Click to replace') }}</small>
          </template>
          <template v-else>
            <strong>{{ t('Drop a 3D Gaussian Splat file or click to browse') }}</strong>
            <small>{{ t('Supports .spz (recommended, ~10× smaller), .sog, .ply, .splat, .ksplat · up to 40 MB') }}</small>
          </template>
        </div>

        <!-- External HTTPS URL input -->
        <div v-else class="aa-grid-2">
          <label class="aa-field aa-span-2">
            <span>{{ t('HTTPS Splat URL') }}</span>
            <input
              v-model="externalUrl"
              type="url"
              placeholder="https://cdn.example.com/scenes/location.spz"
            />
          </label>
          <label class="aa-field">
            <span>{{ t('Format') }}</span>
            <select v-model="externalFormat">
              <option value="spz">.spz (Niantic compressed)</option>
              <option value="sog">.sog (PlayCanvas)</option>
              <option value="ply">.ply (Standard 3DGS)</option>
              <option value="splat">.splat</option>
              <option value="ksplat">.ksplat</option>
            </select>
          </label>
        </div>

        <div class="aa-grid-2">
          <label class="aa-field aa-span-2">
            <span>{{ t('Title') }}</span>
            <input v-model="title" type="text" maxlength="120" :placeholder="t('e.g. Shibuya Crossing Dusk Scan')" />
          </label>
          <label class="aa-field">
            <span>{{ t('Place Name (optional)') }}</span>
            <input v-model="placeName" type="text" maxlength="160" :placeholder="t('Tokyo, Japan')" />
          </label>
          <label class="aa-field">
            <span>{{ t('Visibility') }}</span>
            <select v-model="visibility">
              <option value="public">{{ t('Public (visible on globe)') }}</option>
              <option value="unlisted">{{ t('Unlisted (direct link)') }}</option>
              <option value="private">{{ t('Private (your wallet only)') }}</option>
            </select>
          </label>
        </div>

        <!-- Geolocation Picker -->
        <div class="aa-geo-box">
          <div class="aa-geo-box__head">
            <span>{{ t('MAP PIN LOCATION (WGS84)') }}</span>
            <div class="aa-geo-box__btns">
              <button type="button" class="aa-splat-btn is-accent" @click="store.startLocationPick()">
                ◎ {{ t('Pick on Globe') }}
              </button>
              <button type="button" class="aa-splat-btn" @click="useCurrentCamera">
                {{ t('Use Current View') }}
              </button>
            </div>
          </div>
          <div class="aa-grid-3">
            <label class="aa-field">
              <span>{{ t('Latitude') }}</span>
              <input v-model="lat" type="number" step="0.00001" min="-90" max="90" />
            </label>
            <label class="aa-field">
              <span>{{ t('Longitude') }}</span>
              <input v-model="lon" type="number" step="0.00001" min="-180" max="180" />
            </label>
            <label class="aa-field">
              <span>{{ t('Alt (m)') }}</span>
              <input v-model="altM" type="number" step="1" min="-500" max="100000" />
            </label>
          </div>
        </div>

        <label class="aa-field">
          <span>{{ t('Description (optional)') }}</span>
          <textarea
            v-model="description"
            rows="2"
            maxlength="600"
            :placeholder="t('Capture gear, date, or notes about this 3D scene')"
          ></textarea>
        </label>

        <label class="aa-check-row">
          <input v-model="flipY" type="checkbox" />
          <span>{{ t('Flip Y-axis on load (recommended for COLMAP / OpenCV .ply exports; toggleable anytime in 3D viewer)') }}</span>
        </label>

        <p v-if="errorMsg" class="aa-splat-err" role="alert">{{ errorMsg }}</p>
      </div>

      <footer class="aa-splat-create__foot">
        <button
          v-if="sourceTab === 'file'"
          type="button"
          class="aa-splat-btn"
          :disabled="!selectedFile || submitting"
          :title="t('Pin locally in your browser without uploading to the server')"
          @click="previewLocally"
        >
          {{ t('Preview Locally (Instant)') }}
        </button>
        <div class="aa-splat-create__right">
          <button type="button" class="aa-splat-btn" @click="store.closeCreateModal()">
            {{ t('Cancel') }}
          </button>
          <button
            type="button"
            class="aa-splat-btn is-primary"
            :disabled="submitting"
            @click="publishSplat"
          >
            {{ submitting ? t('Publishing…') : t('Publish Pin to Globe') }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.aa-pick-banner {
  position: fixed;
  top: calc(var(--arena-desk-height, 34px) + 14px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 9100;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-radius: 10px;
  background: rgba(10, 17, 24, 0.94);
  border: 1px solid #31d3df;
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.55);
  color: #dce6e6;
  font: 600 11.5px/1.2 var(--font-mono, monospace);
}
.aa-pick-banner__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #31d3df;
  box-shadow: 0 0 8px #31d3df;
}
.aa-splat-create-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9050;
  background: rgba(4, 9, 14, 0.78);
  backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  padding: 16px;
}
.aa-splat-create {
  width: min(560px, calc(100vw - 32px));
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  background: rgba(10, 16, 22, 0.96);
  border: 1px solid rgba(157, 193, 201, 0.32);
  border-radius: 14px;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.62);
  overflow: hidden;
  color: #dce6e6;
}
.aa-splat-create__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: linear-gradient(180deg, rgba(38, 51, 59, 0.98), rgba(24, 36, 42, 0.97));
  border-bottom: 1px solid rgba(157, 193, 201, 0.24);
}
.aa-splat-create__title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font: 600 11px/1.2 var(--font-mono, monospace);
  letter-spacing: 0.05em;
}
.aa-splat-create__icon {
  color: #31d3df;
  font-size: 13px;
}
.aa-splat-close {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid rgba(157, 193, 201, 0.3);
  background: rgba(8, 14, 19, 0.5);
  color: #dce6e6;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.aa-splat-close:hover {
  border-color: #31d3df;
  color: #ffffff;
}
.aa-splat-create__body {
  padding: 12px 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aa-splat-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.aa-splat-tabs button {
  padding: 7px 8px;
  border-radius: 6px;
  border: 1px solid rgba(157, 193, 201, 0.24);
  background: rgba(13, 22, 30, 0.72);
  color: #9bb1b8;
  font: 600 10.5px/1 var(--font-mono, monospace);
  cursor: pointer;
}
.aa-splat-tabs button.is-active {
  border-color: #31d3df;
  background: rgba(49, 211, 223, 0.14);
  color: #a6ead5;
}
.aa-dropzone {
  padding: 16px 12px;
  border-radius: 8px;
  border: 1px dashed rgba(157, 193, 201, 0.38);
  background: rgba(8, 14, 20, 0.8);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  text-align: center;
  cursor: pointer;
}
.aa-dropzone.is-over,
.aa-dropzone:hover {
  border-color: #31d3df;
  background: rgba(49, 211, 223, 0.08);
}
.aa-dropzone.has-file {
  border-style: solid;
  border-color: rgba(166, 234, 213, 0.55);
}
.aa-dropzone strong {
  font: 600 12px/1.3 var(--font-mono, monospace);
  color: #e2edf0;
}
.aa-dropzone small {
  font: 400 10.5px/1.3 var(--font-mono, monospace);
  color: #92aab5;
}
.aa-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.aa-grid-3 {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 8px;
}
.aa-span-2 {
  grid-column: span 2;
}
.aa-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aa-field span {
  font: 600 10px/1 var(--font-mono, monospace);
  letter-spacing: 0.04em;
  color: #9bb1b8;
  text-transform: uppercase;
}
.aa-field input,
.aa-field select,
.aa-field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid rgba(157, 193, 201, 0.28);
  background: rgba(6, 11, 16, 0.9);
  color: #e2edf0;
  font: 500 12px/1.3 var(--font-mono, monospace);
}
.aa-field input:focus,
.aa-field select:focus,
.aa-field textarea:focus {
  outline: none;
  border-color: #31d3df;
}
.aa-geo-box {
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid rgba(157, 193, 201, 0.22);
  background: rgba(8, 15, 21, 0.72);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aa-geo-box__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aa-geo-box__head > span {
  font: 600 10px/1 var(--font-mono, monospace);
  color: #a3d8c8;
  letter-spacing: 0.05em;
}
.aa-geo-box__btns {
  display: flex;
  gap: 6px;
}
.aa-check-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font: 400 11px/1.35 var(--font-mono, monospace);
  color: #a7bbc1;
  cursor: pointer;
}
.aa-check-row input {
  margin-top: 2px;
  accent-color: #31d3df;
}
.aa-splat-err {
  margin: 0;
  padding: 7px 9px;
  border-radius: 5px;
  background: rgba(246, 178, 107, 0.12);
  border: 1px solid rgba(246, 178, 107, 0.45);
  color: #ffd39b;
  font: 500 11px/1.35 var(--font-mono, monospace);
}
.aa-splat-create__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-top: 1px solid rgba(157, 193, 201, 0.2);
  background: rgba(8, 13, 18, 0.9);
  flex-wrap: wrap;
}
.aa-splat-create__right {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.aa-splat-btn {
  padding: 6px 10px;
  border-radius: 5px;
  border: 1px solid rgba(157, 193, 201, 0.3);
  background: rgba(15, 24, 32, 0.85);
  color: #dce6e6;
  font: 600 10.5px/1.1 var(--font-mono, monospace);
  cursor: pointer;
}
.aa-splat-btn:hover:not(:disabled) {
  border-color: rgba(157, 193, 201, 0.6);
}
.aa-splat-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.aa-splat-btn.is-accent {
  border-color: rgba(49, 211, 223, 0.48);
  color: #a6ead5;
  background: rgba(49, 211, 223, 0.14);
}
.aa-splat-btn.is-primary {
  border-color: #31d3df;
  background: rgba(49, 211, 223, 0.22);
  color: #eaffff;
}
.aa-splat-btn.is-primary:hover:not(:disabled) {
  background: rgba(49, 211, 223, 0.34);
}
@media (max-width: 540px) {
  .aa-grid-2, .aa-grid-3 { grid-template-columns: minmax(0, 1fr); }
  .aa-geo-box__head, .aa-geo-box__btns { flex-wrap: wrap; }
}
</style>
