<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import UiIcon from '../../kit/UiIcon.vue';
import ArenaGestures from './ArenaGestures.vue';

const emit = defineEmits(['close']);
const video = ref(null), stream = ref(null), loading = ref(false), error = ref('');
let generation = 0;
function stop() {
  generation++;
  loading.value = false;
  stream.value?.getTracks().forEach((track) => track.stop());
  stream.value = null;
  if (video.value) video.value.srcObject = null;
}
async function start() {
  const current = ++generation;
  loading.value = true;
  error.value = '';
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('unavailable');
    const camera = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    if (current !== generation) {
      camera.getTracks().forEach((track) => track.stop());
      return;
    }
    stream.value = camera;
    await nextTick();
    if (current !== generation) return;
    video.value.srcObject = camera;
    camera.getVideoTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        if (current !== generation) return;
        stop();
        error.value = t('Camera disconnected.');
      }, { once: true });
    });
    await video.value.play();
  } catch (e) {
    if (current !== generation) return;
    stop();
    error.value = e?.name === 'NotAllowedError'
      ? t('Camera access was denied. Check your browser permissions and try again.')
      : t('Camera unavailable. Check your camera and try again.');
  } finally {
    if (current === generation) loading.value = false;
  }
}
onBeforeUnmount(stop);
</script>
<template>
  <aside class="hand-panel" :aria-label="t('Hand control')" @keydown.stop @keyup.stop>
    <header>
      <UiIcon name="back_hand" :size="16" />
      <strong>{{ t('Hand control') }}</strong>
      <button type="button" :aria-label="t('Close')" :title="t('Close')" @click="emit('close')"><UiIcon name="close" :size="16" /></button>
    </header>
    <div class="hand-panel__body">
      <p>{{ t('Use your webcam to control the globe with hand gestures.') }}</p>
      <video v-show="stream" ref="video" autoplay muted playsinline :aria-label="t('Webcam preview')"></video>
      <button v-if="!stream" type="button" :disabled="loading" @click="start">{{ loading ? t('Starting camera…') : t('Enable webcam') }}</button>
      <template v-else>
        <ArenaGestures :video="video" :stream="stream" auto-start />
        <button type="button" @click="stop">{{ t('Stop webcam') }}</button>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
  </aside>
</template>
<style scoped>
.hand-panel { position: fixed; z-index: 116; right: calc(var(--arena-right-menu-width, 36px) + 8px); bottom: max(8px, env(safe-area-inset-bottom)); width: min(320px, calc(100vw - 60px)); max-height: calc(100dvh - var(--arena-desk-height, 34px) - 16px); overflow: auto; color: #dce6e6; background: rgba(10, 15, 20, .96); border: 1px solid rgba(157, 193, 201, .35); border-radius: 12px; box-shadow: 0 8px 24px #0008; font: 11px/1.5 var(--font-mono); }
header { display: flex; align-items: center; gap: 8px; padding: 5px 8px; background: rgba(157, 193, 201, .1); color: #a6d5ca; }
header strong { flex: 1; }
button { color: #dce6e6; background: #1b3037; border: 1px solid #51626b; border-radius: 4px; padding: 5px 8px; cursor: pointer; font: inherit; }
button:focus-visible { outline: 2px solid #31d3df; outline-offset: 2px; }
button:disabled { opacity: .6; cursor: wait; }
header button { display: grid; place-items: center; padding: 2px; border: 0; background: transparent; }
.hand-panel__body { display: grid; gap: 8px; padding: 10px; }
p { margin: 0; }
video { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; transform: scaleX(-1); background: #000; border-radius: 6px; }
</style>
