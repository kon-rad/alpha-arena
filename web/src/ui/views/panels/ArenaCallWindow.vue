<script setup>
import { ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import AnalystCall from './AnalystCall.vue';
import ArenaGestures from './ArenaGestures.vue';
import ExternalAgentCall from './ExternalAgentCall.vue';

const props = defineProps({
  id: { type: String, required: true },
  getContext: { type: Function, required: true },
  applyGlobeActions: { type: Function, default: () => {} },
});
const emit = defineEmits(['ended', 'sign-in']);
const persona = ref(null),
  error = ref(''),
  retry = ref(0);
watch(
  [() => props.id, retry],
  async (_, __, onCleanup) => {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    persona.value = null;
    error.value = '';
    try {
      const personaId = props.id.startsWith('external-') ? props.id.slice(9) : props.id;
      const res = await fetch(
        '/api/v1/agents/' + encodeURIComponent(personaId),
        { signal: controller.signal },
      );
      if (!res.ok)
        throw Error(
          res.status === 404
            ? t('This record could not be found.')
            : t('Source unavailable.'),
        );
      const result = await res.json();
      if (!result.item || result.item.id !== personaId)
        throw Error(t('Source unavailable.'));
      if (!controller.signal.aborted) persona.value = result.item;
    } catch (e) {
      if (!controller.signal.aborted) error.value = e.message;
    }
  },
  { immediate: true },
);
</script>
<template>
  <aside
    class="arena-call-window"
    :aria-label="t('Video call')"
    @keydown.stop
    @keyup.stop
  >
    <ExternalAgentCall
      v-if="persona?.isExternal"
      :key="id"
      :agent="persona"
      :get-context="getContext"
      :apply-globe-actions="applyGlobeActions"
      @ended="emit('ended', $event)"
      @sign-in="emit('sign-in')"
    />
    <AnalystCall
      v-else-if="persona"
      :key="id"
      :persona="persona"
      :get-context="getContext"
      @ended="emit('ended', $event)"
      @sign-in="emit('sign-in')"
    >
      <template #gestures="{ video, stream }">
        <ArenaGestures :video="video" :stream="stream" />
      </template>
    </AnalystCall>
    <div v-else class="call-pending">
      <span role="status">{{ error || t('Loading…') }}</span>
      <button v-if="error" @click="retry++">{{ t('Retry') }}</button>
      <button @click="emit('ended')">{{ t('Close') }}</button>
    </div>
  </aside>
</template>
<style scoped>
.arena-call-window {
  position: fixed;
  z-index: 174;
  inset: auto max(10px, env(safe-area-inset-right))
    max(68px, env(safe-area-inset-bottom)) auto;
  max-height: calc(100dvh - var(--arena-desk-height) - 78px);
  overflow: auto;
  overscroll-behavior: contain;
  width: min(350px, calc(100vw - 16px));
  color: #d3e0dc;
  background: #111c22;
  border: 1px solid #51626b;
  box-shadow:
    inset 1px 1px #67787f,
    3px 3px 0 #0007;
  pointer-events: auto;
  font: 11px/1.35 var(--font-mono);
  color-scheme: dark;
}
.call-pending {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px;
}
.call-pending span {
  flex: 1;
}
@media (min-width: 880px) {
  body:has(.arena-browser[open]:not(.is-left)) .arena-call-window {
    right: calc(min(360px, 40vw) + 20px);
  }
}
@media (max-width: 600px) {
  .arena-call-window {
    max-height: 46dvh;
    max-width: min(300px, 100vw - 16px);
  }
  body:has(.arena-browser[open]) .arena-call-window {
    top: calc(var(--arena-desk-height) + 3px);
    bottom: auto;
    max-height: calc(39dvh - 6px);
  }
}
</style>
