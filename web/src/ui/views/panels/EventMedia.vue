<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { loadYouTubeApi } from '../../../data/youtubeApi.js';
const props = defineProps({ item: Object, clock: Object });
const media = ref(null),
  error = ref(false);
const url = new URL(props.item.url);
const youtube = [
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'www.youtube-nocookie.com',
  'youtu.be',
].includes(url.hostname)
  ? url.searchParams.get('v') || url.pathname.split('/').pop()
  : '';
let player,
  ready = false,
  disposed = false;
function sync() {
  const { timeMs, playing, buffering, jumps } = props.clock;
  const offset = Math.max(0, (timeMs - props.item.at) / 1000);
  const play = playing && !buffering;
  if (ready) {
    if (Math.abs(player.getCurrentTime() - offset) > 1 || jumps !== lastJump)
      player.seekTo(offset, true);
    if (play !== lastPlay || jumps !== lastJump)
      play ? player.playVideo() : player.pauseVideo();
  } else if (media.value?.readyState) {
    const el = media.value;
    if (Math.abs(el.currentTime - offset) > 1 || jumps !== lastJump)
      el.currentTime = offset;
    if (play && el.paused && !el.ended)
      el.play().catch(() => {
        error.value = true;
      });
    if (!play) el.pause();
  } else return;
  lastPlay = play;
  lastJump = jumps;
}
let lastPlay, lastJump;
onMounted(async () => {
  if (!/^[\w-]{11}$/.test(youtube)) return;
  try {
    const yt = await loadYouTubeApi(document, window);
    if (disposed) return;
    player = new yt.Player(media.value, {
      host: 'https://www.youtube-nocookie.com',
      videoId: youtube,
      width: '100%',
      height: 205,
      playerVars: { playsinline: 1, origin: location.origin },
      events: {
        onReady() {
          if (disposed) return;
          ready = true;
          player.mute();
          sync();
        },
        onError() {
          error.value = true;
        },
      },
    });
  } catch {
    error.value = true;
  }
});
watch(() => props.clock, sync);
onBeforeUnmount(() => {
  disposed = true;
  player?.destroy();
});
</script>
<template>
  <div>
    <div v-if="/^[\w-]{11}$/.test(youtube)" ref="media" />
    <img
      v-else-if="/\.(png|jpe?g|webp|gif)$/i.test(url.pathname)"
      :src="item.url"
      :alt="item.title"
      referrerpolicy="no-referrer"
      @error="error = true"
    />
    <video
      v-else
      ref="media"
      :src="item.url"
      controls
      muted
      playsinline
      @loadedmetadata="sync"
      @error="error = true"
    />
    <p v-if="error">Playback unavailable. Open the original link below.</p>
  </div>
</template>
<style scoped>
video,
img {
  width: 100%;
  max-height: 230px;
  object-fit: contain;
}
</style>
