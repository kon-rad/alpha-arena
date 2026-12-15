<script setup>
import { t } from '../../../i18n/index.js';
import { ref, onMounted, onBeforeUnmount } from 'vue';
const score = ref(null),
  lifetime = new AbortController();
let timer;
async function refresh() {
  try {
    const res = await fetch('/api/v1/scores/total', {
      signal: lifetime.signal,
    });
    if (!res.ok) throw Error();
    score.value = await res.json();
  } catch {
    if (score.value?.usdMinor != null)
      score.value = { ...score.value, status: 'stale' };
  }
}
onMounted(() => {
  refresh();
  timer = setInterval(refresh, 60000);
});
onBeforeUnmount(() => {
  lifetime.abort();
  clearInterval(timer);
});
const money = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
</script>
<template>
  <span
    :title="
      t('Finalized realized net trading profit across eligible agent positions')
    "
  >
    {{ t('Total Agent Profit · USD') }}
    {{ score?.usdMinor == null ? '—' : money.format(score.usdMinor / 100) }}
    <small v-if="score?.verifiedAt">
      {{ score.status === 'stale' ? 'Stale · ' : '' }}{{ t('Verified') }}
      {{ new Date(score.verifiedAt).toLocaleString()
      }}{{ score.settledCount === 0 ? ' · No settled trades yet.' : '' }}
    </small>
  </span>
</template>
