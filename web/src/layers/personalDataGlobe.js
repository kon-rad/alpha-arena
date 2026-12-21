import * as Cesium from 'cesium';
import { watch } from 'vue';
import { worldClock } from '../time/worldClock.js';
import {
  PIN_SIZE_PX,
  isItemVisibleAtTime,
  itemTimestampMs,
  resolveMediaUrl,
} from '../arena/agdlClient.js';

const LAYER_CLOCK_ID = 'arena-personal-data';
const MAX_MARKS_ON_TIMELINE = 500;

/**
 * Draw a crisp rounded thumbnail pin (with optional video play badge) onto an offscreen canvas.
 */
function buildPinCanvas(img, size, accentColor, isVideo) {
  const pad = 4;
  const w = size + pad * 2;
  const h = size + pad * 2 + 8; // small pointer notch at bottom
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const r = 7;
  // Drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;

  // Rounded frame + bottom pointer triangle
  ctx.beginPath();
  ctx.moveTo(pad + r, pad);
  ctx.lineTo(pad + size - r, pad);
  ctx.quadraticCurveTo(pad + size, pad, pad + size, pad + r);
  ctx.lineTo(pad + size, pad + size - r);
  ctx.quadraticCurveTo(pad + size, pad + size, pad + size - r, pad + size);
  ctx.lineTo(w / 2 + 5, pad + size);
  ctx.lineTo(w / 2, h - 2);
  ctx.lineTo(w / 2 - 5, pad + size);
  ctx.lineTo(pad + r, pad + size);
  ctx.quadraticCurveTo(pad, pad + size, pad, pad + size - r);
  ctx.lineTo(pad, pad + r);
  ctx.quadraticCurveTo(pad, pad, pad + r, pad);
  ctx.closePath();
  ctx.fillStyle = '#091118';
  ctx.fill();
  ctx.restore();

  // Clip inner square for thumbnail
  ctx.save();
  const inset = pad + 2;
  const inner = size - 4;
  ctx.beginPath();
  ctx.roundRect?.(inset, inset, inner, inner, 5);
  if (!ctx.roundRect) ctx.rect(inset, inset, inner, inner);
  ctx.clip();

  if (img) {
    // Center-crop square
    const iw = img.naturalWidth || img.width || inner;
    const ih = img.naturalHeight || img.height || inner;
    const side = Math.min(iw, ih);
    const sx = (iw - side) / 2;
    const sy = (ih - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, inset, inset, inner, inner);
  } else {
    ctx.fillStyle = '#112230';
    ctx.fillRect(inset, inset, inner, inner);
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.arc(w / 2, pad + size / 2, inner * 0.22, 0, Math.PI * 2);
    ctx.fill();
  }

  // Video play badge
  if (isVideo) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
    ctx.beginPath();
    ctx.arc(w / 2, pad + size / 2, inner * 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    const cx = w / 2 + 1;
    const cy = pad + size / 2;
    const tri = inner * 0.11;
    ctx.moveTo(cx - tri * 0.6, cy - tri);
    ctx.lineTo(cx + tri * 1.1, cy);
    ctx.lineTo(cx - tri * 0.6, cy + tri);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Crisp accent border
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect?.(pad + 1, pad + 1, size - 2, size - 2, 6);
  if (!ctx.roundRect) ctx.rect(pad + 1, pad + 1, size - 2, size - 2);
  ctx.stroke();

  return canvas;
}

function buildDotCanvas(accentColor) {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.beginPath();
    ctx.arc(8, 8, 5, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#061018';
    ctx.stroke();
  }
  return canvas;
}

/**
 * Attach Personal Data Layers + Time-Machine playback to a Cesium Viewer.
 * Returns a teardown function.
 */
export function attachPersonalDataGlobe(viewer, store) {
  if (!viewer || !store) return () => {};

  const dataSource = new Cesium.CustomDataSource('arena-personal-data');
  viewer.dataSources?.add?.(dataSource);

  // Cache of loaded pin canvases by key `${sourceId}:${itemId}:${size}:${accent}`
  const pinImageCache = new Map();
  const pendingLoads = new Set();
  // Entity map: `${sourceId}:${itemId}` -> Cesium.Entity
  const entities = new Map();
  // Track which items were already visible on the previous clock tick so we detect newly revealed items
  let prevVisibleKeys = new Set();
  let lastCameraMoveAt = 0;

  // Register coverage with worldClock so WorldTimeline.vue appears automatically
  worldClock.follow(LAYER_CLOCK_ID, true);
  const unregisterClock = worldClock.register({
    id: LAYER_CLOCK_ID,
    coverage: () => {
      const sorted = store.allActiveItemsSorted;
      if (!sorted.length) return null;
      const start = sorted[0].ts;
      const end = sorted[sorted.length - 1].ts;
      // Downsample marks if > MAX_MARKS_ON_TIMELINE
      const step = Math.max(1, Math.ceil(sorted.length / MAX_MARKS_ON_TIMELINE));
      const marks = [];
      for (let i = 0; i < sorted.length; i += step) {
        const entry = sorted[i];
        marks.push({
          time: entry.ts,
          label: entry.item.title || entry.item.placeName || undefined,
          id: entry.item.id,
          kind: 'personal',
        });
      }
      return { start, end: Math.max(end, start + 1000), marks };
    },
  });

  // Pause auto-follow whenever the user manually grabs/drags or scrolls the globe
  const canvas = viewer.scene?.canvas;
  const onUserCameraInput = () => {
    if (store.hasActiveLayers && store.autoCenter && !store.followPausedByUser) {
      store.followPausedByUser = true;
    }
  };
  canvas?.addEventListener('pointerdown', onUserCameraInput, { passive: true });
  canvas?.addEventListener('wheel', onUserCameraInput, { passive: true });

  // Click handler for opening PersonalMediaLightbox
  const clickHandler = canvas ? new Cesium.ScreenSpaceEventHandler(canvas) : null;
  clickHandler?.setInputAction((movement) => {
    const picked = viewer.scene?.pick?.(movement.position);
    const meta = picked?.id?._arenaPersonalMeta;
    if (meta) {
      store.openLightbox(meta.sourceId, meta.item);
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  function loadThumbPin(source, item, sizePx, accentColor) {
    const cacheKey = `${source.id}:${item.id}:${sizePx}:${accentColor}`;
    if (pinImageCache.has(cacheKey) || pendingLoads.has(cacheKey)) return;
    const thumbRel = item.media?.thumbUrl;
    if (!thumbRel) return;
    pendingLoads.add(cacheKey);
    resolveMediaUrl(source, thumbRel)
      .then((url) => {
        if (!url) return;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          const pin = buildPinCanvas(img, sizePx, accentColor, item.media?.type === 'video');
          pinImageCache.set(cacheKey, pin);
          pendingLoads.delete(cacheKey);
          const ent = entities.get(`${source.id}:${item.id}`);
          if (ent?.billboard) {
            ent.billboard.image = pin;
            viewer.scene?.requestRender?.();
          }
        };
        img.onerror = () => {
          pendingLoads.delete(cacheKey);
        };
        img.src = url;
      })
      .catch(() => {
        pendingLoads.delete(cacheKey);
      });
  }

  function animatePop(entity) {
    if (!entity?.billboard) return;
    const start = performance.now();
    const duration = 340;
    const tick = (now) => {
      const p = Math.min(1, (now - start) / duration);
      // Slight overshoot spring: 0.25 -> 1.15 -> 1.0
      const scale = p < 0.65 ? 0.25 + (p / 0.65) * 0.9 : 1.15 - ((p - 0.65) / 0.35) * 0.15;
      if (entity.billboard) {
        entity.billboard.scale = scale;
        viewer.scene?.requestRender?.();
      }
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function syncAtTime(timeMs) {
    const active = store.activeSources;
    const nextVisibleKeys = new Set();
    let bestCameraTarget = null;

    for (const source of active) {
      const items = store.itemsBySource[source.id] || [];
      const cfg = store.effectivePlayerConfig(source.id);
      const sizePx = PIN_SIZE_PX[cfg.pinSize] || 54;
      const dotCanvas = buildDotCanvas(cfg.accentColor);
      const fallbackPin = buildPinCanvas(null, sizePx, cfg.accentColor, false);

      // Collect visible items for this source so we can enforce maxVisiblePins (newest keep thumbnails)
      const visibleEntries = [];
      for (const item of items) {
        const coords = item.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const vis = isItemVisibleAtTime(item, timeMs, cfg);
        if (!vis.visible) continue;
        visibleEntries.push({ item, coords, opacity: vis.opacity });
      }

      const thumbCutoff = Math.max(0, visibleEntries.length - cfg.maxVisiblePins);

      for (let idx = 0; idx < visibleEntries.length; idx++) {
        const { item, coords, opacity } = visibleEntries[idx];
        const key = `${source.id}:${item.id}`;
        nextVisibleKeys.add(key);

        const useThumb =
          cfg.renderStyle === 'thumbnail-pin' &&
          item.media?.type &&
          item.media.type !== 'none' &&
          idx >= thumbCutoff;

        const cacheKey = `${source.id}:${item.id}:${sizePx}:${cfg.accentColor}`;
        const image = useThumb
          ? pinImageCache.get(cacheKey) || fallbackPin
          : dotCanvas;

        if (useThumb && !pinImageCache.has(cacheKey)) {
          loadThumbPin(source, item, sizePx, cfg.accentColor);
        }

        let entity = entities.get(key);
        if (!entity) {
          entity = dataSource.entities.add({
            id: `personal:${key}`,
            position: Cesium.Cartesian3.fromDegrees(coords[0], coords[1], coords[2] || 0),
            billboard: {
              image,
              verticalOrigin: useThumb
                ? Cesium.VerticalOrigin.BOTTOM
                : Cesium.VerticalOrigin.CENTER,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              color: Cesium.Color.WHITE.withAlpha(opacity),
              scale: 1,
            },
          });
          entity._arenaPersonalMeta = { sourceId: source.id, item };
          entities.set(key, entity);
        } else {
          entity.show = true;
          if (entity.billboard) {
            entity.billboard.image = image;
            entity.billboard.color = Cesium.Color.WHITE.withAlpha(opacity);
          }
        }

        // Newly revealed item during forward playback/scrubbing!
        if (!prevVisibleKeys.has(key)) {
          if (cfg.popEffect === 'scale-pop' || cfg.popEffect === 'pulse') {
            animatePop(entity);
          }
          if (
            cfg.cameraBehavior !== 'none' &&
            (!bestCameraTarget ||
              cfg.cameraPriority > bestCameraTarget.priority ||
              (cfg.cameraPriority === bestCameraTarget.priority &&
                itemTimestampMs(item) >= bestCameraTarget.ts))
          ) {
            bestCameraTarget = {
              lon: coords[0],
              lat: coords[1],
              alt: cfg.cameraAltitudeM,
              behavior: cfg.cameraBehavior,
              priority: cfg.cameraPriority,
              ts: itemTimestampMs(item),
            };
          }
        }
      }
    }

    // Hide entities no longer visible (scrubbed backward or layer turned off)
    for (const [key, entity] of entities.entries()) {
      if (!nextVisibleKeys.has(key)) {
        entity.show = false;
      }
    }

    // Center / fly camera to newly revealed highest-priority item
    if (
      bestCameraTarget &&
      store.autoCenter &&
      !store.followPausedByUser &&
      performance.now() - lastCameraMoveAt > 650
    ) {
      lastCameraMoveAt = performance.now();
      const currentHeight = viewer.camera?.positionCartographic?.height || bestCameraTarget.alt;
      const targetHeight =
        bestCameraTarget.behavior === 'fly-to'
          ? bestCameraTarget.alt
          : Math.min(currentHeight, Math.max(bestCameraTarget.alt, 80_000));
      viewer.camera?.flyTo?.({
        destination: Cesium.Cartesian3.fromDegrees(
          bestCameraTarget.lon,
          bestCameraTarget.lat,
          targetHeight,
        ),
        duration: 1.1,
      });
    }

    prevVisibleKeys = nextVisibleKeys;
    viewer.scene?.requestRender?.();
  }

  // Subscribe to worldClock updates
  const unsubClock = worldClock.subscribe((state) => {
    if (!store.hasActiveLayers && entities.size === 0) return;
    syncAtTime(state.timeMs);
  });

  // React when sources, active layers, or items change
  const stopWatch = watch(
    () => [store.activeIds, store.itemsBySource, store.sources],
    () => {
      worldClock.coverageChanged();
      syncAtTime(worldClock.getState().timeMs);
    },
    { deep: true },
  );

  // Initial load of user's personal sources (silently no-ops if not signed in)
  store.load();

  return () => {
    stopWatch();
    unsubClock();
    unregisterClock();
    clickHandler?.destroy();
    canvas?.removeEventListener('pointerdown', onUserCameraInput);
    canvas?.removeEventListener('wheel', onUserCameraInput);
    viewer.dataSources?.remove?.(dataSource, true);
    entities.clear();
    pinImageCache.clear();
  };
}
