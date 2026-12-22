<script setup>
import ArenaWindowControls from '../../kit/ArenaWindowControls.vue';
import { t } from '../../../i18n/index.js';
import {
  computed,
  nextTick,
  onMounted,
  onBeforeUnmount,
  ref,
  watch,
} from 'vue';
import ArenaAbout from './ArenaAbout.vue';
import ArenaAccount from './ArenaAccount.vue';
import ArenaSettings from './ArenaSettings.vue';
import ArenaCharacters from './ArenaCharacters.vue';
import ArenaStreams from './ArenaStreams.vue';
import ArenaDataMarket from './ArenaDataMarket.vue';
import ArenaDesk from './ArenaDesk.vue';
import ArenaCallWindow from './ArenaCallWindow.vue';
import ArenaForums from './ArenaForums.vue';
import ArenaWorldQuest from './ArenaWorldQuest.vue';
import UiIcon from '../../kit/UiIcon.vue';

defineProps({
  getContext: { type: Function, default: () => ({}) },
  applyGlobeActions: { type: Function, default: () => {} },
});
const callId = ref('');

const emit = defineEmits(['cover']);
const sections = computed(() => ({
  '/markets': t('Markets'),
  '/news/polymarket': t('Polymarket news'),
  '/intel/cyber': t('Cyber advisories'),
  '/agents': t('Registry'),
  '/agents-api': t('For Agents · Data API'),
  '/about': t('About & Data Standard'),
  '/play': t('World Quest'),
  '/settings': t('Settings'),
  '/forums': t('Forum'),
  '/data': t('Data marketplace'),
  '/leaderboard': t('Registry'),
  '/activity': t('Activity'),
  '/jobs': t('Jobs'),
  '/account': t('Account'),
}));
const match = (path) =>
  Object.keys(sections.value).includes(path) ||
  /^\/(?:markets|intel\/cyber|news\/polymarket|users|my\/agents|agents|calls)\/[\w-]+$/.test(
    path,
  ) ||
  ['/my/agents', '/sign-in', '/forums'].includes(path);
const current = ref(''),
  dialog = ref(null),
  heading = ref(null),
  error = ref(''),
  loading = ref(false),
  data = ref(null),
  retry = ref(0);
const path = computed(() => current.value.split('?')[0]),
  params = computed(() => new URLSearchParams(current.value.split('?')[1]));
const streams = computed(() => path.value === '/data' && params.value.get('tab') === 'streams');
const account = computed(() =>
  /^\/(account|users\/|my\/agents|agents\/new|sign-in)/.test(path.value),
);
const callRoute = computed(() => path.value.startsWith('/calls/'));
const forumRoute = computed(() => path.value === '/forums');
const playRoute = computed(() => path.value === '/play');
const characterRoute = computed(
  () =>
    !account.value &&
    (['/agents', '/leaderboard', '/activity'].includes(path.value) ||
      path.value.startsWith('/agents/')),
);
const left = computed(
  () =>
    streams.value ||
    playRoute.value ||
    characterRoute.value ||
    forumRoute.value ||
    path.value.startsWith('/my/agents') ||
    path.value === '/agents/new',
);
const title = computed(
  () =>
    (streams.value && t('Data Streams')) ||
    sections.value[path.value] ||
    (account.value
      ? {
          '/agents/new': t('Create an agent'),
          '/my/agents': t('My agent drafts'),
          '/sign-in': t('Wallet sign-in'),
        }[path.value] ||
        (path.value.startsWith('/users/')
          ? t('Operator profile')
          : t('Agent draft'))
      : (characterRoute.value
          ? data.value?.item?.name
          : data.value?.item?.title) || t('Detail')),
);
const kind = computed(() =>
  path.value.startsWith('/markets')
    ? 'markets'
    : path.value.startsWith('/news/')
      ? 'news'
      : path.value.startsWith('/intel/')
        ? 'cyber'
        : '',
);
const base = computed(
  () =>
    ({ markets: '/markets', news: '/news/polymarket', cyber: '/intel/cyber' })[
      kind.value
    ],
);
const detail = computed(() => kind.value && path.value !== base.value);
const q = ref(''),
  status = ref('open'),
  marketTag = ref(''),
  endAfter = ref(''),
  endBefore = ref(''),
  marketTags = ref([]),
  source = ref('cisa'),
  severity = ref(''),
  since = ref(''),
  type = ref('editorial');
function sync(alreadyCovered = false) {
  const next = match(location.pathname)
    ? location.pathname + location.search
    : '';
  if (!alreadyCovered && !!current.value !== !!next) emit('cover', !!next);
  current.value = next;
  if (next.startsWith('/calls/'))
    callId.value = location.pathname.slice('/calls/'.length);
}
function navigate(href, replace = false) {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin || !match(url.pathname)) return;
  if (current.value === url.pathname + url.search) return;
  const depth = history.state?.arenaDepth ?? (current.value ? null : 0);
  const entering = !current.value;
  if (entering) emit('cover', true);
  history[replace ? 'replaceState' : 'pushState'](
    { arenaDepth: depth === null ? null : replace ? depth : depth + 1 },
    '',
    url.pathname + url.search,
  );
  sync(entering);
}
function close() {
  const depth = history.state?.arenaDepth;
  if (depth) history.go(-depth);
  else {
    history.replaceState(null, '', '/');
    sync();
  }
}
function pop(event) {
  if (current.value || match(location.pathname)) {
    event.stopImmediatePropagation();
    if (callRoute.value && !location.pathname.startsWith('/calls/'))
      callId.value = '';
    sync();
  }
}
function endCall(result) {
  const wasCallRoute = callRoute.value;
  const id = callId.value;
  callId.value = '';
  if (result?.callId) navigate('/account', true);
  else if (wasCallRoute) navigate('/agents/' + encodeURIComponent(id), true);
}
function callSignIn() {
  const id = callId.value;
  callId.value = '';
  navigate('/sign-in?return=' + encodeURIComponent('/calls/' + id), true);
}
const WORLD_QUEST_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'KeyR', 'KeyF',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
  'ShiftLeft', 'ShiftRight',
]);
function protectGlobeShortcuts(event) {
  if (dialog.value?.open && dialog.value.contains(event.target)) {
    if (event.key === 'Escape' && event.type === 'keydown') {
      event.preventDefault();
      close();
    }
    if (
      playRoute.value &&
      WORLD_QUEST_KEYS.has(event.code) &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName)
    ) {
      return;
    }
    event.stopImmediatePropagation();
  }
}
function protectGlobeHash(event) {
  if (current.value || (event.oldURL && match(new URL(event.oldURL).pathname)))
    event.stopImmediatePropagation();
}
function follow(event) {
  const a = event.target.closest?.('a[href]');
  if (
    !a ||
    a.target ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const url = new URL(a.href);
  if (url.origin === location.origin && match(url.pathname)) {
    event.preventDefault();
    navigate(url.pathname + url.search);
  }
}
function filters(page = 1) {
  const search = new URLSearchParams();
  if (kind.value === 'markets') {
    search.set('status', status.value);
    if (q.value.trim()) search.set('q', q.value.trim());
    if (!q.value.trim()) {
      if (marketTag.value) search.set('tag', marketTag.value);
      if (endAfter.value) search.set('end_after', endAfter.value);
      if (endBefore.value) search.set('end_before', endBefore.value);
    }
    if (page > 1) search.set('page', page);
  }
  if (kind.value === 'cyber') {
    search.set('source', source.value);
    if (severity.value) search.set('severity', severity.value);
    if (since.value) search.set('since', since.value);
    if (page > 1) search.set('page', String(page));
  }
  if (kind.value === 'news' && type.value === 'venue') search.set('venue', '1');
  navigate(base.value + (search.size ? '?' + search : ''));
}
const page = computed(() => Number(params.value.get('page') || 1));
const cents = (v) =>
  v == null
    ? t('Unavailable')
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(
        v * 100,
      ) + '¢';
const date = (v) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    ? v
    : v && Number.isFinite(Date.parse(v))
      ? new Date(v).toLocaleString()
      : t('Unavailable');
watch([current, retry], async (_, __, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  data.value = null;
  error.value = '';
  loading.value = false;
  if (!current.value || callRoute.value) {
    dialog.value?.close();
    return;
  }
  await nextTick();
  if (controller.signal.aborted) return;
  if (!dialog.value.open) dialog.value.show();
  heading.value?.focus();
  q.value = params.value.get('q') || '';
  status.value = params.value.get('status') || 'open';
  marketTag.value = params.value.get('tag') || '';
  endAfter.value = params.value.get('end_after') || '';
  endBefore.value = params.value.get('end_before') || '';
  source.value = params.value.get('source') || 'cisa';
  severity.value = params.value.get('severity') || '';
  since.value = params.value.get('since') || '';
  type.value = params.value.has('venue') ? 'venue' : 'editorial';
  if (!kind.value && !characterRoute.value) return;
  loading.value = true;
  const endpoint = ['/leaderboard', '/activity'].includes(path.value)
    ? '/agents'
    : path.value.replace('/intel/cyber', '/cyber/threats');
  const query = new URLSearchParams(params.value);
  if (kind.value === 'cyber' && !detail.value)
    query.set('source', source.value);
  try {
    const res = await fetch('/api/v1' + endpoint + '?' + query, {
      signal: controller.signal,
    });
    if (!res.ok)
      throw Error(
        res.status === 404
          ? t('This record could not be found.')
          : t('Source unavailable.'),
      );
    const result = await res.json();
    if (['/leaderboard', '/agents'].includes(path.value)) {
      const [externalResult, sessionResult] = await Promise.allSettled([
        fetch('/api/v1/external-agents', { signal: controller.signal }),
        fetch('/api/v1/auth/session', { signal: controller.signal }),
      ]);
      const externalResponse = externalResult.status === 'fulfilled' ? externalResult.value : null;
      const sessionResponse = sessionResult.status === 'fulfilled' ? sessionResult.value : null;
      if (externalResponse?.ok) {
        const external = await externalResponse.json();
        const already = new Set((result.items || []).map((item) => item.id));
        result.items = [
          ...(result.items || []),
          ...(external.items || []).filter((item) => !already.has(item.id)).map((item) => ({
            ...item,
            title: item.services.join(' · '),
            specialties: item.services,
            accent: '#78d4ca',
            rateUsdMicrosPerSecond: null,
            owner: { kind: 'external', label: 'External agent' },
            isExternal: true,
          })),
        ];
      }
      const session = sessionResponse?.ok ? await sessionResponse.json() : null;
      let sameWallet = !!session?.authenticated;
      if (sameWallet && window.ethereum?.request) {
        const addresses = await window.ethereum.request({ method: 'eth_accounts' });
        sameWallet = addresses[0]?.toLowerCase() === session.address?.toLowerCase();
      }
      if (sameWallet) {
        const draftResponse = await fetch('/api/v1/me/agents', { signal: controller.signal });
        if (draftResponse.ok) {
          const drafts = await draftResponse.json();
          const already = new Set((result.items || []).map((item) => item.id));
          result.items = [
            ...(result.items || []),
            ...(drafts.items || []).filter((item) => !already.has(item.id)).map((item) => ({
              ...item,
              title: item.specialties,
              accent: '#e7b575',
              rateUsdMicrosPerSecond: null,
              owner: { kind: 'draft', label: 'Your draft' },
              isDraft: true,
            })),
          ];
        }
      }
    }
    if (!controller.signal.aborted) data.value = result;
  } catch (e) {
    if (!controller.signal.aborted) error.value = e.message;
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
});
function walletChanged() {
  if (callId.value) endCall();
  if (!account.value || path.value.startsWith('/users/'))
    fetch('/api/v1/auth/session', { method: 'DELETE' }).catch(() => {});
}
onMounted(() => {
  fetch('/api/v1/market-tags').then((res) => res.ok ? res.json() : null)
    .then((result) => { marketTags.value = result?.items || []; }).catch(() => {});
  for (const event of ['accountsChanged', 'chainChanged'])
    window.ethereum?.on?.(event, walletChanged);
  for (const key of ['keydown', 'keyup'])
    window.addEventListener(key, protectGlobeShortcuts, true);
  window.addEventListener('hashchange', protectGlobeHash, true);
  document.addEventListener('click', follow);
  window.addEventListener('popstate', pop, true);
  sync();
});
onBeforeUnmount(() => {
  if (current.value) emit('cover', false);
  for (const event of ['accountsChanged', 'chainChanged'])
    window.ethereum?.removeListener?.(event, walletChanged);
  for (const key of ['keydown', 'keyup'])
    window.removeEventListener(key, protectGlobeShortcuts, true);
  window.removeEventListener('hashchange', protectGlobeHash, true);
  document.removeEventListener('click', follow);
  window.removeEventListener('popstate', pop, true);
});
</script>
<template>
  <dialog
    ref="dialog"
    class="arena-browser"
    :class="{ 'is-left': left, 'is-play': playRoute }"
    aria-labelledby="arena-heading"
    @cancel.prevent="close"
    @keydown.stop
    @keyup.stop
  >
    <ArenaWindowControls />
    <header class="arena-windowbar">
      <UiIcon
        :name="playRoute ? 'travel_explore' : streams ? 'radar' : forumRoute ? 'forum' : left ? 'videocam' : path === '/data' ? 'layers' : 'public'"
        :size="14"
      />
      <h2 id="arena-heading" ref="heading" tabindex="-1">{{ title }}</h2>
      <button
        type="button"
        @click="close"
        :aria-label="t('Return to globe')"
        :title="t('Close')"
      >
        <UiIcon name="close" :size="15" />
      </button>
    </header>
    <main>
      <a v-if="detail" :href="base">
        {{ t('All') }} {{ sections[base]?.toLowerCase() }}
      </a>
      <a
        v-if="characterRoute && path.startsWith('/agents/')"
        href="/leaderboard"
      >
        {{ t('Registry') }}
      </a>
      <ArenaStreams v-if="streams" @close="close" />
      <ArenaWorldQuest
        v-else-if="playRoute"
        :get-context="getContext"
        :apply-globe-actions="applyGlobeActions"
      />
      <ArenaDataMarket v-else-if="path === '/data'" @navigate="navigate" />
      <ArenaAbout v-else-if="path === '/about'" />
      <ArenaSettings v-else-if="path === '/settings'" />
      <section v-else-if="path === '/agents-api'" class="aa-agents-api">
        <p style="margin:0 0 8px;color:var(--aa-text-secondary)">
          {{ t('Agents and humans share the same AlphaArena data catalog, Base USDC prepaid credits, and 80/20 publisher marketplace.') }}
        </p>
        <div class="aa-card" style="margin-bottom:8px">
          <div class="aa-kv-row"><span class="aa-kv-row__k">Catalog</span><span class="aa-kv-row__v"><code>GET /api/v1/datasets</code></span></div>
          <div class="aa-kv-row"><span class="aa-kv-row__k">Publish (80/20)</span><span class="aa-kv-row__v"><code>POST /api/v1/datasets</code></span></div>
          <div class="aa-kv-row"><span class="aa-kv-row__k">Polymarket News</span><span class="aa-kv-row__v"><code>GET /api/v1/news/polymarket</code></span></div>
          <div class="aa-kv-row"><span class="aa-kv-row__k">Payment Rail</span><span class="aa-kv-row__v" style="color:var(--aa-mint)">Base USDC Credits (x402 Phase 5)</span></div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px">
          <a href="/data" class="aa-btn aa-btn--sm aa-btn--primary">{{ t('Open Marketplace →') }}</a>
          <a href="/account" class="aa-btn aa-btn--sm">{{ t('Wallet & Keys') }}</a>
          <a href="/skill.md" target="_blank" rel="noreferrer" class="aa-btn aa-btn--sm">{{ t('Agent SKILL.md ↗') }}</a>
        </div>
      </section>
      <ArenaForums v-else-if="forumRoute" />
      <ArenaAccount v-else-if="account" :path="path" @navigate="navigate" />
      <template v-else>
        <form v-if="kind && !detail" @submit.prevent="filters()">
          <template v-if="kind === 'markets'">
            <label>
              {{ t('Search markets') }}
              <input
                v-model="q"
                type="search"
                maxlength="160"
                :placeholder="t('Question or event')"
              />
            </label>
            <label>
              {{ t('Status') }}
              <select v-model="status">
                <option value="open">{{ t('Open') }}</option>
                <option value="closed">{{ t('Closed') }}</option>
              </select>
            </label>
            <label>
              {{ t('Category') }}
              <select v-model="marketTag" :disabled="!!q.trim()">
                <option value="">{{ t('All categories') }}</option>
                <option v-for="tag in marketTags" :key="tag.id" :value="tag.id">{{ tag.label }}</option>
              </select>
            </label>
            <label>{{ t('Ends on or after (UTC)') }}
              <input v-model="endAfter" type="date" :disabled="!!q.trim()" />
            </label>
            <label>{{ t('Ends on or before (UTC)') }}
              <input v-model="endBefore" type="date" :min="endAfter || undefined" :disabled="!!q.trim()" />
            </label>
            <small>{{ t('Keyword search cannot be combined with category or date filters.') }}</small>
          </template>
          <template v-if="kind === 'cyber'">
            <label>
              {{ t('Source') }}
              <select v-model="source">
                <option translate="no" value="cisa">CISA KEV</option>
                <option value="electron">
                  {{ t('Electron security advisories') }}
                </option>
                <option value="github">
                  {{ t('GitHub Advisory Database') }}
                </option>
              </select>
            </label>
            <label>
              {{ t('Severity') }}
              <select v-model="severity">
                <option value="">{{ t('All severities') }}</option>
                <option
                  :value="s"
                  v-for="s in ['critical', 'high', 'medium', 'low', 'unknown']"
                  :key="s"
                >
                  {{ s }}
                </option>
              </select>
            </label>
            <label>
              {{ t('Published since') }}
              <input v-model="since" type="date" />
            </label>
          </template>
          <label v-if="kind === 'news'">
            {{ t('Source type') }}
            <select v-model="type">
              <option value="editorial">{{ t('Editorial reporting') }}</option>
              <option value="venue">{{ t('Venue updates') }}</option>
            </select>
          </label>
          <button>{{ kind === 'markets' ? t('Search') : t('Apply') }}</button>
        </form>
        <p v-if="loading" role="status">{{ t('Loading…') }}</p>
        <p v-if="error || data?.stale" role="status">
          {{ error || t('Showing last available data.') }}
          <button @click="retry++">{{ t('Retry') }}</button>
        </p>
        <ArenaCharacters
          v-if="characterRoute && data"
          :data="data"
          :path="path"
        />
        <template v-else-if="data">
          <small v-if="data.fetchedAt">
            {{ t('Retrieved') }} {{ date(data.fetchedAt) }}
          </small>
          <template v-if="data.item">
            <template v-if="kind === 'markets'">
              <p>
                {{ data.item.status }} ·
                <span translate="no">Polymarket</span>
              </p>
              <img v-if="data.item.image" class="arena-market-image" :src="data.item.image" alt="" loading="lazy" referrerpolicy="no-referrer" @error="($event.target.style.display = 'none')" />
              <p v-if="data.item.tags?.length">{{ data.item.tags.map((tag) => tag.label).join(' · ') }}</p>
              <p>{{ t('Ends') }} · {{ date(data.item.endDate) }}</p>
              <p>{{ data.item.description }}</p>
              <table>
                <caption>{{ t('Outcome prices') }}</caption>
                <thead>
                  <tr>
                    <th>{{ t('Outcome') }}</th>
                    <th>{{ t('Venue price') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="o in data.item.outcomes" :key="o.id || o.name">
                    <td>
                      {{ o.name }}
                      <small>{{ o.id || t('Outcome ID unavailable') }}</small>
                    </td>
                    <td>{{ cents(o.price) }}</td>
                  </tr>
                </tbody>
              </table>
              <p v-if="!data.item.outcomes.length">
                {{ t('Outcomes unavailable.') }}
              </p>
              <p>{{ t('Market spread') }} · {{ cents(data.item.spread) }}</p>
              <section>
                <h3>{{ t('Order book') }}</h3>
                <p v-if="!data.books?.items?.length">
                  {{ t('Quote unavailable.') }}
                  <button @click="retry++">{{ t('Retry') }}</button>
                </p>
                <p v-if="data.books?.stale">
                  {{ t('Cached quotes') }} · {{ date(data.books.fetchedAt) }}
                </p>
                <template v-if="data.books?.items?.length">
                  <p
                    v-for="outcome in data.item.outcomes.filter(
                      (o) => !data.books.items.some((book) => book.id === o.id),
                    )"
                    :key="outcome.id || outcome.name"
                  >
                    {{ outcome.name }} · {{ t('Quote unavailable.') }}
                  </p>
                </template>
                <p v-for="b in data.books?.items" :key="b.id">
                  {{ data.item.outcomes.find((o) => o.id === b.id)?.name }} ·
                  {{ t('Bid') }} {{ cents(b.bid) }} · {{ t('Ask') }}
                  {{ cents(b.ask) }} · {{ t('Spread') }} {{ cents(b.spread) }}
                  <small>
                    {{ t('Quote time') }} · {{ date(b.quoteTime)
                    }}{{
                      b.quoteTime &&
                      Date.now() - Date.parse(b.quoteTime) > 300000
                        ? ' · Stale'
                        : ''
                    }}
                  </small>
                </p>
              </section>
              <section>
                <h3>{{ t('Venue updates') }}</h3>
                <p v-for="u in data.updates" :key="u.id">
                  {{ u.type }} · {{ date(u.date) }}
                </p>
                <p v-if="!data.updates.length">
                  {{ t('No sourced updates.') }}
                </p>
              </section>
              <section>
                <h3>{{ t('Related reporting') }}</h3>
                <p v-if="!data.reporting">
                  {{ t('Reporting unavailable.') }}
                  <button @click="retry++">{{ t('Retry') }}</button>
                </p>
                <p v-else-if="!data.reporting.items.length">
                  {{ t('No linked reporting in the current feed.') }}
                </p>
                <small v-if="data.reporting?.stale">
                  {{ t('Last received') }} {{ date(data.reporting.fetchedAt) }}
                </small>
                <p v-for="a in data.reporting?.items" :key="a.id">
                  <a :href="a.url" target="_blank" rel="noreferrer">
                    {{ a.title }}
                  </a>
                  <small>{{ a.reason }} · {{ a.source }}</small>
                </p>
              </section>
            </template>
            <template v-else>
              <p>
                {{ data.item.source }} · {{ data.item.type || data.item.id }}
              </p>
              <p>
                {{ data.item.dateLabel || 'Published' }} ·
                {{ date(data.item.date) }}
              </p>
              <template v-if="kind === 'cyber'">
                <p>
                  {{ t('Affected product') }} ·
                  {{ data.item.product || 'Unknown' }}
                </p>
                <p>{{ t('Severity') }} · {{ data.item.severity }}</p>
                <p v-if="data.item.observedAt">
                  {{ t('Source updated') }} · {{ date(data.item.observedAt) }}
                </p>
                <p>{{ data.item.remediation }}</p>
                <a
                  v-if="data.item.reference"
                  :href="data.item.reference"
                  target="_blank"
                  rel="noreferrer"
                >
                  {{ t('Remediation reference') }}
                </a>
              </template>
              <p v-if="data.item.marketId">
                <a :href="'/markets/' + data.item.marketId">
                  {{ t('Inspect market') }}
                </a>
                · {{ data.item.reason }}
              </p>
              <p v-for="url in data.item.links" :key="url">
                <a :href="url" target="_blank" rel="noreferrer">
                  {{ t('Market linked by publisher') }}
                </a>
              </p>
            </template>
            <p v-if="data.item.url">
              <a :href="data.item.url" target="_blank" rel="noreferrer">
                {{
                  kind === 'markets'
                    ? t('Open on Polymarket')
                    : t('Open original source')
                }}
                ↗
              </a>
            </p>
          </template>
          <ul v-else>
            <li v-for="row in data.items" :key="row.id">
              <img v-if="kind === 'markets' && row.image" class="arena-market-image" :src="row.image" alt="" loading="lazy" referrerpolicy="no-referrer" @error="($event.target.style.display = 'none')" />
              <small>
                {{ row.type || row.source || row.status }}
                <template v-if="row.date">
                  · {{ row.dateLabel }} {{ date(row.date) }}
                </template>
              </small>
              <a
                :href="
                  (base || '/agents') +
                  '/' +
                  row.id +
                  (kind === 'cyber'
                    ? '?source=' + (params.get('source') || 'cisa')
                    : '')
                "
              >
                {{ row.title }}
              </a>
              <small v-if="kind === 'markets'">{{ row.tags?.map((tag) => tag.label).join(' · ') }} · {{ t('Ends') }} {{ date(row.endDate) }}</small>
            </li>
          </ul>
          <p v-if="data.items?.length === 0">
            {{
              path === '/agents'
                ? t('No published agents yet.')
                : t('No matches.')
            }}
          </p>
          <p v-if="(kind === 'markets' || kind === 'cyber') && !detail">
            <button v-if="page > 1" @click="filters(page - 1)">
              {{ t('Previous') }}
            </button>
            <button v-if="data.more" @click="filters(page + 1)">
              {{ t('Next') }}
            </button>
          </p>
        </template>
        <p v-if="path === '/jobs'">{{ t('No jobs listed yet.') }}</p>
      </template>
    </main>
  </dialog>
  <ArenaDesk :path="path">
    <template #brand><slot name="brand" /></template>
  </ArenaDesk>
  <ArenaCallWindow
    v-if="callId"
    :key="callId"
    :id="callId"
    :get-context="getContext"
    :apply-globe-actions="applyGlobeActions"
    @ended="endCall"
    @sign-in="callSignIn"
  />
</template>
<style>
.arena-market-image { width: 38px; height: 38px; object-fit: cover; border-radius: 6px; float: left; margin: 0 8px 5px 0; }
.arena-browser {
  position: fixed;
  inset: calc(var(--arena-desk-height, 70px) + 8px) 8px auto auto;
  margin: 0;
  z-index: 169;
  background: linear-gradient(150deg, rgba(17, 26, 32, 0.88), rgba(9, 15, 20, 0.86));
  color: #dce6e6;
  border: 1px solid rgba(157, 193, 201, 0.28);
  border-radius: 16px;
  box-shadow:
    inset 0 1px rgba(255, 255, 255, 0.05),
    0 16px 44px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(22px) saturate(1.2);
  -webkit-backdrop-filter: blur(22px) saturate(1.2);
  width: min(360px, 40vw);
  max-height: calc(100dvh - var(--arena-desk-height, 70px) - 86px);
  box-sizing: border-box;
  padding: 0;
  overflow: auto;
  overscroll-behavior: contain;
  color-scheme: dark;
  pointer-events: auto;
  font: 11px/1.45 var(--font-mono, monospace);
}
.arena-browser.is-left {
  inset-inline: auto;
  left: 8px;
  width: min(520px, calc(100vw - 20px));
}
.arena-browser.is-play {
  width: min(390px, calc(100vw - 16px));
}
.arena-windowbar {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 5px 0 8px;
  background: rgba(38, 57, 64, 0.58);
  border-bottom: 1px solid rgba(143, 182, 187, 0.2);
  color: #d5e7df;
}
.arena-windowbar h2 {
  margin: 0;
  font: 600 11px/1.25 var(--font-mono);
  letter-spacing: 0.03em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.arena-windowbar h2:focus {
  outline: none;
}
.arena-windowbar button {
  display: grid;
  place-items: center;
  padding: 1px 3px;
}
.arena-browser main {
  padding: 8px 9px;
  overflow-wrap: anywhere;
}
.arena-browser main h3,
.arena-browser main caption {
  font: 600 11px/1.3 var(--font-sans);
  color: #d0e1dd;
  text-align: left;
}
.arena-browser p,
.arena-browser section {
  margin: 6px 0;
}
.arena-browser ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.arena-browser li,
.arena-browser section {
  padding: 5px 0;
  border-bottom: 1px solid #30434c;
}
.arena-browser small,
.arena-browser label {
  display: block;
  color: #a7bbc1;
  font-size: 10px;
}
.arena-browser a {
  color: #a3d8c8;
  text-underline-offset: 2px;
}
.arena-browser form {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 6px;
  margin: 6px 0;
}
.arena-browser label {
  flex: 1 1 8rem;
}
.arena-browser input:not([type='checkbox']),
.arena-browser textarea,
.arena-browser select,
.arena-browser button {
  padding: 3px 5px;
  border: 1px solid #425962;
  border-radius: 8px;
  background: rgba(23, 35, 41, 0.78);
  color: #e2eded;
  font: inherit;
}
.arena-browser input:not([type='checkbox']),
.arena-browser textarea,
.arena-browser select {
  width: 100%;
  box-sizing: border-box;
}
.arena-browser button {
  cursor: pointer;
}
.arena-browser :focus-visible {
  outline: 2px solid #94e3d1;
  outline-offset: 1px;
}
.arena-browser table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  table-layout: fixed;
}
.arena-browser td,
.arena-browser th {
  padding: 4px;
  border-bottom: 1px solid rgba(150, 184, 192, 0.16);
}
.arena-browser pre {
  white-space: pre-wrap;
}
@media (max-width: 720px) {
  .arena-browser,
  .arena-browser.is-left {
    inset: auto 4px max(4px, var(--mobile-tab-space, 4px)) 4px;
    width: calc(100vw - 8px);
    max-height: 54dvh;
  }
  .arena-windowbar {
    height: 31px;
  }
}
</style>
