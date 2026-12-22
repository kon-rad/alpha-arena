<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import UiIcon from '../../kit/UiIcon.vue';
import { useGlobeActionsStore } from '../../stores/globeActions.js';
import {
  buildShareText,
  calculateQuestionPoints,
  createWorldQuestEngine,
  formatDuration,
  getTeleportHubs,
} from '../../../arena/worldQuestEngine.js';

const props = defineProps({
  getContext: { type: Function, default: () => ({}) },
  applyGlobeActions: { type: Function, default: () => {} },
});

const globeActions = useGlobeActionsStore();
const engine = createWorldQuestEngine();
const teleportHubs = getTeleportHubs();

const HANDLE_STORAGE_KEY = 'alphaarena.worldquest.handle.v1';
const DAILY_TOTAL = 5;
const IDLE_TIMEOUT_MS = 90_000;

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function makeRunId() {
  if (globalThis.crypto?.randomUUID) return 'wq_' + globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  return 'wq_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}

function loadSavedHandle() {
  try {
    return localStorage.getItem(HANDLE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveHandle(value) {
  try {
    localStorage.setItem(HANDLE_STORAGE_KEY, value);
  } catch {
    // Ignore storage errors in private browsing
  }
}

const activeTab = ref('quest'); // 'quest' | 'explore' | 'leaderboard'
const started = ref(false);
const mode = ref('endless'); // 'endless' | 'daily'
const handle = ref(loadSavedHandle() || 'SkyExplorer');
const walletAddress = ref(null);
const runId = ref(makeRunId());
const dailyDate = ref(todayUtc());

const score = ref(0);
const streak = ref(0);
const bestStreak = ref(0);
const correctCount = ref(0);
const answeredCount = ref(0);
const durationSec = ref(0);
const explorerBonusAwardedKm = ref(0);
const citiesDiscovered = reactive(new Set());
const history = ref([]);

const question = ref(null);
const loadingQuestion = ref(false);
const selectedOption = ref(null);
const lastPoints = ref(0);
const showHint = ref(false);
const questionStartedAt = ref(0);
const dailyComplete = ref(false);
const shareCopied = ref(false);

const explorerActive = ref(false);
const explorerMode = ref('fly'); // 'walk' | 'fly'
const telemetry = reactive({
  lat: null,
  lon: null,
  altitudeM: 0,
  headingDeg: 0,
  pitchDeg: 0,
  speedMps: 0,
  distanceKm: 0,
  nearestCity: null,
});

const lbSort = ref('score'); // 'score' | 'duration' | 'streak'
const lbMode = ref('all'); // 'all' | 'daily'
const lbLoading = ref(false);
const lbError = ref('');
const lbItems = ref([]);
const lbStats = reactive({
  totalRuns: 0,
  topScore: 0,
  longestPlaySec: 0,
  topStreak: 0,
});
const myRanks = reactive({ score: null, duration: null });
const savingRun = ref(false);

let lastInteractionAt = Date.now();
let clockTimer = null;
let syncTimer = null;
let shareCopyTimer = null;

function markActive() {
  lastInteractionAt = Date.now();
}

const streakMultiplier = computed(() =>
  streak.value >= 8 ? '3x' : streak.value >= 5 ? '2x' : streak.value >= 3 ? '1.5x' : '1x',
);

const headingCardinal = computed(() => {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((telemetry.headingDeg || 0) % 360) + 360) % 360 / 45) % 8];
});

const formattedAltitude = computed(() => {
  const alt = Number(telemetry.altitudeM || 0);
  if (alt >= 1000) return `${(alt / 1000).toFixed(1)} km`;
  return `${Math.round(alt)} m`;
});

const currentCityLabel = computed(() => {
  if (telemetry.nearestCity) {
    return `${telemetry.nearestCity.name} · ${telemetry.nearestCity.distanceKm} km`;
  }
  return question.value?.location?.city || t('Open Earth');
});

function onTelemetry(data) {
  if (!data) return;
  telemetry.lat = data.lat;
  telemetry.lon = data.lon;
  telemetry.altitudeM = data.altitudeM;
  telemetry.headingDeg = data.headingDeg;
  telemetry.pitchDeg = data.pitchDeg;
  telemetry.speedMps = data.speedMps;
  telemetry.distanceKm = data.distanceKm;
  explorerMode.value = data.mode || explorerMode.value;
  explorerActive.value = Boolean(data.active);

  if (data.speedMps > 0) markActive();
  if (Number.isFinite(data.lat) && Number.isFinite(data.lon)) {
    const nearest = engine.nearestCity(data.lat, data.lon);
    if (nearest) {
      telemetry.nearestCity = nearest;
      if (nearest.distanceKm <= 60 && started.value) {
        if (!citiesDiscovered.has(nearest.name)) {
          citiesDiscovered.add(nearest.name);
        }
      }
    }
  }
  // Reward genuine exploration distance (+5 pts per km explored).
  if (started.value && data.distanceKm >= explorerBonusAwardedKm.value + 1) {
    const newKm = Math.floor(data.distanceKm - explorerBonusAwardedKm.value);
    if (newKm > 0) {
      explorerBonusAwardedKm.value += newKm;
      score.value += Math.min(newKm, 25) * 5;
    }
  }
}

function startExplorer(initialMode = 'fly') {
  markActive();
  explorerMode.value = initialMode;
  const res = globeActions.act('worldQuestStart', {
    mode: initialMode,
    onTelemetry,
  });
  explorerActive.value = Boolean(res?.active ?? true);
}

function stopExplorer() {
  globeActions.act('worldQuestStop');
  explorerActive.value = false;
}

function toggleExplorerMode(nextMode) {
  markActive();
  explorerMode.value = nextMode;
  if (!explorerActive.value) {
    startExplorer(nextMode);
  } else {
    globeActions.act('worldQuestSetMode', nextMode);
  }
}

function setVirtualControl(name, pressed) {
  markActive();
  if (pressed && !explorerActive.value) startExplorer(explorerMode.value);
  globeActions.act('worldQuestControl', { name, pressed });
}

function teleportTo(dest) {
  markActive();
  if (!dest || !Number.isFinite(dest.lat) || !Number.isFinite(dest.lon)) return;
  if (dest.city || dest.name) citiesDiscovered.add(dest.city || dest.name);
  globeActions.act('worldQuestTeleport', {
    lat: dest.lat,
    lon: dest.lon,
    height: dest.height ?? 650,
    headingDeg: dest.headingDeg ?? 0,
    pitchDeg: dest.pitchDeg ?? -22,
    durationS: dest.durationS ?? 1.6,
    targetMode: dest.targetMode ?? null,
  });
}

function walkAtCurrentQuestion() {
  const loc = question.value?.location;
  if (!loc) {
    toggleExplorerMode('walk');
    return;
  }
  startExplorer('walk');
  teleportTo({
    lat: loc.lat,
    lon: loc.lon,
    height: 110,
    headingDeg: loc.headingDeg ?? 0,
    pitchDeg: -14,
    durationS: 1.5,
    targetMode: 'walk',
  });
  activeTab.value = 'explore';
}

function dropIntoSurpriseCity() {
  markActive();
  const city = engine.surpriseCity();
  citiesDiscovered.add(city.name);
  startExplorer('fly');
  teleportTo({
    lat: city.lat,
    lon: city.lon,
    height: 1400,
    headingDeg: city.headingDeg,
    pitchDeg: -24,
    durationS: 1.7,
    targetMode: 'fly',
  });
}

function togglePublicLayer(layerId) {
  markActive();
  props.applyGlobeActions?.({
    layers: [{ id: layerId, enabled: true }],
  });
}

async function loadNextQuestion({ preferAi = false } = {}) {
  markActive();
  loadingQuestion.value = true;
  selectedOption.value = null;
  lastPoints.value = 0;
  showHint.value = false;
  try {
    const ctx = props.getContext?.() || {};
    const q = await engine.nextQuestion({
      mode: mode.value,
      dailyDate: dailyDate.value,
      questionIndex: answeredCount.value,
      preferAi,
      playerPose: {
        lat: telemetry.lat ?? ctx.viewportCenter?.[0],
        lon: telemetry.lon ?? ctx.viewportCenter?.[1],
        altitudeM: telemetry.altitudeM || (ctx.zoomAltitudeKm ? ctx.zoomAltitudeKm * 1000 : 800),
      },
      activeLayers: ctx.activeLayers || [],
    });
    question.value = q;
    questionStartedAt.value = Date.now();
    if (q?.layers?.length) {
      props.applyGlobeActions?.({ layers: q.layers });
    }
    if (q?.location) {
      citiesDiscovered.add(q.location.city);
      teleportTo({
        lat: q.location.lat,
        lon: q.location.lon,
        height: q.location.height,
        headingDeg: q.location.headingDeg,
        pitchDeg: q.location.pitchDeg,
        durationS: 1.7,
      });
    }
  } finally {
    loadingQuestion.value = false;
  }
}

async function startRun(chosenMode = mode.value) {
  markActive();
  mode.value = chosenMode === 'daily' ? 'daily' : 'endless';
  dailyDate.value = todayUtc();
  saveHandle(handle.value.trim() || 'SkyExplorer');
  runId.value = makeRunId();
  score.value = 0;
  streak.value = 0;
  bestStreak.value = 0;
  correctCount.value = 0;
  answeredCount.value = 0;
  durationSec.value = 0;
  explorerBonusAwardedKm.value = 0;
  citiesDiscovered.clear();
  history.value = [];
  dailyComplete.value = false;
  started.value = true;
  activeTab.value = 'quest';
  globeActions.act('worldQuestResetDistance');
  startExplorer('fly');
  await loadNextQuestion({ preferAi: false });
}

function switchToEndless() {
  mode.value = 'endless';
  dailyComplete.value = false;
  void loadNextQuestion({ preferAi: false });
}

function answerQuestion(index) {
  if (!question.value || selectedOption.value !== null) return;
  markActive();
  selectedOption.value = index;
  const elapsedSec = Math.max(1, (Date.now() - questionStartedAt.value) / 1000);
  const isCorrect = index === question.value.correctIndex;
  answeredCount.value += 1;

  if (isCorrect) {
    correctCount.value += 1;
    streak.value += 1;
    if (streak.value > bestStreak.value) bestStreak.value = streak.value;
    const pts = calculateQuestionPoints({
      correct: true,
      elapsedSec,
      streak: streak.value,
      usedHint: showHint.value,
    });
    lastPoints.value = pts;
    score.value += pts;
  } else {
    streak.value = 0;
    lastPoints.value = 0;
  }

  history.value.push({
    correct: isCorrect,
    usedHint: showHint.value,
    city: question.value.location?.city || '',
  });

  if (mode.value === 'daily' && answeredCount.value >= DAILY_TOTAL) {
    dailyComplete.value = true;
  }

  void syncRunToLeaderboard();
}

async function syncRunToLeaderboard() {
  if (!started.value) return;
  if (score.value === 0 && durationSec.value < 5 && answeredCount.value === 0)
    return;
  savingRun.value = true;
  try {
    const res = await fetch('/api/v1/game/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runId: runId.value,
        handle: handle.value.trim() || 'SkyExplorer',
        walletAddress: walletAddress.value,
        mode: mode.value,
        dailyDate: mode.value === 'daily' ? dailyDate.value : null,
        score: score.value,
        durationSec: durationSec.value,
        bestStreak: bestStreak.value,
        correctCount: correctCount.value,
        answeredCount: answeredCount.value,
        citiesVisited: citiesDiscovered.size,
        distanceKm: telemetry.distanceKm,
        lastCity:
          telemetry.nearestCity?.name || question.value?.location?.city || null,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.ranks) {
        myRanks.score = data.ranks.score;
        myRanks.duration = data.ranks.duration;
      }
      if (activeTab.value === 'leaderboard') {
        void fetchLeaderboard();
      }
    }
  } catch {
    // Non-blocking network error
  } finally {
    savingRun.value = false;
  }
}

async function fetchLeaderboard() {
  lbLoading.value = true;
  lbError.value = '';
  try {
    const qs = new URLSearchParams({
      sort: lbSort.value,
      mode: lbMode.value,
      limit: '25',
    });
    if (lbMode.value === 'daily') qs.set('dailyDate', todayUtc());
    const res = await fetch('/api/v1/game/leaderboard?' + qs.toString());
    if (!res.ok) throw new Error('Could not load leaderboard');
    const data = await res.json();
    lbItems.value = Array.isArray(data.items) ? data.items : [];
    if (data.stats) {
      lbStats.totalRuns = data.stats.totalRuns || 0;
      lbStats.topScore = data.stats.topScore || 0;
      lbStats.longestPlaySec = data.stats.longestPlaySec || 0;
      lbStats.topStreak = data.stats.topStreak || 0;
    }
  } catch {
    lbError.value = t('Leaderboard temporarily unavailable.');
  } finally {
    lbLoading.value = false;
  }
}

async function copyShareCard() {
  const text = buildShareText({
    mode: mode.value,
    dailyDate: dailyDate.value,
    score: score.value,
    bestStreak: bestStreak.value,
    durationSec: durationSec.value,
    citiesVisited: citiesDiscovered.size,
    history: history.value,
    url: `${globalThis.location?.origin || 'https://alphaarena.store'}/play`,
  });
  try {
    await navigator.clipboard?.writeText(text);
    shareCopied.value = true;
    clearTimeout(shareCopyTimer);
    shareCopyTimer = setTimeout(() => {
      shareCopied.value = false;
    }, 2400);
  } catch {
    shareCopied.value = false;
  }
}

async function detectWalletIdentity() {
  try {
    const res = await fetch('/api/v1/auth/session');
    if (!res.ok) return;
    const data = await res.json();
    if (data?.authenticated && data.address) {
      walletAddress.value = data.address;
      if (!loadSavedHandle()) {
        handle.value = `${data.address.slice(0, 6)}…${data.address.slice(-4)}`;
      }
    }
  } catch {
    // Guest play works without auth
  }
}

watch([lbSort, lbMode], () => {
  void fetchLeaderboard();
});

watch(activeTab, (tab) => {
  if (tab === 'leaderboard') void fetchLeaderboard();
});

onMounted(() => {
  void detectWalletIdentity();
  void engine.ensureAtlas();
  void fetchLeaderboard();
  clockTimer = setInterval(() => {
    if (!started.value) return;
    if (document.hidden) return;
    if (Date.now() - lastInteractionAt > IDLE_TIMEOUT_MS) return;
    durationSec.value += 1;
  }, 1000);
  syncTimer = setInterval(() => {
    if (started.value && !document.hidden) void syncRunToLeaderboard();
  }, 45_000);
});

onBeforeUnmount(() => {
  clearInterval(clockTimer);
  clearInterval(syncTimer);
  clearTimeout(shareCopyTimer);
  if (started.value) void syncRunToLeaderboard();
  stopExplorer();
});
</script>

<template>
  <section class="wq-root" :aria-label="t('AlphaArena World Quest')">
    <!-- Live scoreboard header -->
    <div class="wq-scorebar" role="status" aria-live="polite">
      <div class="wq-stat">
        <span class="wq-stat__label">{{ t('SCORE') }}</span>
        <strong class="wq-stat__val wq-stat__val--cyan">{{ score.toLocaleString('en-US') }}</strong>
      </div>
      <div class="wq-stat">
        <span class="wq-stat__label">{{ t('STREAK') }}</span>
        <strong class="wq-stat__val wq-stat__val--mint">
          {{ streak }}<small v-if="streak >= 3"> · {{ streakMultiplier }}</small>
        </strong>
      </div>
      <div class="wq-stat">
        <span class="wq-stat__label">{{ t('PLAY TIME') }}</span>
        <strong class="wq-stat__val">{{ formatDuration(durationSec) }}</strong>
      </div>
      <div class="wq-stat">
        <span class="wq-stat__label">{{ t('CITIES') }}</span>
        <strong class="wq-stat__val">{{ citiesDiscovered.size }}</strong>
      </div>
    </div>

    <!-- Navigation tabs -->
    <div class="wq-tabs" role="tablist" :aria-label="t('World Quest sections')">
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'quest'"
        :class="{ 'is-active': activeTab === 'quest' }"
        @click="activeTab = 'quest'"
      >
        <UiIcon name="travel_explore" :size="14" />
        <span>{{ t('Quest') }}</span>
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'explore'"
        :class="{ 'is-active': activeTab === 'explore' }"
        @click="activeTab = 'explore'"
      >
        <UiIcon name="flight" :size="14" />
        <span>{{ t('Walk & Fly') }}</span>
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'leaderboard'"
        :class="{ 'is-active': activeTab === 'leaderboard' }"
        @click="activeTab = 'leaderboard'"
      >
        <UiIcon name="star" :size="14" />
        <span>{{ t('Leaderboard') }}</span>
      </button>
    </div>

    <!-- TAB 1: QUEST -->
    <div v-if="activeTab === 'quest'" class="wq-panel">
      <div v-if="!started" class="wq-launch aa-card">
        <p class="wq-eyebrow">{{ t('OPEN-WORLD 3D EARTH GAME') }}</p>
        <h3>{{ t('Explore the living planet. Test your instinct.') }}</h3>
        <p class="wq-copy">
          {{ t('Walk streets, fly over cities, inspect live ships, flights & earthquakes, and climb the global Score & Longest Play leaderboards.') }}
        </p>

        <label class="wq-field">
          <span>{{ t('Explorer callsign') }}</span>
          <input
            v-model="handle"
            type="text"
            maxlength="24"
            :placeholder="t('SkyExplorer')"
          />
        </label>

        <div class="wq-mode-grid">
          <button
            type="button"
            class="wq-mode-btn"
            :class="{ 'is-selected': mode === 'endless' }"
            @click="mode = 'endless'"
          >
            <UiIcon name="public" :size="16" />
            <strong>{{ t('Endless Explorer') }}</strong>
            <small>{{ t('Free roam + live data + Longest Play board') }}</small>
          </button>
          <button
            type="button"
            class="wq-mode-btn"
            :class="{ 'is-selected': mode === 'daily' }"
            @click="mode = 'daily'"
          >
            <UiIcon name="bolt" :size="16" />
            <strong>{{ t('Daily 5-Quest') }}</strong>
            <small>{{ t('Same 5 global drops for everyone today') }}</small>
          </button>
        </div>

        <button type="button" class="aa-btn aa-btn--primary wq-start-btn" @click="startRun(mode)">
          <UiIcon name="play_arrow" :size="16" />
          <span>{{ t('Instant Play') }}</span>
        </button>
      </div>

      <template v-else>
        <!-- Daily sprint completion card -->
        <div v-if="dailyComplete" class="wq-card aa-card wq-complete">
          <p class="wq-eyebrow">{{ t('DAILY ATLAS COMPLETE') }} · {{ dailyDate }}</p>
          <h3>{{ score.toLocaleString('en-US') }} {{ t('points') }}</h3>
          <p class="wq-copy">
            {{ correctCount }}/{{ answeredCount }} {{ t('correct') }} · {{ t('Best streak') }} {{ bestStreak }} · {{ formatDuration(durationSec) }}
          </p>
          <div class="wq-grid-dots" aria-label="Round results">
            <span v-for="(h, idx) in history" :key="idx">
              {{ h.correct ? (h.usedHint ? '🟡' : '🟢') : '⚪' }}
            </span>
          </div>
          <div class="wq-actions-row">
            <button type="button" class="aa-btn aa-btn--primary" @click="copyShareCard">
              <UiIcon name="auto_awesome" :size="14" />
              <span>{{ shareCopied ? t('Copied!') : t('Share Result') }}</span>
            </button>
            <button type="button" class="aa-btn" @click="switchToEndless">
              <UiIcon name="flight" :size="14" />
              <span>{{ t('Keep Exploring') }}</span>
            </button>
          </div>
        </div>

        <!-- Active question card -->
        <div v-else class="wq-card aa-card">
          <div class="wq-card__meta">
            <span class="wq-pill">
              {{ question?.category || t('World Atlas') }}
            </span>
            <span class="wq-source-tag">
              {{
                question?.source === 'ai'
                  ? t('AI Quest')
                  : question?.source === 'live-data'
                    ? t('Live Telemetry')
                    : t('Wikidata Atlas')
              }}
            </span>
            <span v-if="mode === 'daily'" class="wq-progress">
              {{ Math.min(answeredCount + 1, DAILY_TOTAL) }}/{{ DAILY_TOTAL }}
            </span>
          </div>

          <p v-if="loadingQuestion" class="wq-loading">
            {{ t('Charting your next destination…') }}
          </p>
          <template v-else-if="question">
            <p class="wq-prompt">{{ question.prompt }}</p>

            <p v-if="showHint && question.hint" class="wq-hint">
              <UiIcon name="my_location" :size="13" />
              <span>{{ question.hint }}</span>
            </p>

            <div class="wq-options">
              <button
                v-for="(opt, idx) in question.options"
                :key="opt + idx"
                type="button"
                class="wq-option"
                :class="{
                  'is-correct': selectedOption !== null && idx === question.correctIndex,
                  'is-wrong': selectedOption === idx && idx !== question.correctIndex,
                }"
                :disabled="selectedOption !== null"
                @click="answerQuestion(idx)"
              >
                <span class="wq-option__idx">{{ idx + 1 }}</span>
                <span class="wq-option__label">{{ opt }}</span>
              </button>
            </div>

            <div v-if="selectedOption === null" class="wq-util-row">
              <button
                v-if="!showHint && question.hint"
                type="button"
                class="aa-btn aa-btn--sm"
                @click="showHint = true; markActive()"
              >
                <UiIcon name="question_mark" :size="13" />
                <span>{{ t('Hint') }}</span>
              </button>
              <button
                v-if="question.location"
                type="button"
                class="aa-btn aa-btn--sm"
                @click="teleportTo(question.location)"
              >
                <UiIcon name="my_location" :size="13" />
                <span>{{ t('Refocus Globe') }}</span>
              </button>
              <button
                v-if="mode === 'endless'"
                type="button"
                class="aa-btn aa-btn--sm"
                @click="loadNextQuestion({ preferAi: true })"
              >
                <UiIcon name="smart_toy" :size="13" />
                <span>{{ t('AI Quest Here') }}</span>
              </button>
            </div>

            <div v-else class="wq-result">
              <p
                class="wq-result__headline"
                :class="selectedOption === question.correctIndex ? 'is-win' : 'is-miss'"
              >
                <template v-if="selectedOption === question.correctIndex">
                  {{ t('Spot on!') }} +{{ lastPoints }} {{ t('pts') }}
                </template>
                <template v-else>
                  {{ t('Answer:') }} {{ question.options[question.correctIndex] }}
                </template>
              </p>
              <p class="wq-result__fact">{{ question.fact }}</p>
              <div class="wq-actions-row">
                <button
                  type="button"
                  class="aa-btn aa-btn--primary"
                  @click="loadNextQuestion({ preferAi: answeredCount % 3 === 2 })"
                >
                  <span>{{ t('Next Quest') }}</span>
                  <UiIcon name="chevron_right" :size="15" />
                </button>
                <button type="button" class="aa-btn" @click="walkAtCurrentQuestion">
                  <UiIcon name="streetview" :size="14" />
                  <span>{{ t('Walk Here') }}</span>
                </button>
              </div>
            </div>
          </template>
        </div>

        <div class="wq-footer-bar">
          <button type="button" class="aa-btn aa-btn--sm" @click="copyShareCard">
            <UiIcon name="auto_awesome" :size="13" />
            <span>{{ shareCopied ? t('Copied!') : t('Share Run') }}</span>
          </button>
          <button type="button" class="aa-btn aa-btn--sm" @click="startRun(mode)">
            <UiIcon name="restart_alt" :size="13" />
            <span>{{ t('New Run') }}</span>
          </button>
          <span v-if="myRanks.score" class="wq-rank-chip">
            #{{ myRanks.score }} {{ t('Score') }} · #{{ myRanks.duration }} {{ t('Time') }}
          </span>
        </div>
      </template>
    </div>

    <!-- TAB 2: WALK & FLY OPEN WORLD -->
    <div v-else-if="activeTab === 'explore'" class="wq-panel">
      <div class="aa-card wq-card">
        <div class="wq-explore-head">
          <div class="wq-mode-toggle" role="group" :aria-label="t('Movement mode')">
            <button
              type="button"
              class="aa-btn aa-btn--sm"
              :class="{ 'aa-btn--primary': explorerActive && explorerMode === 'walk' }"
              @click="toggleExplorerMode('walk')"
            >
              <UiIcon name="streetview" :size="14" />
              <span>{{ t('Walk 3D') }}</span>
            </button>
            <button
              type="button"
              class="aa-btn aa-btn--sm"
              :class="{ 'aa-btn--primary': explorerActive && explorerMode === 'fly' }"
              @click="toggleExplorerMode('fly')"
            >
              <UiIcon name="flight" :size="14" />
              <span>{{ t('Fly') }}</span>
            </button>
          </div>
          <button
            type="button"
            class="aa-btn aa-btn--sm"
            @click="explorerActive ? stopExplorer() : startExplorer(explorerMode)"
          >
            <UiIcon :name="explorerActive ? 'pause' : 'play_arrow'" :size="14" />
            <span>{{ explorerActive ? t('Pause') : t('Resume') }}</span>
          </button>
        </div>

        <div class="wq-telemetry">
          <div><span>{{ t('NEAR') }}</span><strong>{{ currentCityLabel }}</strong></div>
          <div><span>{{ t('ALT') }}</span><strong>{{ formattedAltitude }}</strong></div>
          <div><span>{{ t('HDG') }}</span><strong>{{ String(telemetry.headingDeg).padStart(3, '0') }}° {{ headingCardinal }}</strong></div>
          <div><span>{{ t('DIST') }}</span><strong>{{ telemetry.distanceKm.toFixed(1) }} km</strong></div>
        </div>

        <!-- Touch / Mouse Flight & Walk Controls -->
        <div class="wq-pad" :aria-label="t('Walk and Fly controls')">
          <div class="wq-pad__row">
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('turnLeft', true)" @pointerup="setVirtualControl('turnLeft', false)" @pointerleave="setVirtualControl('turnLeft', false)">
              <UiIcon name="chevron_left" :size="15" /> Q
            </button>
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('forward', true)" @pointerup="setVirtualControl('forward', false)" @pointerleave="setVirtualControl('forward', false)">
              <UiIcon name="arrow_upward" :size="15" /> W
            </button>
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('turnRight', true)" @pointerup="setVirtualControl('turnRight', false)" @pointerleave="setVirtualControl('turnRight', false)">
              E <UiIcon name="chevron_right" :size="15" />
            </button>
          </div>
          <div class="wq-pad__row">
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('left', true)" @pointerup="setVirtualControl('left', false)" @pointerleave="setVirtualControl('left', false)">
              <UiIcon name="arrow_left" :size="15" /> A
            </button>
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('back', true)" @pointerup="setVirtualControl('back', false)" @pointerleave="setVirtualControl('back', false)">
              <UiIcon name="arrow_downward" :size="15" /> S
            </button>
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('right', true)" @pointerup="setVirtualControl('right', false)" @pointerleave="setVirtualControl('right', false)">
              D <UiIcon name="arrow_right" :size="15" />
            </button>
          </div>
          <div class="wq-pad__row">
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('up', true)" @pointerup="setVirtualControl('up', false)" @pointerleave="setVirtualControl('up', false)">
              {{ t('Climb · Space') }}
            </button>
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('down', true)" @pointerup="setVirtualControl('down', false)" @pointerleave="setVirtualControl('down', false)">
              {{ t('Descend · C') }}
            </button>
            <button type="button" class="aa-btn aa-btn--sm" @pointerdown="setVirtualControl('boost', true)" @pointerup="setVirtualControl('boost', false)" @pointerleave="setVirtualControl('boost', false)">
              {{ t('Boost · Shift') }}
            </button>
          </div>
        </div>

        <p class="wq-keyhelp">
          {{ t('Keys: WASD/Arrows move · Q/E turn · R/F tilt · Space climb/takeoff · C descend · Shift boost') }}
        </p>
      </div>

      <!-- Instant 3D City Drops -->
      <div class="aa-card wq-card">
        <div class="wq-section-head">
          <h4>{{ t('Instant 3D City Drops') }}</h4>
          <button type="button" class="aa-btn aa-btn--sm" @click="dropIntoSurpriseCity">
            <UiIcon name="auto_awesome" :size="13" />
            <span>{{ t('Surprise City') }}</span>
          </button>
        </div>
        <div class="wq-hub-grid">
          <button
            v-for="hub in teleportHubs"
            :key="hub.key"
            type="button"
            class="wq-hub-btn"
            @click="startExplorer('fly'); teleportTo(hub)"
          >
            <UiIcon name="location_city" :size="13" />
            <span>{{ hub.name }}</span>
          </button>
        </div>
      </div>

      <!-- Live Public Data Discovery Switches -->
      <div class="aa-card wq-card">
        <div class="wq-section-head">
          <h4>{{ t('Live Public Data Layers') }}</h4>
        </div>
        <div class="wq-layer-row">
          <button type="button" class="aa-btn aa-btn--sm" @click="togglePublicLayer('flights')">
            <UiIcon name="flight" :size="13" /> {{ t('Live Flights') }}
          </button>
          <button type="button" class="aa-btn aa-btn--sm" @click="togglePublicLayer('vessels')">
            <UiIcon name="directions_boat" :size="13" /> {{ t('Live Ships') }}
          </button>
          <button type="button" class="aa-btn aa-btn--sm" @click="togglePublicLayer('earthquakes')">
            <UiIcon name="earthquake" :size="13" /> {{ t('Quakes') }}
          </button>
          <button type="button" class="aa-btn aa-btn--sm" @click="togglePublicLayer('satellites')">
            <UiIcon name="satellite_alt" :size="13" /> {{ t('Satellites') }}
          </button>
        </div>
      </div>
    </div>

    <!-- TAB 3: GLOBAL LEADERBOARD -->
    <div v-else class="wq-panel">
      <div class="aa-card wq-card">
        <div class="wq-lb-controls">
          <div class="wq-lb-pills" role="group" :aria-label="t('Leaderboard ranking')">
            <button type="button" class="aa-btn aa-btn--sm" :class="{ 'aa-btn--primary': lbSort === 'score' }" @click="lbSort = 'score'">
              {{ t('Top Score') }}
            </button>
            <button type="button" class="aa-btn aa-btn--sm" :class="{ 'aa-btn--primary': lbSort === 'duration' }" @click="lbSort = 'duration'">
              {{ t('Longest Play') }}
            </button>
            <button type="button" class="aa-btn aa-btn--sm" :class="{ 'aa-btn--primary': lbSort === 'streak' }" @click="lbSort = 'streak'">
              {{ t('Best Streak') }}
            </button>
          </div>
          <div class="wq-lb-sub">
            <select v-model="lbMode" :aria-label="t('Filter mode')">
              <option value="all">{{ t('All Runs') }}</option>
              <option value="daily">{{ t('Daily Today') }}</option>
            </select>
            <button type="button" class="aa-btn aa-btn--sm" :disabled="savingRun" @click="syncRunToLeaderboard().then(fetchLeaderboard)">
              <UiIcon name="replay" :size="13" />
              <span>{{ t('Refresh') }}</span>
            </button>
          </div>
        </div>

        <div class="wq-lb-summary">
          <span>{{ lbStats.totalRuns }} {{ t('runs') }}</span>
          <span>{{ t('High') }} {{ lbStats.topScore.toLocaleString('en-US') }}</span>
          <span>{{ t('Longest') }} {{ formatDuration(lbStats.longestPlaySec) }}</span>
        </div>

        <p v-if="lbLoading" class="wq-loading">{{ t('Loading leaderboard…') }}</p>
        <p v-else-if="lbError" class="wq-copy">{{ lbError }}</p>
        <p v-else-if="!lbItems.length" class="wq-copy">
          {{ t('No runs recorded yet. Start exploring to claim #1!') }}
        </p>
        <ol v-else class="wq-lb-list">
          <li
            v-for="item in lbItems"
            :key="item.runId"
            class="wq-lb-row"
            :class="{ 'is-me': item.runId === runId }"
          >
            <span class="wq-lb-rank">#{{ item.rank }}</span>
            <div class="wq-lb-player">
              <strong>{{ item.handle }}</strong>
              <small>
                {{ item.citiesVisited }} {{ t('cities') }} · {{ item.bestStreak }}x {{ t('streak') }}
                <template v-if="item.lastCity"> · {{ item.lastCity }}</template>
              </small>
            </div>
            <div class="wq-lb-metric">
              <strong v-if="lbSort === 'duration'">{{ formatDuration(item.durationSec) }}</strong>
              <strong v-else-if="lbSort === 'streak'">{{ item.bestStreak }}</strong>
              <strong v-else>{{ item.score.toLocaleString('en-US') }}</strong>
              <small>
                {{ lbSort === 'duration' ? `${item.score.toLocaleString('en-US')} pts` : formatDuration(item.durationSec) }}
              </small>
            </div>
          </li>
        </ol>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wq-root {
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--aa-text-primary, #e2edf0);
  font: 11px/1.4 var(--aa-font-mono, monospace);
}
.wq-scorebar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  padding: 6px 8px;
  background: var(--aa-surface-inset, #070c11);
  border: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.2));
  border-radius: 6px;
  font-variant-numeric: tabular-nums;
}
.wq-stat {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.wq-stat__label {
  font-size: 9px;
  letter-spacing: 0.06em;
  color: var(--aa-text-muted, #6f8996);
}
.wq-stat__val {
  font-size: 13px;
  font-weight: 700;
  color: var(--aa-text-primary, #e2edf0);
}
.wq-stat__val--cyan {
  color: var(--aa-cyan, #22d3ee);
}
.wq-stat__val--mint {
  color: var(--aa-mint, #a6ead5);
}
.wq-tabs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
}
.wq-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  border: 1px solid var(--aa-border-default, #334650);
  border-radius: 6px;
  background: rgba(14, 23, 30, 0.72);
  color: var(--aa-text-secondary, #92aab5);
  font: 600 11px/1 var(--aa-font-mono, monospace);
  cursor: pointer;
}
.wq-tabs button.is-active {
  background: rgba(34, 211, 238, 0.14);
  border-color: var(--aa-cyan, #22d3ee);
  color: var(--aa-mint, #a6ead5);
}
.wq-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.wq-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
  background: rgba(11, 18, 25, 0.8);
  border: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.2));
}
.wq-eyebrow {
  margin: 0;
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--aa-cyan, #22d3ee);
}
.wq-launch h3,
.wq-complete h3 {
  margin: 0;
  font: 700 15px/1.25 var(--aa-font-sans, sans-serif);
  color: var(--aa-text-primary, #e2edf0);
}
.wq-copy {
  margin: 0;
  font: 12px/1.45 var(--aa-font-sans, sans-serif);
  color: var(--aa-text-secondary, #92aab5);
}
.wq-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.wq-field span {
  font-size: 10px;
  color: var(--aa-text-secondary, #92aab5);
}
.wq-field input {
  width: 100%;
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid var(--aa-border-default, #334650);
  background: var(--aa-surface-inset, #070c11);
  color: var(--aa-text-primary, #e2edf0);
  font: 12px/1.3 var(--aa-font-mono, monospace);
}
.wq-mode-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}
.wq-mode-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 8px;
  text-align: left;
  border-radius: 6px;
  border: 1px solid var(--aa-border-default, #334650);
  background: rgba(12, 20, 27, 0.72);
  color: var(--aa-text-primary, #e2edf0);
  cursor: pointer;
}
.wq-mode-btn.is-selected {
  border-color: var(--aa-cyan, #22d3ee);
  background: rgba(34, 211, 238, 0.12);
}
.wq-mode-btn small {
  font: 10px/1.3 var(--aa-font-sans, sans-serif);
  color: var(--aa-text-secondary, #92aab5);
}
.wq-start-btn {
  width: 100%;
  min-height: 34px;
  font-weight: 700;
}
.wq-card__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.wq-pill {
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(34, 211, 238, 0.14);
  color: var(--aa-cyan, #22d3ee);
  font-size: 10px;
  font-weight: 600;
}
.wq-source-tag {
  font-size: 10px;
  color: var(--aa-mint, #a6ead5);
}
.wq-progress {
  margin-left: auto;
  font-size: 10px;
  color: var(--aa-text-secondary, #92aab5);
}
.wq-prompt {
  margin: 0;
  font: 600 13px/1.4 var(--aa-font-sans, sans-serif);
  color: var(--aa-text-primary, #e2edf0);
}
.wq-hint {
  margin: 0;
  padding: 6px 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  border-radius: 5px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
  font: 11px/1.35 var(--aa-font-sans, sans-serif);
}
.wq-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.wq-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  text-align: left;
  border-radius: 6px;
  border: 1px solid var(--aa-border-default, #334650);
  background: rgba(14, 24, 32, 0.85);
  color: var(--aa-text-primary, #e2edf0);
  font: 12px/1.3 var(--aa-font-sans, sans-serif);
  cursor: pointer;
}
.wq-option:hover:not(:disabled) {
  border-color: var(--aa-cyan, #22d3ee);
  background: rgba(34, 211, 238, 0.1);
}
.wq-option.is-correct {
  border-color: var(--aa-emerald, #34d399);
  background: rgba(52, 211, 153, 0.18);
  color: #d1fae5;
}
.wq-option.is-wrong {
  border-color: var(--aa-coral, #f43f5e);
  background: rgba(244, 63, 94, 0.16);
}
.wq-option__idx {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  flex: 0 0 auto;
  border-radius: 4px;
  background: rgba(148, 182, 194, 0.15);
  font: 600 10px/1 var(--aa-font-mono, monospace);
}
.wq-util-row,
.wq-actions-row,
.wq-footer-bar,
.wq-layer-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.wq-result {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.18));
}
.wq-result__headline {
  margin: 0;
  font: 700 12px/1.3 var(--aa-font-mono, monospace);
}
.wq-result__headline.is-win {
  color: var(--aa-emerald, #34d399);
}
.wq-result__headline.is-miss {
  color: var(--aa-amber, #f59e0b);
}
.wq-result__fact {
  margin: 0;
  font: 12px/1.45 var(--aa-font-sans, sans-serif);
  color: var(--aa-text-secondary, #a8c0c9);
}
.wq-rank-chip {
  margin-left: auto;
  font-size: 10px;
  color: var(--aa-mint, #a6ead5);
}
.wq-grid-dots {
  font-size: 18px;
  letter-spacing: 3px;
}
.wq-explore-head,
.wq-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.wq-section-head h4 {
  margin: 0;
  font: 600 11px/1.2 var(--aa-font-mono, monospace);
  color: var(--aa-mint, #a6ead5);
}
.wq-mode-toggle {
  display: flex;
  gap: 4px;
}
.wq-telemetry {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--aa-surface-inset, #070c11);
  font-variant-numeric: tabular-nums;
}
.wq-telemetry div {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.wq-telemetry span {
  font-size: 9px;
  color: var(--aa-text-muted, #6f8996);
}
.wq-telemetry strong {
  font-size: 11px;
  color: var(--aa-text-primary, #e2edf0);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wq-pad {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.wq-pad__row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
}
.wq-keyhelp {
  margin: 0;
  font-size: 10px;
  color: var(--aa-text-secondary, #92aab5);
}
.wq-hub-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}
.wq-hub-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 6px;
  border-radius: 5px;
  border: 1px solid var(--aa-border-default, #334650);
  background: rgba(14, 24, 32, 0.72);
  color: var(--aa-text-primary, #e2edf0);
  font: 10px/1.2 var(--aa-font-mono, monospace);
  cursor: pointer;
}
.wq-hub-btn:hover {
  border-color: var(--aa-cyan, #22d3ee);
  color: var(--aa-mint, #a6ead5);
}
.wq-lb-controls {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.wq-lb-pills,
.wq-lb-sub {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.wq-lb-sub select {
  padding: 4px 6px;
  border-radius: 5px;
  border: 1px solid var(--aa-border-default, #334650);
  background: var(--aa-surface-inset, #070c11);
  color: var(--aa-text-primary, #e2edf0);
  font: 11px/1.2 var(--aa-font-mono, monospace);
}
.wq-lb-summary {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--aa-text-secondary, #92aab5);
  padding: 4px 0;
  border-bottom: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.18));
}
.wq-lb-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.wq-lb-row {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(10, 16, 22, 0.7);
  border: 1px solid var(--aa-border-subtle, rgba(148, 182, 194, 0.14));
}
.wq-lb-row.is-me {
  border-color: var(--aa-cyan, #22d3ee);
  background: rgba(34, 211, 238, 0.11);
}
.wq-lb-rank {
  font-weight: 700;
  color: var(--aa-mint, #a6ead5);
}
.wq-lb-player,
.wq-lb-metric {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.wq-lb-player strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wq-lb-player small,
.wq-lb-metric small {
  font-size: 10px;
  color: var(--aa-text-secondary, #92aab5);
}
.wq-lb-metric {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.wq-lb-metric strong {
  color: var(--aa-cyan, #22d3ee);
}
.wq-loading {
  margin: 6px 0;
  color: var(--aa-text-secondary, #92aab5);
}
</style>
