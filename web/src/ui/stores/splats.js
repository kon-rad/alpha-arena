import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

const EDIT_TOKENS_KEY = 'arena-splat-edit-tokens-v1';

function loadEditTokens() {
  try {
    const raw = window.localStorage?.getItem(EDIT_TOKENS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveEditTokens(map) {
  try {
    window.localStorage?.setItem(EDIT_TOKENS_KEY, JSON.stringify(map));
  } catch {
    // storage may be unavailable
  }
}

export function detectSplatFormat(fileName = '') {
  const m = /\.([a-z0-9]+)$/i.exec(String(fileName).trim());
  const ext = m ? m[1].toLowerCase() : '';
  return ['spz', 'sog', 'ply', 'splat', 'ksplat'].includes(ext) ? ext : '';
}

export const useSplatsStore = defineStore('arena-gaussian-splats', () => {
  const items = ref([]);
  const localItems = ref([]);
  const loading = ref(false);
  const error = ref('');

  // Layer toggle in DATA LAYERS
  const layerEnabled = ref(true);

  // Viewer modal state
  const activeSplat = ref(null); // splat record (from server, local preview, or AGDL)
  const viewerFullscreen = ref(false);

  // Create / upload modal & globe coordinate picker
  const createOpen = ref(false);
  const pickingLocation = ref(false);
  const pickedCoords = ref(null); // { lat, lon }

  // Edit tokens for locally created anonymous splats
  const editTokens = ref(loadEditTokens());

  // Globe bridge callbacks registered by attachSplatsGlobe
  let globeBridge = null;

  const allItems = computed(() => [...localItems.value, ...items.value]);

  const activeIndex = computed(() => {
    if (!activeSplat.value) return -1;
    return allItems.value.findIndex((s) => s.id === activeSplat.value.id);
  });

  function registerGlobeBridge(bridge) {
    globeBridge = bridge;
  }

  function setGlobePaused(paused) {
    globeBridge?.setGlobePaused?.(Boolean(paused));
  }

  function flyToSplat(splat) {
    if (!splat || !Number.isFinite(splat.lat) || !Number.isFinite(splat.lon)) return;
    globeBridge?.flyTo?.(splat.lon, splat.lat, Math.max(1200, (splat.altM || 0) + 1800));
  }

  function getCurrentCameraCoords() {
    return globeBridge?.getCameraCenter?.() || null;
  }

  function canDelete(splat) {
    if (!splat || splat.isCurated) return false;
    if (splat.isLocal) return true;
    return Boolean(splat.canManage || editTokens.value[splat.id]);
  }

  async function load() {
    loading.value = true;
    error.value = '';
    try {
      const res = await fetch('/api/v1/splats', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      items.value = Array.isArray(data.items) ? data.items : [];
    } catch (err) {
      error.value = err?.message || 'Failed to load Gaussian Splats';
    } finally {
      loading.value = false;
    }
  }

  function openSplat(idOrRecord, { fullscreen = false } = {}) {
    const target =
      typeof idOrRecord === 'string'
        ? allItems.value.find((s) => s.id === idOrRecord) || null
        : idOrRecord;
    if (!target) return;
    activeSplat.value = target;
    viewerFullscreen.value = Boolean(fullscreen);
  }

  function closeViewer() {
    activeSplat.value = null;
    viewerFullscreen.value = false;
    setGlobePaused(false);
  }

  function stepViewer(delta) {
    const list = allItems.value;
    if (!list.length || activeIndex.value < 0) return;
    const next = activeIndex.value + delta;
    if (next < 0 || next >= list.length) return;
    activeSplat.value = list[next];
  }

  function openCreateModal() {
    createOpen.value = true;
    pickingLocation.value = false;
  }

  function closeCreateModal() {
    createOpen.value = false;
    pickingLocation.value = false;
  }

  function startLocationPick() {
    pickingLocation.value = true;
  }

  function cancelLocationPick() {
    pickingLocation.value = false;
  }

  function completeLocationPick(coords) {
    if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lon)) {
      pickedCoords.value = {
        lat: Math.round(coords.lat * 1e6) / 1e6,
        lon: Math.round(coords.lon * 1e6) / 1e6,
      };
    }
    pickingLocation.value = false;
  }

  /**
   * Add a local browser-only splat pin using an Object URL (instant preview, no upload).
   */
  function addLocalPreview({
    file,
    title,
    description = '',
    placeName = '',
    lat,
    lon,
    altM = 0,
    flipY = false,
  }) {
    const format = detectSplatFormat(file?.name || '');
    if (!format) {
      throw new Error('Unsupported file format. Use .spz, .sog, .ply, .splat, or .ksplat');
    }
    const objectUrl = URL.createObjectURL(file);
    const id = `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const record = {
      id,
      ownerWallet: null,
      creatorName: 'Local Preview',
      title: String(title || file.name).trim().slice(0, 120),
      description: String(description || '').trim().slice(0, 600),
      placeName: String(placeName || '').trim().slice(0, 160),
      lat: Number(lat),
      lon: Number(lon),
      altM: Number(altM) || 0,
      headingDeg: 0,
      visibility: 'private',
      sourceKind: 'local-preview',
      engine: 'browser-local',
      format,
      assetUrl: objectUrl,
      thumbUrl: null,
      fileBytes: file.size || null,
      splatCount: null,
      cameraPose: { flipY: Boolean(flipY) },
      capturedAt: now,
      createdAt: now,
      updatedAt: now,
      isCurated: false,
      isLocal: true,
      canManage: true,
    };
    localItems.value = [record, ...localItems.value];
    layerEnabled.value = true;
    return record;
  }

  async function uploadSplat({
    file,
    title,
    description = '',
    placeName = '',
    lat,
    lon,
    altM = 0,
    headingDeg = 0,
    visibility = 'public',
    flipY = false,
    creatorName = '',
  }) {
    const format = detectSplatFormat(file?.name || '');
    if (!format) {
      throw new Error('Unsupported file format. Use .spz, .sog, .ply, .splat, or .ksplat');
    }
    const qs = new URLSearchParams({
      title: String(title || '').trim(),
      description: String(description || '').trim(),
      placeName: String(placeName || '').trim(),
      lat: String(lat),
      lon: String(lon),
      altM: String(altM || 0),
      headingDeg: String(headingDeg || 0),
      visibility: String(visibility || 'public'),
      format,
      fileName: file.name || `scene.${format}`,
      flipY: flipY ? '1' : '0',
    });
    if (creatorName) qs.set('creatorName', String(creatorName).trim());

    const res = await fetch(`/api/v1/splats/upload?${qs.toString()}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Upload failed (HTTP ${res.status})`);
    }
    if (data.editToken && data.item?.id) {
      const nextTokens = { ...editTokens.value, [data.item.id]: data.editToken };
      editTokens.value = nextTokens;
      saveEditTokens(nextTokens);
    }
    layerEnabled.value = true;
    await load();
    return data.item;
  }

  async function registerExternalUrl({
    assetUrl,
    format,
    title,
    description = '',
    placeName = '',
    lat,
    lon,
    altM = 0,
    visibility = 'public',
    flipY = false,
  }) {
    const res = await fetch('/api/v1/splats', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assetUrl,
        format,
        title,
        description,
        placeName,
        lat: Number(lat),
        lon: Number(lon),
        altM: Number(altM) || 0,
        visibility,
        cameraPose: { flipY: Boolean(flipY) },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Create failed (HTTP ${res.status})`);
    }
    if (data.editToken && data.item?.id) {
      const nextTokens = { ...editTokens.value, [data.item.id]: data.editToken };
      editTokens.value = nextTokens;
      saveEditTokens(nextTokens);
    }
    layerEnabled.value = true;
    await load();
    return data.item;
  }

  async function uploadThumbnail(id, blob) {
    if (!id || !blob) return;
    const localIdx = localItems.value.findIndex((s) => s.id === id);
    if (localIdx >= 0) {
      const url = URL.createObjectURL(blob);
      const updated = { ...localItems.value[localIdx], thumbUrl: url };
      localItems.value = localItems.value.map((s, i) => (i === localIdx ? updated : s));
      if (activeSplat.value?.id === id) activeSplat.value = updated;
      return;
    }
    const headers = { 'Content-Type': blob.type || 'image/webp' };
    if (editTokens.value[id]) headers['X-Splat-Edit-Token'] = editTokens.value[id];
    const res = await fetch(`/api/v1/splats/${encodeURIComponent(id)}/thumb`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers,
      body: blob,
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.item) {
        items.value = items.value.map((s) => (s.id === id ? data.item : s));
        if (activeSplat.value?.id === id) activeSplat.value = data.item;
      }
    }
  }

  async function deleteSplat(id) {
    const local = localItems.value.find((s) => s.id === id);
    if (local) {
      if (local.assetUrl?.startsWith('blob:')) URL.revokeObjectURL(local.assetUrl);
      if (local.thumbUrl?.startsWith('blob:')) URL.revokeObjectURL(local.thumbUrl);
      localItems.value = localItems.value.filter((s) => s.id !== id);
      if (activeSplat.value?.id === id) closeViewer();
      return;
    }
    const headers = {};
    if (editTokens.value[id]) headers['X-Splat-Edit-Token'] = editTokens.value[id];
    const res = await fetch(`/api/v1/splats/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Delete failed (HTTP ${res.status})`);
    if (editTokens.value[id]) {
      const nextTokens = { ...editTokens.value };
      delete nextTokens[id];
      editTokens.value = nextTokens;
      saveEditTokens(nextTokens);
    }
    if (activeSplat.value?.id === id) closeViewer();
    await load();
  }

  return {
    items,
    localItems,
    allItems,
    loading,
    error,
    layerEnabled,
    activeSplat,
    activeIndex,
    viewerFullscreen,
    createOpen,
    pickingLocation,
    pickedCoords,
    registerGlobeBridge,
    setGlobePaused,
    flyToSplat,
    getCurrentCameraCoords,
    canDelete,
    load,
    openSplat,
    closeViewer,
    stepViewer,
    openCreateModal,
    closeCreateModal,
    startLocationPick,
    cancelLocationPick,
    completeLocationPick,
    addLocalPreview,
    uploadSplat,
    registerExternalUrl,
    uploadThumbnail,
    deleteSplat,
  };
});
