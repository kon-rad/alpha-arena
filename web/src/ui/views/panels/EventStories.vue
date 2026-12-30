<script setup>
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
} from 'vue';
import ArenaWindowControls from '../../kit/ArenaWindowControls.vue';
import UiIcon from '../../kit/UiIcon.vue';
import EventMedia from './EventMedia.vue';
import { worldClock } from '../../../time/worldClock.js';
import { usePersonalSourcesStore } from '../../stores/personalSources.js';
const needsLogin = ref(false);
const props = defineProps({ storyId: String });
const emit = defineEmits(['close']);
const store = usePersonalSourcesStore();
const library = ref(null),
  story = ref(null),
  message = ref(''),
  busy = ref(false),
  external = ref(false);
const clock = shallowRef(worldClock.getState());
const config = reactive({
  name: '',
  query: '',
  provider: 'news',
  cron: '*/15 * * * *',
  lat: 0,
  lon: 0,
});
const utc = (ms) => new Date(ms).toISOString().slice(0, -1);
const start = ref(utc(Date.now() - 86400000)),
  end = ref(utc(Date.now()));
const corrections = ref([]);
const name = ref(''),
  ids = ref([]),
  events = ref([]),
  shared = ref('');
const event = reactive({ title: '', url: '', time: end.value, lat: 0, lon: 0 });
const link = (id) => location.origin + '/?eventStory=' + encodeURIComponent(id);
let previous,
  unsubscribe,
  disposed = false;
async function request(path = '', body, method = body ? 'POST' : 'GET') {
  const res = await fetch('/api/v1/event-stories' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: JSON.stringify(body),
  });
  const data = await res.json();
  needsLogin.value = res.status === 401;
  if (!res.ok) throw Error(data.error || 'Request failed');
  return data;
}
async function run(action) {
  if (busy.value) return;
  message.value = '';
  busy.value = true;
  try {
    await action();
  } catch (e) {
    message.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function refresh() {
  library.value = await request();
}
async function create() {
  const { id } = await request('/layers', config);
  ids.value.push(id);
  event.lat = config.lat;
  event.lon = config.lon;
  await refresh();
  message.value = 'Scheduled. Refresh after the first search to check results.';
}
async function remove(kind, id) {
  if (
    !window.confirm(
      kind === 'layers'
        ? 'Stop polling and remove this layer? Saved Stories keep their copies.'
        : 'Delete this Story and revoke its public link?',
    )
  )
    return;
  await request('/' + kind + '/' + id, null, 'DELETE');
  ids.value = ids.value.filter((x) => x !== id);
  if (shared.value === link(id)) shared.value = '';
  await refresh();
}
function append() {
  events.value.push({
    title: event.title,
    url: event.url,
    lat: event.lat,
    lon: event.lon,
    at: Date.parse(event.time + 'Z'),
  });
  event.title = '';
  event.url = '';
}
async function save(preview) {
  const body = {
    name: name.value,
    start: Date.parse(start.value + 'Z'),
    end: Date.parse(end.value + 'Z'),
    ids: ids.value,
    events: events.value,
    corrections: corrections.value,
  };
  if (preview) return open(await request('/preview', body));
  const { id } = await request('/stories', body);
  shared.value = link(id);
  await refresh();
}
async function copy(url) {
  shared.value = url;
  try {
    await navigator.clipboard.writeText(url);
    message.value = 'Link copied.';
  } catch {
    message.value = 'Select and copy the link below.';
  }
}
const rows = computed(
  () =>
    story.value?.layers
      .flatMap((layer) =>
        layer.items.map((item) => ({
          ...item,
          layer: layer.name,
          sourceId: layer.sourceId,
        })),
      )
      .sort((a, b) => a.at - b.at) || [],
);
const visibleRows = computed(() => {
  const index = rows.value.findLastIndex((x) => x.at <= clock.value.timeMs);
  const start = Math.max(0, index - 25);
  return rows.value.slice(start, start + 100);
});
const current = computed(() =>
  rows.value.findLast((x) => x.at <= clock.value.timeMs),
);
const linkedMedia = computed(() =>
  rows.value.filter(
    (x) =>
      x.url &&
      (/\.(mp4|webm|mov|mp3|ogg|wav|png|jpe?g|webp|gif)$/i.test(
        new URL(x.url).pathname,
      ) ||
        /^(?:(?:www\.|m\.)?youtube\.com|www\.youtube-nocookie\.com|youtu\.be)$/.test(
          new URL(x.url).hostname,
        )),
  ),
);
const media = computed(() =>
  linkedMedia.value.findLast((x) => x.at <= clock.value.timeMs),
);
function open(doc) {
  if (disposed) return;
  story.value = doc;
  previous = worldClock.getState();
  store.stopEventStep();
  worldClock.pause();
  store.setStoryLayers(doc.layers);
  worldClock.seek(doc.start);
  clock.value = worldClock.getState();
  unsubscribe = worldClock.subscribe((state) => {
    if (
      state.timeMs > doc.end ||
      state.timeMs < doc.start ||
      (state.playing && state.timeMs === doc.end)
    ) {
      worldClock.pause();
      worldClock.seek(Math.max(doc.start, Math.min(doc.end, state.timeMs)));
      return;
    }
    clock.value = state;
  });
}
function correct(row, input) {
  const at = Date.parse(input + 'Z');
  if (!Number.isFinite(at)) return;
  corrections.value = corrections.value.filter(
    (c) => c.layer !== row.sourceId || c.id !== row.id,
  );
  corrections.value.push({ layer: row.sourceId, id: row.id, at });
  leave();
  message.value = 'Occurrence time updated. Check the range and preview again.';
}
function play() {
  if (clock.value.playing) return worldClock.pause();
  if (worldClock.now() >= story.value.end) worldClock.seek(story.value.start);
  worldClock.play({ rate: 1, continuous: true });
}
function leave() {
  if (!story.value) return;
  unsubscribe();
  worldClock.pause();
  store.setStoryLayers([]);
  worldClock.setRate(previous.rate);
  if (previous.live) worldClock.goLive();
  else {
    worldClock.seek(previous.timeMs);
    if (previous.playing) worldClock.play({ continuous: true });
  }
  story.value = null;
  external.value = false;
}
function close() {
  leave();
  emit('close');
}
onMounted(() =>
  run(async () =>
    props.storyId
      ? open(await request('/stories/' + encodeURIComponent(props.storyId)))
      : refresh(),
  ),
);
onBeforeUnmount(() => {
  disposed = true;
  leave();
});
</script>
<template>
  <aside
    class="arena-browser event-stories"
    role="dialog"
    aria-label="Event Stories"
    @keydown.esc.stop="close"
  >
    <ArenaWindowControls />
    <header class="arena-windowbar"
      ><UiIcon name="movie" :size="17" /><strong>Event Stories</strong
      ><button aria-label="Close Event Stories" @click="close"
        >×</button
      ></header
    >
    <main>
      <p v-if="message" role="status">{{ message }}</p>
      <a v-if="needsLogin" href="/sign-in?return=%2F">Sign in with Ethereum</a>
      <p v-if="busy">Loading…</p>
      <template v-if="story">
        <h2>{{ story.name }}</h2>
        <small
          >{{ story.layers.length }} layers · {{ rows.length }} items ·
          UTC</small
        >
        <div class="transport"
          ><button @click="play">{{
            clock.playing ? 'Pause' : 'Play 1×'
          }}</button
          ><time>{{ utc(clock.timeMs).replace('T', ' ') }}</time></div
        >
        <input
          aria-label="Story time"
          type="range"
          :min="story.start"
          :max="story.end"
          step="1"
          :value="clock.timeMs"
          @input="worldClock.seek(+$event.target.value)"
        />
        <div class="line"
          ><small>{{ utc(story.start).slice(0, 19) }}</small
          ><small>{{ utc(story.end).slice(0, 19) }}</small></div
        >
        <p v-if="current">{{ current.title }}</p>
        <label class="line"
          ><input type="checkbox" v-model="external" /> Load linked media from
          third parties</label
        >
        <template v-if="media">
          <EventMedia
            v-if="external"
            :key="media.url + media.at"
            :item="media"
            :clock="clock"
          />
          <a :href="media.url" target="_blank" rel="noopener noreferrer"
            >Open media · {{ media.title }}</a
          >
        </template>
        <button v-if="!storyId" @click="leave">Back to editor</button>
        <div class="feed">
          <div
            v-for="(row, i) in visibleRows"
            :key="row.layer + row.id + i"
            :class="{ active: row === current }"
          >
            <button @click="worldClock.seek(row.at)"
              ><small>{{ row.layer }} · {{ row.basis }} {{ utc(row.at) }}</small
              >{{ row.title }}</button
            >
            <small v-if="row.publishedAt"
              >Published {{ utc(row.publishedAt) }}</small
            >
            <details v-if="row.sourceId"
              ><summary>Set occurrence time</summary>
              <form
                @submit.prevent="
                  correct(row, $event.target.elements.when.value)
                "
              >
                <label
                  >Verified occurrence UTC<input
                    type="datetime-local"
                    name="when"
                    :value="utc(row.at)"
                    step="0.001"
                    required
                /></label>
                <button>Apply to this Story</button></form
              ></details
            >
            <a
              v-if="row.url"
              :href="row.url"
              target="_blank"
              rel="noopener noreferrer"
              >Source ↗</a
            >
          </div>
        </div>
      </template>
      <fieldset v-else-if="library" :disabled="busy">
        <a v-if="shared" :href="shared" target="_blank" rel="noopener">{{
          shared
        }}</a>
        <div v-for="s in library.stories" :key="s.id" class="line">
          <button
            @click="run(async () => open(await request('/stories/' + s.id)))"
            >{{ s.name }}</button
          >
          <button @click="copy(link(s.id))">Copy link</button
          ><button @click="run(() => remove('stories', s.id))">Revoke</button>
        </div>
        <details :open="!library.layers.length">
          <summary>New scheduled layer</summary>
          <form @submit.prevent="run(create)">
            <label
              >Layer name<input
                required
                maxlength="100"
                v-model="config.name"
                placeholder="Havana reports"
            /></label>
            <label
              >Search<input
                required
                maxlength="100"
                v-model="config.query"
                placeholder="Cuba"
            /></label>
            <div class="line"
              ><select aria-label="Source" v-model="config.provider"
                ><option value="news">Hacker News</option
                ><option value="mastodon">Mastodon #tag</option></select
              >
              <select aria-label="UTC cron" v-model="config.cron"
                ><option value="*/15 * * * *">Every 15 min</option
                ><option value="*/30 * * * *">Every 30 min</option
                ><option value="0 * * * *">Hourly</option></select
              ></div
            >
            <small
              >{{ config.cron }} UTC · Up to 500 latest posts. Pins use your
              location and the post’s publication time.</small
            >
            <div class="line"
              ><label
                >Latitude<input
                  type="number"
                  min="-90"
                  max="90"
                  step="any"
                  required
                  v-model="config.lat" /></label
              ><label
                >Longitude<input
                  type="number"
                  min="-180"
                  max="180"
                  step="any"
                  required
                  v-model="config.lon" /></label
            ></div>
            <button>Schedule search</button>
          </form>
        </details>
        <h3>Story layers</h3>
        <div v-for="l in library.layers" :key="l.id" class="line">
          <label
            ><input type="checkbox" :value="l.id" v-model="ids" />
            {{ l.config.name }} · {{ l.count }}
            <small
              >{{ l.config.provider }} · {{ l.config.cron }} UTC ·
              {{
                l.failed
                  ? 'Search failed, retry scheduled'
                  : l.checked_at
                    ? 'Checked ' + utc(l.checked_at)
                    : 'Pending'
              }}</small
            ></label
          >
          <button @click="run(() => remove('layers', l.id))">Remove</button>
        </div>
        <button @click="run(refresh)">Refresh results</button
        ><button @click="end = utc(Date.now())">Set end to now</button>
        <label>Story title<input maxlength="100" v-model="name" /></label>
        <label
          >From UTC<input type="datetime-local" step="0.001" v-model="start"
        /></label>
        <label
          >Through UTC<input type="datetime-local" step="0.001" v-model="end"
        /></label>
        <details
          ><summary>Add event or media</summary>
          <form @submit.prevent="append">
            <label
              >Event title<input required maxlength="300" v-model="event.title"
            /></label>
            <label
              >Occurred UTC<input
                type="datetime-local"
                step="0.001"
                required
                v-model="event.time"
            /></label>
            <label
              >Public HTTPS link<input
                type="url"
                pattern="https://.+"
                placeholder="YouTube, video, audio, image or source"
                v-model="event.url"
            /></label>
            <div class="line"
              ><label
                >Latitude<input
                  type="number"
                  min="-90"
                  max="90"
                  step="any"
                  required
                  v-model="event.lat" /></label
              ><label
                >Longitude<input
                  type="number"
                  min="-180"
                  max="180"
                  step="any"
                  required
                  v-model="event.lon" /></label
            ></div>
            <button>Add to Story</button>
          </form></details
        >
        <div v-for="(e, i) in events" :key="i" class="line"
          >{{ e.title }} · {{ utc(e.at) }}
          <button @click="events.splice(i, 1)">Remove</button></div
        >
        <small
          >Preview a report to set its verified occurrence time.
          {{ corrections.length }} corrections.</small
        >
        <small
          >Anyone with the link can view this snapshot, including locations and
          links. Later searches won’t change it.</small
        >
        <div class="line"
          ><button @click="run(() => save(true))">Preview</button
          ><button class="primary" @click="run(() => save(false))"
            >Save public Story</button
          ></div
        >
      </fieldset>
    </main>
  </aside>
</template>
<style scoped>
.event-stories {
  position: fixed;
  z-index: 185;
  top: calc(var(--arena-desk-height, 70px) + 10px);
  left: 10px;
  width: min(390px, calc(100vw - 20px));
  max-height: calc(100dvh - var(--arena-desk-height, 70px) - 34px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #10191ff7;
  color: #e0ebef;
  border: 1px solid #344850;
  border-radius: 16px;
  box-shadow: 0 16px 44px #0006;
  pointer-events: auto;
  font: 13px/1.5 system-ui;
  color-scheme: dark;
}
header,
.line,
.transport {
  display: flex;
  align-items: center;
  gap: 8px;
}
header {
  padding: 10px 14px;
  border-bottom: 1px solid #314149;
  cursor: move;
}
header button {
  margin-left: auto;
  font-size: 18px;
}
main {
  overflow: auto;
  padding: 14px;
  overscroll-behavior: contain;
}
main,
fieldset,
form,
.feed {
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
}
fieldset {
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
h2,
h3,
p {
  margin: 0;
  overflow-wrap: anywhere;
}
button,
input,
select {
  font: inherit;
  color: inherit;
  background: #1c2b34;
  border: 1px solid #394b55;
  border-radius: 8px;
  padding: 7px;
  min-width: 0;
  box-sizing: border-box;
}
button,
summary {
  cursor: pointer;
}
button:hover,
.active button {
  border-color: #65d8c7;
}
input:not([type='checkbox']),
select {
  width: 100%;
}
input {
  accent-color: #65d8c7;
}
summary,
a {
  color: #84e6d6;
  overflow-wrap: anywhere;
}
summary {
  padding: 6px 0;
  font-weight: 600;
}
small {
  display: block;
  color: #a4bbc4;
  font-size: 11px;
}
.line {
  justify-content: space-between;
}
.line > * {
  min-width: 0;
  overflow-wrap: anywhere;
}
.primary {
  background: #83e5d4;
  color: #0b2328;
  font-weight: 650;
}
.feed {
  max-height: 30vh;
  overflow: auto;
}
.feed button {
  width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
}
</style>
