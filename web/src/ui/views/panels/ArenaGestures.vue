<script setup>
import { ref, watch, onBeforeUnmount } from 'vue';
import { t } from '../../../i18n/index.js';
import { useGlobeActionsStore } from '../../stores/globeActions.js';
import { createPinchReader } from '../../../arena/gestures.js';

const props = defineProps(['video', 'stream', 'autoStart']);
const actions = useGlobeActionsStore(),
  active = ref(false),
  status = ref('');
let token = 0,
  frame = 0,
  model;
function stop() {
  token++;
  cancelAnimationFrame(frame);
  model?.close();
  model = null;
  active.value = false;
  status.value = '';
}
async function start() {
  if (active.value) {
    stop();
    return;
  }
  const generation = ++token;
  active.value = true;
  status.value = t('Loading hand tracking…');
  try {
    const { FilesetResolver, HandLandmarker } =
      await import('@mediapipe/tasks-vision');
    const wasm = await FilesetResolver.forVisionTasks('/arena-hands');
    const tracker = await HandLandmarker.createFromOptions(wasm, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
      },
      runningMode: 'VIDEO',
      numHands: 2,
    });
    if (token !== generation) {
      tracker.close();
      return;
    }
    model = tracker;
    let update = createPinchReader();
    let lastTime = -1,
      lastFrame = 0;
    status.value = t('Right pinch pans · Left pinch orbits · Both zoom');
    function tick(now) {
      if (token !== generation) return;
      const video = props.video;
      if (document.hidden) {
        update = createPinchReader();
        lastTime = -1;
      }
      if (
        !document.hidden &&
        video?.readyState >= 2 &&
        video.currentTime !== lastTime &&
        now - lastFrame >= 65
      ) {
        lastTime = video.currentTime;
        lastFrame = now;
        try {
          const motion = update(
            model.detectForVideo(video, now),
            video.videoWidth / video.videoHeight,
          );
          if (motion) actions.act('analystGesture', motion);
        } catch {
          stop();
          status.value = t('Hand tracking interrupted.');
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  } catch {
    if (token === generation) {
      stop();
      status.value = t('Hand tracking model unavailable.');
    }
  }
}
watch(() => props.stream, (stream) => {
  stop();
  if (stream && props.autoStart) start();
}, { immediate: true });
onBeforeUnmount(stop);
</script>
<template>
  <div class="gesture-control">
    <button
      type="button"
      :disabled="!stream"
      :aria-pressed="active"
      @click="start"
    >
      {{ active ? t('Stop hand control') : t('Hand control') }}
    </button>
    <small role="status">{{ status }}</small>
  </div>
</template>
