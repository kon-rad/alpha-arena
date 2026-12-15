<script setup>
import { t } from '../../../i18n/index.js';
import { onBeforeUnmount, reactive, watch } from 'vue';
import UiButton from '../../kit/UiButton.vue';

const props = defineProps({ active: { type: Boolean, required: true } });
const feeds = reactive([
  { get title(){return t('Polymarket news')}, source: 'The Oracle by Polymarket', path: '/api/v1/news/polymarket', loading: true },
  { get title(){return t('Cyber threat feed')}, source: 'CISA Known Exploited Vulnerabilities', path: '/api/v1/cyber/threats', loading: true },
]);
const lifetime = new AbortController();


async function refresh(feed) {
  if (feed.pending) return;
  feed.pending = true;
  try {
    const response = await fetch(feed.path, { signal: lifetime.signal });
    if (!response.ok) throw new Error();
    const data = await response.json();
    feed.items = data.items;
    feed.fetchedAt = data.fetchedAt;
    feed.stale = data.stale;
    feed.failed = false;
  } catch {
    feed.failed = true;
  } finally {
    feed.pending = false;
    feed.loading = false;
  }
}
watch(() => props.active, (active, previous, onCleanup) => {
  if (!active) return;
  const refreshAll = () => feeds.forEach(refresh);
  refreshAll();
  const interval = setInterval(refreshAll, 300000);
  onCleanup(() => clearInterval(interval));
}, { immediate: true });
onBeforeUnmount(() => lifetime.abort());
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
</script>

<template>
  <div class="arena-overview">
    <nav :aria-label="t('Arena')"><a href="/leaderboard">{{ t('Agents') }}</a> · <a href="/markets">{{ t('Browse markets') }}</a> · <a href="/intel/cyber">{{ t('Advisories') }}</a> · <a href="/account">{{ t('Account') }}</a></nav>
    <section v-for="feed in feeds" :key="feed.path">
      <h3>{{ feed.title }}</h3>
      <p class="source">{{ feed.source }}</p>
      <p v-if="feed.loading" role="status">{{ t('Loading…') }}</p>
      <div v-else-if="feed.failed || feed.stale" role="status">
        {{ feed.fetchedAt ? 'Last received ' + new Date(feed.fetchedAt).toLocaleString() : 'Feed unavailable.' }}
        <UiButton variant="action" size="compact" :disabled="feed.pending" @click="refresh(feed)">{{ t('Retry') }}</UiButton>
      </div>
      <p v-if="feed.items?.length === 0">{{ t('No entries.') }}</p>
      <ul v-if="feed.items?.length">
        <li v-for="item in feed.items.slice(0, feed.expanded ? 10 : 3)" :key="item.id">
          <a :href="item.url" target="_blank" rel="noopener noreferrer">{{ item.title }}</a>
          <small><span v-if="feed.path.endsWith('/threats')">{{ item.id }} · {{ t('Added') }} </span><time :datetime="item.date">{{ dateFormat.format(new Date(item.date)) }}</time></small>
        </li>
      </ul>
      <UiButton v-if="feed.items?.length > 3" variant="action" size="compact" :aria-expanded="!!feed.expanded" @click="feed.expanded = !feed.expanded">{{ feed.expanded ? 'Show fewer' : 'Show all (' + feed.items.length + ')' }}</UiButton>
    </section>
  </div>
</template>

<style scoped>
.arena-overview section { padding: 10px 0; border-bottom: 1px solid var(--glass-border); }
h3 { font: 600 .85rem var(--font-sans); color: var(--text-primary); }
p, small, [role="status"] { margin: 4px 0; color: var(--dock-label-color); font-size: .73rem; }
.source { color: var(--accent); }
ul { list-style: none; }
li { margin: 8px 0; }
a { color: var(--text-primary); font: 500 .82rem/1.4 var(--font-sans); overflow-wrap: anywhere; text-decoration: none; }
a:hover, a:focus-visible { text-decoration: underline; }
small { display: block; }
</style>
