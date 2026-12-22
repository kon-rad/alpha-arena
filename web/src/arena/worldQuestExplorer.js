/**
 * @module arena/worldQuestExplorer
 * @description 60fps open-world Walk & Fly camera controller for AlphaArena
 * World Quest. Operates strictly through AlphaArena's renderer contract
 * (`cameraOf`, `findQuery`, `geo/*`) with zero direct Cesium imports.
 */
import { clamp, fromDegrees, wrapLongitude } from '../geo/index.js';
import { greatCircleKm } from '../geoDistance.js';
import { cameraOf, findQuery } from '../render/rendererOf.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const EARTH_RADIUS_M = 6_371_000;

const WALK_EYE_AGL_M = 36;
const WALK_MIN_ALT_M = 22;
const WALK_MAX_ALT_M = 95;
const FLY_MIN_ALT_M = 45;
const FLY_MAX_ALT_M = 120_000;

const WALK_BASE_SPEED_MPS = 24;
const WALK_SPRINT_MULT = 2.6;
const FLY_BOOST_MULT = 2.4;
const YAW_SPEED_RAD_S = 1.45;
const PITCH_SPEED_RAD_S = 0.95;

const KEY_TO_CONTROL = Object.freeze({
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyA: 'left',
  KeyD: 'right',
  KeyQ: 'turnLeft',
  ArrowLeft: 'turnLeft',
  KeyE: 'turnRight',
  ArrowRight: 'turnRight',
  Space: 'up',
  KeyC: 'down',
  KeyR: 'pitchUp',
  KeyF: 'pitchDown',
  ShiftLeft: 'boost',
  ShiftRight: 'boost',
});

/** Pure step function for Walk & Fly kinematics (exported for unit tests). */
export function stepExplorerPose(pose, controls, dtSec, options = {}) {
  const dt = clamp(Number(dtSec) || 0, 0, 0.1);
  if (dt <= 0) return { pose, speedMps: 0, movedKm: 0, mode: options.mode || 'fly' };

  let mode = options.mode === 'walk' ? 'walk' : 'fly';
  const groundHeightM = Number.isFinite(options.groundHeightM)
    ? options.groundHeightM
    : 0;
  const stridePhase = Number.isFinite(options.stridePhase)
    ? options.stridePhase
    : 0;

  let { lon, lat, height, heading, pitch } = pose;
  heading = Number.isFinite(heading) ? heading : 0;
  pitch = Number.isFinite(pitch) ? pitch : -0.22;
  height = Number.isFinite(height) ? height : groundHeightM + WALK_EYE_AGL_M;

  // Taking off from Walk mode via Space/up transitions smoothly to Fly mode.
  if (mode === 'walk' && controls.up) {
    mode = 'fly';
  }

  const yawDir = (controls.turnRight ? 1 : 0) - (controls.turnLeft ? 1 : 0);
  const pitchDir = (controls.pitchUp ? 1 : 0) - (controls.pitchDown ? 1 : 0);
  heading = (heading + yawDir * YAW_SPEED_RAD_S * dt + Math.PI * 2) % (Math.PI * 2);
  const minPitch = mode === 'walk' ? -0.68 : -1.42;
  const maxPitch = mode === 'walk' ? 0.35 : 0.25;
  pitch = clamp(pitch + pitchDir * PITCH_SPEED_RAD_S * dt, minPitch, maxPitch);

  const forwardInput = (controls.forward ? 1 : 0) - (controls.back ? 1 : 0);
  const strafeInput = (controls.right ? 1 : 0) - (controls.left ? 1 : 0);
  const vertInput = (controls.up ? 1 : 0) - (controls.down ? 1 : 0);

  const agl = Math.max(0, height - groundHeightM);
  const baseSpeed =
    mode === 'walk'
      ? WALK_BASE_SPEED_MPS * (controls.boost ? WALK_SPRINT_MULT : 1)
      : clamp(agl * 0.65, 38, 35_000) * (controls.boost ? FLY_BOOST_MULT : 1);

  const inputLen = Math.hypot(forwardInput, strafeInput);
  const normFwd = inputLen > 0 ? forwardInput / inputLen : 0;
  const normStrafe = inputLen > 0 ? strafeInput / inputLen : 0;

  // Heading 0 = North, PI/2 = East
  const northM =
    (normFwd * Math.cos(heading) - normStrafe * Math.sin(heading)) *
    baseSpeed *
    dt;
  const eastM =
    (normFwd * Math.sin(heading) + normStrafe * Math.cos(heading)) *
    baseSpeed *
    dt;

  const dLatDeg = (northM / EARTH_RADIUS_M) * RAD;
  const cosLat = Math.max(0.12, Math.cos(lat * DEG));
  const dLonDeg = (eastM / (EARTH_RADIUS_M * cosLat)) * RAD;

  const nextLat = clamp(lat + dLatDeg, -85, 85);
  const nextLon = wrapLongitude(lon + dLonDeg);

  let nextHeight = height;
  let nextStridePhase = stridePhase;
  if (mode === 'walk') {
    const moving = inputLen > 0;
    if (moving) nextStridePhase = (stridePhase + dt * (controls.boost ? 11 : 7)) % (Math.PI * 2);
    const bob =
      moving && !options.reducedMotion ? Math.sin(nextStridePhase) * 0.45 : 0;
    const targetHeight = clamp(
      groundHeightM + WALK_EYE_AGL_M + bob,
      groundHeightM + WALK_MIN_ALT_M,
      groundHeightM + WALK_MAX_ALT_M,
    );
    const blend = 1 - Math.exp(-8 * dt);
    nextHeight = height + (targetHeight - height) * blend;
  } else {
    const climbRate = clamp(agl * 0.55, 28, 12_000) * (controls.boost ? 1.8 : 1);
    nextHeight = clamp(
      height + vertInput * climbRate * dt,
      groundHeightM + FLY_MIN_ALT_M,
      groundHeightM + FLY_MAX_ALT_M,
    );
  }

  const movedKm =
    inputLen > 0
      ? greatCircleKm({ lat, lon }, { lat: nextLat, lon: nextLon })
      : 0;
  const speedMps = inputLen > 0 ? baseSpeed : 0;

  return {
    mode,
    speedMps,
    movedKm,
    stridePhase: nextStridePhase,
    pose: {
      lon: nextLon,
      lat: nextLat,
      height: nextHeight,
      heading,
      pitch,
      roll: 0,
    },
  };
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(target.isContentEditable)
  );
}

/**
 * Create a live Walk & Fly controller bound to an AlphaArena viewer.
 */
export function createWorldQuestExplorer(viewer, { onTelemetry } = {}) {
  const controls = {
    forward: false,
    back: false,
    left: false,
    right: false,
    turnLeft: false,
    turnRight: false,
    up: false,
    down: false,
    pitchUp: false,
    pitchDown: false,
    boost: false,
  };

  let active = false;
  let mode = 'fly';
  let rafId = 0;
  let lastFrameMs = 0;
  let lastEmitMs = 0;
  let stridePhase = 0;
  let distanceKm = 0;
  let reducedMotion = false;
  let lastPose = null;

  const clearControls = () => {
    for (const k of Object.keys(controls)) controls[k] = false;
  };

  const emitTelemetry = (speedMps = 0, force = false) => {
    if (typeof onTelemetry !== 'function') return;
    const now = performance.now();
    if (!force && now - lastEmitMs < 120) return;
    lastEmitMs = now;
    const pose = lastPose || cameraOf(viewer)?.pose();
    if (!pose) return;
    onTelemetry({
      active,
      mode,
      lat: pose.lat,
      lon: pose.lon,
      altitudeM: Math.max(0, Math.round(pose.height || 0)),
      headingDeg: Math.round((((pose.heading || 0) * RAD) % 360 + 360) % 360),
      pitchDeg: Math.round((pose.pitch || 0) * RAD),
      speedMps: Math.round(speedMps),
      distanceKm: Math.round(distanceKm * 100) / 100,
    });
  };

  const sampleGround = (lon, lat) => {
    const query = findQuery(viewer);
    const sampled = query?.sampleHeightNow?.({ lon, lat }, { against: 'surface' });
    return Number.isFinite(sampled) && sampled > -500 && sampled < 9000
      ? sampled
      : 0;
  };

  const anyControlPressed = () =>
    controls.forward ||
    controls.back ||
    controls.left ||
    controls.right ||
    controls.turnLeft ||
    controls.turnRight ||
    controls.up ||
    controls.down ||
    controls.pitchUp ||
    controls.pitchDown;

  const tick = (nowMs) => {
    if (!active) return;
    rafId = requestAnimationFrame(tick);
    const dt = lastFrameMs ? (nowMs - lastFrameMs) / 1000 : 0.016;
    lastFrameMs = nowMs;

    const camera = cameraOf(viewer);
    if (!camera || camera.flying) return;
    const pose = camera.pose();
    if (!pose || !pose.frameIsIdentity) return;

    if (!anyControlPressed()) {
      lastPose = pose;
      emitTelemetry(0, false);
      return;
    }

    const groundHeightM = sampleGround(pose.lon, pose.lat);
    const stepped = stepExplorerPose(pose, controls, dt, {
      mode,
      groundHeightM,
      stridePhase,
      reducedMotion,
    });
    mode = stepped.mode;
    stridePhase = stepped.stridePhase;
    distanceKm += stepped.movedKm;
    lastPose = stepped.pose;

    camera.setView({
      destination: fromDegrees(
        stepped.pose.lon,
        stepped.pose.lat,
        stepped.pose.height,
      ),
      orientation: {
        heading: stepped.pose.heading,
        pitch: stepped.pose.pitch,
        roll: 0,
      },
    });
    emitTelemetry(stepped.speedMps, false);
  };

  const onKeyDown = (event) => {
    if (!active) return;
    if (isEditableTarget(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const control = KEY_TO_CONTROL[event.code];
    if (!control) return;
    controls[control] = true;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyUp = (event) => {
    const control = KEY_TO_CONTROL[event.code];
    if (!control) return;
    controls[control] = false;
  };

  const onBlur = () => clearControls();

  function start(initialMode = 'fly') {
    mode = initialMode === 'walk' ? 'walk' : 'fly';
    reducedMotion = Boolean(
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches,
    );
    if (!active) {
      active = true;
      lastFrameMs = 0;
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('keyup', onKeyUp, true);
      window.addEventListener('blur', onBlur);
      rafId = requestAnimationFrame(tick);
    }
    emitTelemetry(0, true);
    return { active, mode };
  }

  function stop() {
    if (!active) return;
    active = false;
    clearControls();
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onBlur);
    emitTelemetry(0, true);
  }

  function setMode(nextMode) {
    const target = nextMode === 'walk' ? 'walk' : 'fly';
    mode = target;
    const camera = cameraOf(viewer);
    const pose = camera?.pose();
    if (camera && pose) {
      const ground = sampleGround(pose.lon, pose.lat);
      if (target === 'walk') {
        camera.flyTo(
          { lon: pose.lon, lat: pose.lat, height: ground + WALK_EYE_AGL_M },
          {
            orientation: {
              heading: pose.heading || 0,
              pitch: -0.14,
              roll: 0,
            },
            durationS: 1.1,
            easing: 'cubicOut',
          },
        );
      } else if (pose.height - ground < 160) {
        camera.flyTo(
          { lon: pose.lon, lat: pose.lat, height: ground + 340 },
          {
            orientation: {
              heading: pose.heading || 0,
              pitch: -0.26,
              roll: 0,
            },
            durationS: 0.9,
            easing: 'cubicOut',
          },
        );
      }
    }
    emitTelemetry(0, true);
    return mode;
  }

  function teleportTo({
    lat,
    lon,
    height = 650,
    headingDeg = 0,
    pitchDeg = -22,
    durationS = 1.7,
    targetMode = null,
  }) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    clearControls();
    if (targetMode === 'walk' || targetMode === 'fly') mode = targetMode;
    const camera = cameraOf(viewer);
    if (!camera) return false;
    camera.flyTo(
      {
        lon: wrapLongitude(lon),
        lat: clamp(lat, -85, 85),
        height: clamp(Number(height) || 650, 35, 3_500_000),
      },
      {
        orientation: {
          heading: ((Number(headingDeg) || 0) * DEG + Math.PI * 2) % (Math.PI * 2),
          pitch: clamp((Number(pitchDeg) || -22) * DEG, -1.5, 0.25),
          roll: 0,
        },
        durationS: clamp(Number(durationS) || 1.7, 0.4, 3.2),
        easing: 'cubicInOut',
      },
    );
    return true;
  }

  function setControl(name, pressed) {
    if (Object.hasOwn(controls, name)) {
      controls[name] = Boolean(pressed);
    }
  }

  function resetDistance() {
    distanceKm = 0;
  }

  function getState() {
    const pose = cameraOf(viewer)?.pose();
    return {
      active,
      mode,
      distanceKm: Math.round(distanceKm * 100) / 100,
      lat: pose?.lat ?? null,
      lon: pose?.lon ?? null,
      altitudeM: Number.isFinite(pose?.height) ? Math.round(pose.height) : null,
    };
  }

  return {
    start,
    stop,
    setMode,
    teleportTo,
    setControl,
    resetDistance,
    getState,
    destroy: stop,
  };
}
