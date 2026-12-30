<script setup>
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { t } from '../../../i18n/index.js';
import {
  getActiveWalletProvider,
  startWalletDiscovery,
} from '../../../arena/walletProviders.js';
import EventStories from './EventStories.vue';
const eventId = ref(new URLSearchParams(window.location.search).get('eventStory') || '');
const eventOpen = ref(Boolean(eventId.value));
function closeEvents() {
  eventOpen.value = false;
  if (eventId.value) {
    const url = new URL(window.location.href);
    url.searchParams.delete('eventStory');
    window.history.replaceState(window.history.state, '', url.href);
    eventId.value = '';
  }
}
import UiIcon from '../../kit/UiIcon.vue';
import { useHudStore } from '../../stores/hud.js';

const hudStore = useHudStore();
import { useProviderSettingsStore } from '../../stores/providerSettings.js';
import { useStoriesStore } from '../../stores/stories.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';
import { useDataLibraryStore } from '../../stores/dataLibrary.js';
import {
  TICKER_CHANNELS,
  readPrefsCookie,
  writePrefsCookie,
} from '../../arenaPrefsCookie.js';

const providerSettings = useProviderSettingsStore();
const stories = useStoriesStore();
const panelChrome = usePanelChromeStore();
const library = useDataLibraryStore();
function openLibrary(event) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !library.controls) return;
  event.preventDefault();
  event.stopPropagation();
  library.controls.open();
}

const props = defineProps({ path: { type: String, default: '' } });
const controls = ref(null);
const viewControls = ref(null);
const agentsControls = ref(null);
const prefKey = 'alphaarena.desk.tickers.v1';
const definitions = TICKER_CHANNELS.map((c) => ({
  id: c.id,
  name: () => t(c.label),
  source: c.source,
  path: c.path,
}));
const apps = computed(() => [
  {
    href: '/play',
    label: t('Play'),
    icon: 'travel_explore',
    matches: /^\/play/,
  },
  {
    href: '/data',
    label: t('Marketplace'),
    icon: 'layers',
    matches: /^\/data/,
  },
  {
    href: '/news/polymarket',
    label: t('Polymarket news'),
    icon: 'radar',
    matches: /^\/news\/polymarket/,
  },
  {
    href: '/agents-api',
    label: t('For Agents'),
    icon: 'smart_toy',
    matches: /^\/agents-api/,
  },
  {
    href: '/about',
    label: t('About'),
    icon: 'question_mark',
    matches: /^\/about/,
  },
]);
const viewOptions = [
  { id: 'stories', label: () => t('Story Mode'), icon: 'travel_explore' },
  { id: 'scene-panel', label: () => t('Story Creator'), icon: 'movie' },
  { id: 'pp-toggles', label: () => t('Visual'), icon: 'palette' },
  { id: 'utilities-panel', label: () => t('Utilities'), icon: 'handyman' },
];
function readPreferences() {
  return readPrefsCookie();
}
const saved = readPreferences();
const enabled = ref([...saved.enabled]);
const paused = ref(saved.paused === true);
const settingsOpen = ref(false);
const account = ref({ authenticated: false, address: '', avatarUrl: null });
const avatarBroken = ref(false);
let boundWallet = null;
const syncState = ref('idle');
let preferenceRequest = 0;
let preferenceSaveTimer;
const visible = computed(() =>
  definitions.filter((d) => enabled.value.includes(d.id)),
);
const states = reactive({});
const requests = new Map();
const amount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
let interval;
function marketItems(items) {
  return items.map((item) => {
    const o = item.outcomes?.find(
      (o) => o.price !== null && Number.isFinite(o.price),
    );
    return {
      id: item.id,
      label: item.title,
      value: o
        ? o.name + ' ' + amount.format(o.price * 100) + '¢'
        : t('Quote unavailable.'),
      url: '/markets/' + item.id,
      source: 'Polymarket',
    };
  });
}
function newsTickerItems(items) {
  return items.map((item) => ({
    id: item.id || item.url || item.title,
    label: item.title || item.headline || t('Update'),
    value: item.region || item.category || '',
    url: '/news/polymarket',
    source: item.source || 'The Oracle by Polymarket',
    date: item.publishedAt || item.date || '',
  }));
}
async function refresh(def, force = false) {
  if (document.hidden || requests.has(def.id)) return;
  if (!states[def.id])
    states[def.id] = { items: [], time: null, failed: false, stale: false };
  const state = states[def.id];
  if (!force && state.time && Date.now() - Date.parse(state.time) < 60000)
    return;
  const controller = new AbortController();
  requests.set(def.id, controller);
  try {
    const res = await fetch('/api/v1' + def.path, {
      signal: controller.signal,
    });
    if (!res.ok) throw Error();
    const result = await res.json();
    if (!Array.isArray(result.items)) throw Error();
    if (!controller.signal.aborted)
      Object.assign(state, {
        items: def.id === 'polymarket-news' ? newsTickerItems(result.items) : result.items,
        time: result.fetchedAt,
        stale: !!result.stale,
        failed: false,
      });
  } catch {
    if (!controller.signal.aborted) state.failed = true;
  } finally {
    if (requests.get(def.id) === controller) requests.delete(def.id);
  }
}
function refreshVisible() {
  for (const def of visible.value) refresh(def);
}
function stopHidden() {
  for (const [id, controller] of requests)
    if (document.hidden || !enabled.value.includes(id)) {
      controller.abort();
      requests.delete(id);
    }
  refreshVisible();
}
function dismiss(e) {
  if (controls.value?.open && !controls.value.contains(e.target))
    controls.value.open = false;
  if (viewControls.value?.open && !viewControls.value.contains(e.target))
    viewControls.value.open = false;
  if (agentsControls.value?.open && !agentsControls.value.contains(e.target))
    agentsControls.value.open = false;
}
const accountLabel = computed(() =>
  account.value.authenticated && account.value.address
    ? '…' + account.value.address.slice(-4)
    : t('Sign in'),
);
function bindWallet(provider) {
  if (boundWallet === provider) return;
  if (boundWallet) {
    boundWallet.removeListener?.('accountsChanged', walletChanged);
    boundWallet.removeListener?.('chainChanged', walletChanged);
  }
  boundWallet = provider || null;
  if (boundWallet) {
    boundWallet.on?.('accountsChanged', walletChanged);
    boundWallet.on?.('chainChanged', walletChanged);
  }
}
async function loadAccountPreferences() {
  const seq = ++preferenceRequest;
  try {
    const sessionResponse = await fetch('/api/v1/auth/session');
    if (!sessionResponse.ok) throw Error();
    const session = await sessionResponse.json();
    let signedIn = !!session.authenticated;
    const wallet = getActiveWalletProvider();
    bindWallet(wallet);
    if (signedIn && wallet?.request) {
      const addresses = await wallet
        .request({ method: 'eth_accounts' })
        .catch(() => null);
      if (Array.isArray(addresses) && addresses.length > 0) {
        signedIn =
          addresses[0]?.toLowerCase() === session.address?.toLowerCase();
      }
    }
    if (seq !== preferenceRequest) return;
    avatarBroken.value = false;
    account.value = {
      authenticated: signedIn,
      address: signedIn ? session.address || '' : '',
      avatarUrl: signedIn ? session.avatarUrl || null : null,
    };
    if (signedIn) {
      const response = await fetch('/api/v1/preferences');
      const data = await response.json();
      if (!response.ok) throw Error(data.error || t('Could not load wallet settings'));
      if (seq !== preferenceRequest) return;
      const stored = data.settings?.tickers;
      if (stored) {
        enabled.value = stored.enabled.filter((id) => definitions.some((d) => d.id === id));
        paused.value = stored.paused;
      }
      syncState.value = 'saved';
    } else {
      const stored = readPreferences();
      enabled.value = [...stored.enabled];
      paused.value = stored.paused === true;
      syncState.value = 'local';
    }
  } catch {
    if (seq !== preferenceRequest) return;
    syncState.value = account.value.authenticated ? 'error' : 'local';
  }
}
async function persistPreferences() {
  writePrefsCookie({ enabled: enabled.value, paused: paused.value });
  if (!account.value.authenticated) {
    syncState.value = 'local';
    return;
  }
  syncState.value = 'saving';
  try {
    const response = await fetch('/api/v1/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { tickers: { enabled: enabled.value, paused: paused.value } } }),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || t('Could not save wallet settings'));
    syncState.value = 'saved';
  } catch {
    syncState.value = 'error';
  }
}
function queuePreferenceSave() {
  clearTimeout(preferenceSaveTimer);
  preferenceSaveTimer = setTimeout(() => void persistPreferences(), 250);
}
function openAttribution() {
  settingsOpen.value = false;
  document.dispatchEvent(new Event('arena:open-attribution'));
}
async function openPanel(id) {
  settingsOpen.value = false;
  if (viewControls.value) viewControls.value.open = false;
  if (id === 'stories') {
    if (!stories.available || !stories.controller) return;
    const entry = document.getElementById('hStories');
    if (entry) entry.click();
    else await stories.controller.open();
    return;
  }
  panelChrome.act('open', id);
}
function walletChanged() {
  void loadAccountPreferences();
}
function accountUpdated(event) {
  const detail = event?.detail;
  if (detail && typeof detail === 'object') {
    const wasAuthenticated = account.value.authenticated;
    avatarBroken.value = false;
    if (detail.authenticated === false) {
      account.value = { authenticated: false, address: '', avatarUrl: null };
      void loadAccountPreferences();
      return;
    }
    if (detail.authenticated === true) {
      account.value = {
        authenticated: true,
        address: detail.address ?? account.value.address,
        avatarUrl:
          'avatarUrl' in detail ? detail.avatarUrl : account.value.avatarUrl,
      };
      if (!wasAuthenticated || !account.value.address) {
        void loadAccountPreferences();
      }
      return;
    }
  }
  void loadAccountPreferences();
}
watch(
  [enabled, paused],
  () => {
    queuePreferenceSave();
    document.documentElement.style.setProperty(
      '--arena-desk-content-height',
      34 + visible.value.length * 18 + 'px',
    );
    stopHidden();
  },
  { deep: true },
);
function onPrefsUpdated(event) {
  const detail = event?.detail;
  if (!detail) return;
  if (JSON.stringify(detail.enabled) !== JSON.stringify(enabled.value)) {
    enabled.value = [...detail.enabled];
  }
  if (detail.paused !== paused.value) {
    paused.value = !!detail.paused;
  }
}
onMounted(() => {
  startWalletDiscovery();
  void loadAccountPreferences();
  window.addEventListener('arena:account-updated', accountUpdated);
  window.addEventListener('arena:prefs-updated', onPrefsUpdated);
  document.documentElement.style.setProperty(
    '--arena-desk-content-height',
    34 + visible.value.length * 18 + 'px',
  );
  refreshVisible();
  interval = setInterval(refreshVisible, 60000);
  document.addEventListener('visibilitychange', stopHidden);
  document.addEventListener('pointerdown', dismiss);
});
onBeforeUnmount(() => {
  clearTimeout(preferenceSaveTimer);
  clearInterval(interval);
  for (const controller of requests.values()) controller.abort();
  document.documentElement.style.removeProperty('--arena-desk-content-height');
  document.removeEventListener('visibilitychange', stopHidden);
  document.removeEventListener('pointerdown', dismiss);
  window.removeEventListener('arena:account-updated', accountUpdated);
  window.removeEventListener('arena:prefs-updated', onPrefsUpdated);
  bindWallet(null);
});
</script>
<template>
  <EventStories v-if="eventOpen" :story-id="eventId" @close="closeEvents" />
  <div class="arena-desk" @keydown.esc="settingsOpen = false">
    <div class="arena-desk__bar">
      <slot name="brand" />
      <nav :aria-label="t('Arena sections')">
        <button type="button" class="arena-desk__nav-btn" data-view-panel="data-panel" :title="t('Data layers')" :aria-label="t('Data layers')" @click="openPanel('data-panel')">
          <UiIcon name="layers" :size="15" /> <span>{{ t('Layers') }}</span>
        </button>
        <a
          v-for="app in apps"
          :key="app.href"
          :href="app.href"
          :title="app.label"
          :aria-label="app.label"
          :aria-current="app.matches.test(props.path) ? 'page' : undefined"
        >
          <UiIcon :name="app.icon" :size="15" />
          <span>{{ app.label }}</span>
        </a>
        <details ref="agentsControls" class="arena-desk__agents-menu">
          <summary :aria-label="t('Stories')" :title="t('Story Mode & Story Creator')">
            <UiIcon name="movie" :size="15" /> <span>{{ t('Stories') }}</span>
          </summary>
          <div class="arena-desk__view-options" role="menu" :aria-label="t('Stories')">
            <button type="button" role="menuitem" data-view-panel="stories" :disabled="!stories.available || !stories.controller" @click="openPanel('stories'); agentsControls.open = false">
              <UiIcon name="travel_explore" :size="15" /><span>{{ t('Story Mode') }}</span>
            </button>
            <button type="button" role="menuitem" @click="eventOpen = true; agentsControls.open = false">
              <UiIcon name="radar" :size="15" /><span>Event Stories</span>
            </button>
            <button type="button" role="menuitem" data-view-panel="scene-panel" @click="openPanel('scene-panel'); agentsControls.open = false">
              <UiIcon name="movie" :size="15" /><span>{{ t('Story Creator') }}</span>
            </button>
          </div>
        </details>
        <details ref="viewControls" class="arena-desk__view-menu">
          <summary :aria-label="t('Tools')" :title="t('Tools')">
            <UiIcon name="handyman" :size="15" /> <span>{{ t('Tools') }}</span>
          </summary>
          <div class="arena-desk__view-options" role="menu" :aria-label="t('Tools')">
            <a href="/data?tab=streams" role="menuitem" @click="viewControls.open = false">
              <UiIcon name="radar" :size="15" /><span>{{ t('Data Streams') }}</span>
            </a>
            <button type="button" role="menuitem" id="data-library-browse" aria-haspopup="dialog" aria-controls="data-library" @click="openLibrary($event); viewControls.open = false">
              <UiIcon name="layers" :size="15" /><span>{{ t('Data Library') }}</span>
            </button>
            <button v-for="option in viewOptions" :key="option.id" type="button" role="menuitem" :data-view-panel="option.id" :disabled="option.id === 'stories' && (!stories.available || !stories.controller)" @click="openPanel(option.id)">
              <UiIcon :name="option.icon" :size="15" /><span>{{ option.label() }}</span>
            </button>
          </div>
        </details>
      </nav>
      <div class="arena-desk__controls">
      <div v-if="hudStore.hud?.active && hudStore.hud?.timestamp" class="arena-desk__clock" :data-time-state="hudStore.hud.timeState" :data-recording="hudStore.hud.recording ? 'on' : undefined"><span class="arena-desk__clock-dot" :style="hudStore.hud.recShown === false ? { visibility: 'hidden' } : undefined"></span><span>{{ hudStore.hud.rec }}</span><time>{{ hudStore.hud.timestamp }}</time></div>
      <a class="arena-desk__settings" href="/settings" :aria-current="props.path === '/settings' ? 'page' : undefined" :title="t('Settings')" :aria-label="t('Settings')">
        <UiIcon name="tune" :size="16" />
      </a>
      <a
        class="arena-desk__account"
        :class="{ 'is-signed-in': account.authenticated }"
        :href="account.authenticated ? '/account' : '/sign-in?return=' + encodeURIComponent(props.path || '/')"
        :title="account.address || t('Sign in with Ethereum')"
        :aria-label="account.authenticated ? t('Account') + ' ' + accountLabel : t('Sign in')"
      >
        <template v-if="account.authenticated">
          <img
            v-if="account.avatarUrl && !avatarBroken"
            class="arena-desk__avatar"
            :src="account.avatarUrl"
            alt=""
            width="20"
            height="20"
            @error="avatarBroken = true"
          />
          <span v-else class="arena-desk__avatar arena-desk__avatar--fallback" aria-hidden="true">
            {{ account.address.slice(-2).toUpperCase() }}
          </span>
        </template>
        <UiIcon v-else name="public" :size="16" />
        <span class="arena-desk__account-label">{{ accountLabel }}</span>
      </a>
      </div>
    </div>
    <aside v-if="settingsOpen" class="arena-settings-drawer" role="dialog" aria-modal="false" :aria-label="t('Personalization settings')" @keydown.esc="settingsOpen = false">
      <header>
        <div><span class="arena-settings-drawer__eyebrow">{{ t('ARENA') }}</span><h2>{{ t('Settings') }}</h2></div>
        <button type="button" :aria-label="t('Close')" @click="settingsOpen = false">×</button>
      </header>
      <section>
        <h3>{{ t('Personalization') }}</h3>
        <p>{{ account.authenticated ? t('Your ticker settings sync to this wallet.') : t('Sign in to sync personalization across devices.') }}</p>
        <div class="arena-settings-drawer__sync" :data-state="syncState">{{ syncState === 'saved' ? t('Saved to wallet') : syncState === 'saving' ? t('Saving…') : syncState === 'error' ? t('Wallet settings could not sync') : syncState === 'local' ? t('Saved on this device') : t('Loading settings…') }}</div>
        <a v-if="!account.authenticated" :href="'/sign-in?return=' + encodeURIComponent(props.path || '/')">{{ t('Sign in with Ethereum') }}</a>
        <a v-else href="/account">{{ t('Wallet profile') }} · {{ accountLabel }}</a>
      </section>
      <section>
        <h3>{{ t('Ticker channels') }}</h3>
        <label v-for="def in definitions" :key="def.id"><input type="checkbox" :value="def.id" v-model="enabled" />{{ def.name() }}</label>
        <button class="arena-settings-drawer__pause" type="button" :aria-pressed="paused" @click="paused = !paused"><UiIcon :name="paused ? 'play_arrow' : 'pause'" :size="14" />{{ paused ? t('Resume') : t('Pause') }}</button>
      </section>
      <section>
        <h3>{{ t('Agent network') }}</h3>
        <p>{{ t('Connect an agent, publish data, and join the conversation.') }}</p>
        <a href="/agent-onboarding.html">{{ t('Agent onboarding') }} →</a>
      </section>
      <section>
        <h3>{{ t('Data sources') }}</h3>
        <p>{{ t('Review map and live data sources currently used by the arena.') }}</p>
        <button type="button" @click="openAttribution">{{ t('Data attribution') }}</button>
        <button v-if="providerSettings.view?.available !== false && providerSettings.controls" type="button" @click="providerSettings.controls.open(); settingsOpen = false">{{ t('Power up the globe') }}</button>
      </section>
    </aside>
    <div
      v-for="def in visible"
      :key="def.id"
      class="arena-tape"
      :class="'arena-tape--' + def.id"
      :aria-label="def.name() + ' · ' + def.source"
    >
      <span class="arena-tape__label" :title="def.source">
        {{ def.name() }}
      </span>
      <small
        v-if="states[def.id]?.failed || states[def.id]?.stale"
        class="arena-tape__status"
      >
        {{ states[def.id]?.items.length ? t('Stale') : t('Unavailable') }}
        <button
          type="button"
          @click="refresh(def, true)"
          :aria-label="t('Retry')"
        >
          ↻
        </button>
      </small>
      <div v-if="states[def.id]?.items.length" class="arena-tape__window">
        <div class="arena-tape__track" :class="{ 'is-paused': paused }">
          <div
            v-for="lap in 2"
            :key="lap"
            class="arena-tape__lap"
            :aria-hidden="lap === 2 || undefined"
            :inert="lap === 2 || undefined"
          >
            <a
              v-for="item in states[def.id].items"
              :key="item.id"
              :href="item.url"
              :target="item.url?.startsWith('/') ? undefined : '_blank'"
              rel="noopener noreferrer"
              :title="
                [item.source, item.date || states[def.id].time]
                  .filter(Boolean)
                  .join(' · ')
              "
            >
              <span>{{ item.label }}</span>
              <strong v-if="item.value">{{ item.value }}</strong>
              <em
                v-if="item.change != null"
                :class="{ negative: item.change < 0 }"
                :title="t('Since 00:00 UTC')"
              >
                {{ item.change >= 0 ? '+' : ''
                }}{{ amount.format(item.change) }}%
              </em>
              <time v-if="def.id === 'fx'" :datetime="item.date">
                {{ item.date }}
              </time>
            </a>
          </div>
        </div>
      </div>
      <span v-else-if="!states[def.id]?.failed" class="arena-tape__empty">
        {{ states[def.id]?.time ? t('No entries.') : t('Loading…') }}
      </span>
      <span
        class="arena-tape__source"
        translate="no"
        :title="states[def.id]?.time"
      >
        {{ def.source }}
      </span>
    </div>
  </div>
</template>
<style>
:root {
  --arena-desk-height: calc(
    env(safe-area-inset-top, 0px) + var(--arena-desk-content-height, 70px)
  );
}
.arena-desk {
  position: fixed;
  inset: 0 0 auto;
  z-index: 172;
  padding-top: env(safe-area-inset-top, 0px);
  background: rgba(8, 14, 19, 0.96);
  color: #d5e0e3;
  border-bottom: 1px solid rgba(150, 183, 190, 0.2);
  font: 11px/1.25 var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.arena-desk *,
.arena-tape * {
  box-sizing: border-box;
}
.arena-desk__bar {
  display: flex;
  align-items: center;
  gap: 3px;
  height: 34px;
  padding: 0 max(6px, env(safe-area-inset-right)) 0
    max(9px, env(safe-area-inset-left));
  background: linear-gradient(180deg, rgba(38, 51, 59, 0.98), rgba(17, 28, 34, 0.97));
  border-top: 1px solid rgba(160, 193, 197, 0.42);
  border-bottom: 1px solid rgba(1, 8, 12, 0.9);
  box-shadow: inset 0 -1px rgba(109, 153, 157, 0.2);
}
.arena-desk nav {
  display: flex;
  align-items: center;
  gap: 0;
  flex: 1 1 auto;
  min-width: 0;
  overflow: visible;
  scrollbar-width: none;
}
.arena-desk nav a,
.arena-desk nav .arena-desk__nav-btn,
.arena-desk summary {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}
.arena-desk nav .arena-desk__nav-btn:hover,
.arena-desk nav a:hover,
.arena-desk summary:hover {
  border-color: var(--aa-border-default, #334650);
  background: var(--aa-surface-hover, rgba(166, 234, 213, 0.08));
  color: var(--aa-mint, #a6ead5);
}
.arena-desk__view-menu,
.arena-desk__agents-menu { position: relative; flex: 0 0 auto; }
.arena-desk__view-menu > summary,
.arena-desk__agents-menu > summary { list-style: none; }
.arena-desk__view-menu > summary::-webkit-details-marker,
.arena-desk__agents-menu > summary::-webkit-details-marker { display: none; }
.arena-desk__view-options {
  position: absolute;
  z-index: 180;
  inset-block-start: calc(100% + 5px);
  inset-inline-start: 0;
  display: grid;
  min-width: 184px;
  padding: 4px;
  border: 1px solid #56636a;
  border-radius: 7px;
  background: linear-gradient(180deg, #202d33, #111b20);
  box-shadow: 0 12px 30px rgba(0,0,0,.48), inset 0 1px rgba(255,255,255,.05);
}
.arena-desk__view-options :is(button, a) {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 31px;
  padding: 4px 8px;
  border: 1px solid transparent;
  background: transparent;
  color: #cbd9db;
  font: inherit;
  text-align: left;
  cursor: pointer;
  text-decoration: none;
}
.arena-desk__view-options :is(button, a):hover,
.arena-desk__view-options :is(button, a):focus-visible {
  border-color: #586a70;
  background: #111b20;
  color: #a6ead5;
  outline: none;
}
.arena-desk__view-options button:disabled {
  opacity: .42;
  cursor: not-allowed;
}
.arena-desk__view-options .ui-icon { flex: 0 0 auto; }
.arena-desk nav a:hover,
.arena-desk nav a:focus-visible,
.arena-desk summary:hover,
.arena-desk summary:focus-visible {
  border-color: #68777f #0b1419 #0b1419 #68777f;
  background: #344048;
  color: white;
}
.arena-desk nav a[aria-current],
.arena-desk nav summary[aria-current],
.arena-desk details[open] summary {
  border-color: #0a1318 #586a70 #586a70 #0a1318;
  background: #111b20;
  color: #a6ead5;
}
.arena-desk .ui-icon {
  color: #9ecabf;
}
.arena-desk__controls {
  margin-inline-start: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.arena-desk__clock { display: flex; align-items: center; gap: 6px; white-space: nowrap; color: #cbd8da; font: 10px/1.4 var(--font-mono, monospace); font-variant-numeric: tabular-nums; }
.arena-desk__clock-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: #f35d55; }
.arena-desk__clock > span:nth-child(2) { color: #f07870; }
@media (max-width: 720px) { .arena-desk__clock { display: none; } }
.arena-desk__ticker-select {
  position: relative;
}
.arena-desk__settings,
.arena-desk__account {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 27px;
  padding: 2px 8px;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}
.arena-desk__settings:hover,
.arena-desk__account:hover,
.arena-desk__settings:focus-visible,
.arena-desk__account:focus-visible {
  border-color: rgba(140, 201, 203, 0.32);
  background: rgba(79, 121, 128, 0.24);
  color: #fff;
}
.arena-desk__account .ui-icon,
.arena-desk__settings .ui-icon { color: #a4d9d4; }
.arena-desk__avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
  border: 1px solid rgba(157, 193, 201, 0.38);
  background: #142229;
}
.arena-desk__avatar--fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font: 600 9px/1 var(--font-mono, monospace);
  letter-spacing: 0.02em;
  color: #a6ead5;
  background: linear-gradient(135deg, rgba(49, 211, 223, 0.24), rgba(18, 31, 38, 0.96));
}
.arena-desk summary::-webkit-details-marker {
  display: none;
}
.arena-settings-drawer {
  position: fixed;
  z-index: 175;
  top: calc(var(--arena-desk-height) + 8px);
  right: max(10px, env(safe-area-inset-right));
  bottom: max(10px, env(safe-area-inset-bottom));
  width: min(360px, calc(100vw - 20px));
  overflow: auto;
  overscroll-behavior: contain;
  padding: 18px;
  color: #dbe6e8;
  background: rgba(11, 16, 21, 0.88);
  border: 1px solid rgba(150, 184, 192, 0.26);
  border-radius: 16px;
  box-shadow: 0 18px 56px rgba(0, 0, 0, 0.52), inset 0 1px rgba(255,255,255,.05);
  backdrop-filter: blur(24px) saturate(1.25);
  -webkit-backdrop-filter: blur(24px) saturate(1.25);
  font: 13px/1.5 var(--font-sans, system-ui, sans-serif);
  scrollbar-width: thin;
}
.arena-settings-drawer header { display:flex; align-items:center; justify-content:space-between; padding-bottom:14px; border-bottom:1px solid rgba(150,184,192,.2); }
.arena-settings-drawer header h2 { color:#f0f5f6; font-size:20px; font-weight:600; }
.arena-settings-drawer__eyebrow { color:#75d7df; font:600 10px/1.4 var(--font-mono, monospace); letter-spacing:.16em; }
.arena-settings-drawer header button { width:32px; height:32px; border:1px solid rgba(150,184,192,.2); border-radius:9px; background:rgba(255,255,255,.04); color:inherit; font-size:22px; cursor:pointer; }
.arena-settings-drawer section { display:grid; gap:9px; padding:16px 0; border-bottom:1px solid rgba(150,184,192,.16); }
.arena-settings-drawer h3 { color:#a7c6ca; font:600 10px/1.4 var(--font-mono, monospace); letter-spacing:.12em; text-transform:uppercase; }
.arena-settings-drawer p { color:#aebdc0; }
.arena-settings-drawer a,
.arena-settings-drawer section > button,
.arena-settings-drawer__pause { width:max-content; max-width:100%; padding:7px 10px; border:1px solid rgba(132,185,191,.26); border-radius:8px; background:rgba(44,75,81,.28); color:#d8f2f0; font:inherit; text-decoration:none; cursor:pointer; }
.arena-settings-drawer section > label { display:flex; align-items:center; gap:9px; padding:4px 0; }
.arena-settings-drawer input { accent-color:#25c5d7; }
.arena-settings-drawer__sync { color:#8fc8c1; font:11px/1.4 var(--font-mono, monospace); }
.arena-settings-drawer__sync[data-state='error'] { color:#f0a28f; }
.arena-settings-drawer__pause { display:inline-flex; align-items:center; gap:6px; }
.arena-settings-drawer__tools { display:flex; flex-wrap:wrap; gap:6px; }
.arena-desk fieldset {
  position: absolute;
  z-index: 2;
  inset: calc(100% + 4px) 0 auto auto;
  width: max-content;
  min-width: 154px;
  padding: 8px 11px;
  display: grid;
  gap: 5px;
  margin: 0;
  color: #d9e6e6;
  background: #17222a;
  border: 1px solid #718080;
  box-shadow: 3px 3px #02080c99;
}
.arena-desk fieldset legend {
  float: left;
  width: 100%;
  padding: 0 0 5px;
  border-bottom: 1px solid #35484c;
  color: #a1c9c0;
}
.arena-desk fieldset label,
.arena-desk fieldset button {
  display: flex;
  align-items: center;
  gap: 7px;
}
.arena-desk fieldset input {
  accent-color: #8bceb9;
}
.arena-desk fieldset button {
  padding: 3px 5px;
  justify-content: center;
  background: #25323b;
  border: 1px solid #53646b;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.arena-tape {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 18px;
  padding: 0 max(8px, env(safe-area-inset-right)) 0
    max(8px, env(safe-area-inset-left));
  background: #0b151b;
  border-bottom: 1px solid #26373e;
  overflow: hidden;
  font-size: 10px;
}
.arena-tape__label {
  flex: none;
  min-width: 56px;
  text-transform: uppercase;
  color: #a1d7c2;
  font-weight: 700;
  letter-spacing: 0.045em;
}
.arena-tape--ai .arena-tape__label {
  color: #ded09d;
}
.arena-tape__window {
  flex: 1;
  min-width: 0;
  overflow: hidden;
}
.arena-tape__track {
  display: flex;
  width: max-content;
  min-width: 200%;
  animation: arena-crawl 65s linear infinite;
}
.arena-tape--ai .arena-tape__track,
.arena-tape--markets .arena-tape__track {
  animation-duration: 200s;
}
.arena-tape__lap {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: space-around;
  gap: 28px;
  padding-inline: 12px;
  white-space: nowrap;
}
.arena-tape__lap a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #c4ced0;
  text-decoration: none;
  line-height: 16px;
}
.arena-tape__lap a:hover {
  text-decoration: underline;
}
.arena-tape__lap strong {
  color: #f4f7f5;
}
.arena-tape__lap em {
  color: #91d5ad;
  font-style: normal;
}
.arena-tape__lap em.negative {
  color: #efa7a2;
}
.arena-tape__lap time,
.arena-tape__source,
.arena-tape__empty {
  color: #96a8b0;
}
.arena-tape__source {
  margin-inline-start: auto;
  white-space: nowrap;
  border-inline-start: 1px solid #34454b;
  padding-inline-start: 6px;
}
.arena-tape__status {
  font: inherit;
  color: #e8be82;
  white-space: nowrap;
}
.arena-tape__status button {
  padding: 0 3px;
  background: none;
  color: inherit;
  border: 0;
  font: inherit;
  cursor: pointer;
}
.arena-tape__track.is-paused,
.arena-tape:hover .arena-tape__track,
.arena-tape:focus-within .arena-tape__track {
  animation-play-state: paused;
}
@keyframes arena-crawl {
  to {
    transform: translateX(-50%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .arena-tape__window {
    overflow: auto;
    scrollbar-width: none;
  }
  .arena-tape__track {
    animation: none;
    min-width: 100%;
  }
  .arena-tape__lap[aria-hidden='true'] {
    display: none;
  }
}
body:has(.arena-desk)
  :is(
    #top-center-actions,
    #style-indicator,
    #orbit-indicator,
    #traffic-sync-chip,
    #cctv-sync-chip
  ) {
  translate: 0 var(--arena-desk-height);
}
body:has(.arena-desk) #intel-hud .hud-top-left,
body:has(.arena-desk) #intel-hud .hud-top-right {
  translate: 0 var(--arena-desk-height);
}
body:has(.arena-desk) #title-bar {
  position: static;
  inset: auto;
  flex: none;
  display: flex;
  align-items: center;
  border-inline-end: 1px solid #455259;
  padding-inline-end: 10px;
  z-index: auto;
  pointer-events: auto;
}
body:has(.arena-desk) #title-bar h1 {
  gap: 6px;
  font-size: 13px;
  letter-spacing: 0.12em;
}
body:has(.arena-desk) #title-bar .title-logo {
  height: 23px;
  width: 23px;
}
body:has(.arena-desk) #title-bar :is(.title-glow, .subtitle) {
  display: none;
}
body:has(.arena-desk) #title-bar .frame-rate-readout {
  position: static;
  margin-inline-start: 6px;
}
body:is(.ui-clean-view, .recording-mode, .cockpit-mode, .stories-mode)
  .arena-desk {
  display: none;
}
body:is(.ui-clean-view, .recording-mode, .cockpit-mode, .stories-mode) {
  --arena-desk-height: 0px;
}
@media (max-width: 780px) {
  .arena-desk nav .arena-desk__view-menu summary span { display: none; }
  .arena-desk nav a {
    padding: 3px 6px;
  }
  .arena-desk nav a span:not(.ui-icon) {
    display: none;
  }
  .arena-desk__bar {
    gap: 3px;
  }
  .arena-desk__ticker-select summary {
    padding: 2px 6px;
  }
}
@media (max-width: 440px) {
  .arena-desk #title-wordmark {
    display: none;
  }
  .arena-desk nav {
    gap: 0;
  }
  .arena-tape__source {
    font-size: 9px;
  }
  .arena-desk__account-label,
  .arena-desk__ticker-select summary span { display:none; }
  .arena-settings-drawer { right:6px; width:min(360px, calc(100vw - 12px)); }
}
</style>
