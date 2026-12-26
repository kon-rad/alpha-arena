/**
 * Lazy-loaded Three.js + SparkJS (@sparkjsdev/spark) 3D Gaussian Splat renderer.
 * Imported dynamically by SplatViewerModal.vue so the initial globe bundle pays 0 KB.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SparkRenderer, SplatMesh, SplatFileType } from '@sparkjsdev/spark';

const FORMAT_TO_SPARK_TYPE = Object.freeze({
  spz: SplatFileType.SPZ,
  sog: SplatFileType.SOG,
  ply: SplatFileType.PLY,
  splat: SplatFileType.SPLAT,
  ksplat: SplatFileType.KSPLAT,
});

function resolveSparkFileType(format = '') {
  const key = String(format || '').toLowerCase().replace(/^\./, '');
  return FORMAT_TO_SPARK_TYPE[key];
}

/**
 * Mount a full interactive 3D Gaussian Splat scene onto a <canvas> element.
 * Supports Orbit mode (OrbitControls) and Fly mode (WASD/Arrows + Q/E + mouse look),
 * live Flip-Y orientation toggle, auto-framing via bounding box, and thumbnail capture.
 */
export async function mountSplatViewport({
  canvas,
  url,
  format = '',
  cameraPose = null,
  onProgress = null,
  onReady = null,
  onError = null,
}) {
  if (!canvas) throw new Error('Missing canvas element');
  if (!url) throw new Error('Missing splat asset URL');

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false, // Recommended by SparkRenderer for 3DGS performance
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true, // Enables crisp thumbnail snapshot capture
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x060b10, 1);

  const scene = new THREE.Scene();
  const spark = new SparkRenderer({ renderer });
  scene.add(spark);

  const width = Math.max(1, canvas.clientWidth || 640);
  const height = Math.max(1, canvas.clientHeight || 420);
  renderer.setSize(width, height, false);

  const camera = new THREE.PerspectiveCamera(58, width / height, 0.05, 500);
  camera.position.set(0, 1.8, 4.5);

  // Subtle spatial reference grid on floor
  const grid = new THREE.GridHelper(12, 24, 0x265966, 0x11242d);
  grid.position.y = -0.06;
  grid.material.transparent = true;
  grid.material.opacity = 0.32;
  scene.add(grid);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = true;
  controls.minDistance = 0.25;
  controls.maxDistance = 150;
  controls.target.set(0, 1.0, 0);
  controls.update();

  let mode = 'orbit'; // 'orbit' | 'fly'
  let autoRotate = false;
  let flipY = Boolean(cameraPose?.flipY);
  let disposed = false;
  let rafId = 0;
  let defaultEye = new THREE.Vector3(0, 1.8, 4.5);
  let defaultTarget = new THREE.Vector3(0, 1.0, 0);
  let sceneRadius = 4.0;

  // Fly-mode keyboard + pointer look state
  const keys = new Set();
  let flyDragging = false;
  let lastPointer = { x: 0, y: 0 };
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');

  function syncFlyEulerFromCamera() {
    euler.setFromQuaternion(camera.quaternion, 'YXZ');
  }

  function onKeyDown(e) {
    if (mode !== 'fly') return;
    if (
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName || '')
    ) {
      return;
    }
    const code = e.code;
    if (
      [
        'KeyW',
        'KeyA',
        'KeyS',
        'KeyD',
        'KeyQ',
        'KeyE',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'ShiftLeft',
        'ShiftRight',
      ].includes(code)
    ) {
      keys.add(code);
      e.preventDefault();
    }
  }

  function onKeyUp(e) {
    keys.delete(e.code);
  }

  function onPointerDown(e) {
    if (mode !== 'fly' || e.button !== 0) return;
    flyDragging = true;
    lastPointer = { x: e.clientX, y: e.clientY };
    syncFlyEulerFromCamera();
    canvas.setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e) {
    if (mode !== 'fly' || !flyDragging) return;
    const dx = e.clientX - lastPointer.x;
    const dy = e.clientY - lastPointer.y;
    lastPointer = { x: e.clientX, y: e.clientY };
    const sensitivity = 0.0042;
    euler.y -= dx * sensitivity;
    euler.x = Math.max(
      -Math.PI / 2 + 0.04,
      Math.min(Math.PI / 2 - 0.04, euler.x - dy * sensitivity),
    );
    camera.quaternion.setFromEuler(euler);
  }

  function onPointerUp(e) {
    if (!flyDragging) return;
    flyDragging = false;
    canvas.releasePointerCapture?.(e.pointerId);
  }

  function onWheel(e) {
    if (mode !== 'fly') return;
    e.preventDefault();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const step = Math.max(0.15, sceneRadius * 0.06) * (e.deltaY > 0 ? -1 : 1);
    camera.position.addScaledVector(forward, step);
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // Build and load SplatMesh
  const fileType = resolveSparkFileType(format);
  const splatMesh = new SplatMesh({
    url,
    ...(fileType ? { fileType } : {}),
    onProgress: (ev) => {
      if (disposed || typeof onProgress !== 'function') return;
      if (ev && ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(1, ev.loaded / ev.total));
      }
    },
  });
  splatMesh.rotation.x = flipY ? Math.PI : 0;
  scene.add(splatMesh);

  function frameFromPoseOrBounds() {
    let box = null;
    try {
      box = splatMesh.getBoundingBox(true);
    } catch {
      box = null;
    }

    if (
      cameraPose &&
      Array.isArray(cameraPose.eye) &&
      cameraPose.eye.length === 3 &&
      Array.isArray(cameraPose.target) &&
      cameraPose.target.length === 3
    ) {
      defaultEye.set(cameraPose.eye[0], cameraPose.eye[1], cameraPose.eye[2]);
      defaultTarget.set(
        cameraPose.target[0],
        cameraPose.target[1],
        cameraPose.target[2],
      );
      sceneRadius = Math.max(2.0, defaultEye.distanceTo(defaultTarget));
    } else if (box && !box.isEmpty()) {
      const center = new THREE.Vector3();
      const size = new THREE.Vector3();
      box.getCenter(center);
      box.getSize(size);
      // Transform center if flipped
      if (flipY) {
        center.y = -center.y;
        center.z = -center.z;
      }
      const radius = Math.max(0.5, size.length() * 0.5);
      sceneRadius = Math.min(80, Math.max(1.5, radius));
      defaultTarget.copy(center);
      defaultEye.set(
        center.x + sceneRadius * 0.72,
        center.y + sceneRadius * 0.42,
        center.z + sceneRadius * 1.15,
      );
      grid.position.y = center.y - size.y * 0.52;
    }

    camera.position.copy(defaultEye);
    controls.target.copy(defaultTarget);
    camera.lookAt(defaultTarget);
    controls.update();
    syncFlyEulerFromCamera();
  }

  let splatCount = null;
  splatMesh.initialized
    .then(() => {
      if (disposed) return;
      try {
        splatCount = splatMesh.splats?.getNumSplats?.() ?? null;
      } catch {
        splatCount = null;
      }
      frameFromPoseOrBounds();
      onReady?.({ splatCount });
    })
    .catch((err) => {
      if (disposed) return;
      onError?.(err instanceof Error ? err : new Error(String(err || 'Failed to load splat')));
    });

  // Resize handler
  function resize() {
    if (disposed) return;
    const w = Math.max(1, canvas.clientWidth || canvas.parentElement?.clientWidth || 640);
    const h = Math.max(1, canvas.clientHeight || canvas.parentElement?.clientHeight || 420);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  const resizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => resize())
      : null;
  if (canvas.parentElement) resizeObserver?.observe(canvas.parentElement);

  // Render loop
  let prevTime = performance.now();
  const moveVec = new THREE.Vector3();
  const rightVec = new THREE.Vector3();
  const forwardVec = new THREE.Vector3();

  function tick(now) {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);
    const dt = Math.min(0.08, Math.max(0.001, (now - prevTime) / 1000));
    prevTime = now;

    if (mode === 'orbit') {
      controls.autoRotate = autoRotate;
      controls.autoRotateSpeed = 1.1;
      controls.update();
    } else if (keys.size > 0) {
      const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2.8 : 1.0;
      const speed = Math.max(1.2, sceneRadius * 0.55) * boost * dt;
      forwardVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
      rightVec.set(1, 0, 0).applyQuaternion(camera.quaternion);
      moveVec.set(0, 0, 0);

      if (keys.has('KeyW') || keys.has('ArrowUp')) moveVec.add(forwardVec);
      if (keys.has('KeyS') || keys.has('ArrowDown')) moveVec.sub(forwardVec);
      if (keys.has('KeyD') || keys.has('ArrowRight')) moveVec.add(rightVec);
      if (keys.has('KeyA') || keys.has('ArrowLeft')) moveVec.sub(rightVec);
      if (keys.has('KeyE')) moveVec.y += 1;
      if (keys.has('KeyQ')) moveVec.y -= 1;

      if (moveVec.lengthSq() > 0) {
        moveVec.normalize().multiplyScalar(speed);
        camera.position.add(moveVec);
      }
    }

    renderer.render(scene, camera);
  }
  rafId = requestAnimationFrame(tick);

  return {
    setMode(nextMode) {
      mode = nextMode === 'fly' ? 'fly' : 'orbit';
      controls.enabled = mode === 'orbit';
      if (mode === 'fly') {
        autoRotate = false;
        syncFlyEulerFromCamera();
      } else {
        // Place orbit target cleanly in front of current camera
        const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        controls.target.copy(camera.position).addScaledVector(lookDir, Math.max(1.2, sceneRadius * 0.65));
        controls.update();
      }
    },
    setFlipY(nextFlip) {
      flipY = Boolean(nextFlip);
      splatMesh.rotation.x = flipY ? Math.PI : 0;
    },
    setAutoRotate(nextSpin) {
      autoRotate = Boolean(nextSpin);
      if (autoRotate && mode !== 'orbit') {
        this.setMode('orbit');
      }
    },
    setGridVisible(visible) {
      grid.visible = Boolean(visible);
    },
    resetCamera() {
      camera.position.copy(defaultEye);
      controls.target.copy(defaultTarget);
      camera.lookAt(defaultTarget);
      controls.update();
      syncFlyEulerFromCamera();
    },
    resize,
    getStats() {
      return { splatCount, mode, flipY, autoRotate };
    },
    captureThumbnailBlob() {
      return new Promise((resolveBlob) => {
        try {
          renderer.render(scene, camera);
          const snap = document.createElement('canvas');
          snap.width = 320;
          snap.height = 320;
          const ctx = snap.getContext('2d');
          if (!ctx) return resolveBlob(null);
          const cw = canvas.width || 320;
          const ch = canvas.height || 320;
          const side = Math.min(cw, ch);
          const sx = Math.floor((cw - side) / 2);
          const sy = Math.floor((ch - side) / 2);
          ctx.drawImage(canvas, sx, sy, side, side, 0, 0, 320, 320);
          snap.toBlob((blob) => resolveBlob(blob), 'image/webp', 0.86);
        } catch {
          resolveBlob(null);
        }
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      try {
        controls.dispose();
        splatMesh.dispose();
        spark.dispose?.();
        grid.geometry?.dispose?.();
        grid.material?.dispose?.();
        renderer.dispose();
      } catch {
        // ignore WebGL cleanup edge errors
      }
    },
  };
}
