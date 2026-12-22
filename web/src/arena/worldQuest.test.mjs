import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { stepExplorerPose } from './worldQuestExplorer.js';
import {
  buildShareText,
  calculateQuestionPoints,
  compassBearing,
  createWorldQuestEngine,
  formatDuration,
} from './worldQuestEngine.js';
import ArenaBrowser from '../ui/views/panels/ArenaBrowser.vue';
import { useGlobeActionsStore } from '../ui/stores/globeActions.js';

const settle = async () => {
  await nextTick();
  await new Promise((resolve) => setImmediate(resolve));
  await nextTick();
};

test('stepExplorerPose supports Walk terrain hugging, Space takeoff to Fly, and altitude-adaptive Fly speed', () => {
  const startPose = {
    lon: 139.65,
    lat: 35.67,
    height: 45,
    heading: 0,
    pitch: -0.14,
  };

  // Walking north moves latitude positive and tracks distance
  const walked = stepExplorerPose(
    startPose,
    { forward: true },
    0.05,
    { mode: 'walk', groundHeightM: 10 },
  );
  assert.equal(walked.mode, 'walk');
  assert.ok(walked.pose.lat > startPose.lat);
  assert.ok(walked.movedKm > 0);
  assert.ok(walked.pose.height >= 32 && walked.pose.height <= 105);

  // Pressing Space/up while walking lifts cleanly into Fly mode
  const takeoff = stepExplorerPose(
    walked.pose,
    { up: true },
    0.05,
    { mode: 'walk', groundHeightM: 10 },
  );
  assert.equal(takeoff.mode, 'fly');
  assert.ok(takeoff.pose.height > walked.pose.height);

  // Flying high with boost scales speed much faster than low-altitude cruise
  const lowFly = stepExplorerPose(
    { ...startPose, height: 150 },
    { forward: true },
    0.05,
    { mode: 'fly', groundHeightM: 0 },
  );
  const highBoostFly = stepExplorerPose(
    { ...startPose, height: 10_000 },
    { forward: true, boost: true },
    0.05,
    { mode: 'fly', groundHeightM: 0 },
  );
  assert.ok(highBoostFly.speedMps > lowFly.speedMps * 10);
});

test('scoring, compass bearing, duration formatting, and viral share card work deterministically', () => {
  assert.equal(calculateQuestionPoints({ correct: false }), 0);
  const fastNoHint = calculateQuestionPoints({
    correct: true,
    elapsedSec: 3,
    streak: 5,
    usedHint: false,
  });
  const slowWithHint = calculateQuestionPoints({
    correct: true,
    elapsedSec: 25,
    streak: 1,
    usedHint: true,
  });
  assert.ok(fastNoHint > slowWithHint * 3);

  const bearing = compassBearing({ lat: 0, lon: 0 }, { lat: 0, lon: 10 });
  assert.equal(bearing.cardinal, 'East');
  assert.equal(formatDuration(3665), '1h 01m');
  assert.equal(formatDuration(125), '2m 05s');

  const share = buildShareText({
    mode: 'daily',
    dailyDate: '2026-12-22',
    score: 1450,
    bestStreak: 4,
    durationSec: 215,
    citiesVisited: 5,
    history: [
      { correct: true, usedHint: false },
      { correct: true, usedHint: true },
      { correct: false, usedHint: false },
    ],
  });
  assert.match(share, /Daily 2026-12-22/);
  assert.match(share, /🟢🟡⚪/);
  assert.match(share, /alphaarena\.store\/play/);
});

test('worldQuestEngine produces deterministic Daily quests and Live Earth Pulse quests', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('/api/v1/globe/snapshot')) {
      return Response.json({
        items: [
          {
            id: 'eq-1',
            title: 'Near Tokyo, Japan',
            latitude: 35.7,
            longitude: 139.7,
            magnitude: 4.8,
          },
        ],
      });
    }
    return new Response('', { status: 404 });
  };

  const engineA = createWorldQuestEngine({
    fetchImpl: mockFetch,
    loadWikidataCities: async () => ({ rows: [] }),
  });
  const engineB = createWorldQuestEngine({
    fetchImpl: mockFetch,
    loadWikidataCities: async () => ({ rows: [] }),
  });

  const dailyA = await engineA.nextQuestion({
    mode: 'daily',
    dailyDate: '2026-12-22',
    questionIndex: 0,
  });
  const dailyB = await engineB.nextQuestion({
    mode: 'daily',
    dailyDate: '2026-12-22',
    questionIndex: 0,
  });
  assert.equal(dailyA.prompt, dailyB.prompt);
  assert.deepEqual(dailyA.options, dailyB.options);

  const liveQ = await engineA.nextQuestion({
    mode: 'endless',
    questionIndex: 3,
  });
  assert.equal(liveQ.source, 'live-data');
  assert.equal(liveQ.layers[0].id, 'earthquakes');
  assert.ok(liveQ.options.some((o) => o.includes('Tokyo')));
});

test('ArenaBrowser mounts World Quest at /play, runs instant play, submits score, and shows Longest Play leaderboard', async (t) => {
  const submitted = [];
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/api/v1/auth/session')) {
      return Response.json({ authenticated: false });
    }
    if (u.includes('/api/v1/game/runs') && opts.method === 'POST') {
      const payload = JSON.parse(opts.body);
      submitted.push(payload);
      return Response.json({
        ok: true,
        run: payload,
        ranks: { score: 1, duration: 1 },
      });
    }
    if (u.includes('/api/v1/game/leaderboard')) {
      return Response.json({
        sort: 'duration',
        items: [
          {
            rank: 1,
            runId: 'wq_legend',
            handle: 'MarathonPilot',
            score: 2100,
            durationSec: 3600,
            bestStreak: 8,
            citiesVisited: 15,
            lastCity: 'Tokyo',
          },
        ],
        stats: {
          totalRuns: 1,
          topScore: 2100,
          longestPlaySec: 3600,
          topStreak: 8,
        },
      });
    }
    return Response.json({ items: [] });
  });

  history.replaceState(null, '', '/play');
  const host = document.createElement('div');
  document.body.append(host);
  const pinia = createPinia();
  let teleported = 0;
  let explorerStarted = 0;
  useGlobeActionsStore(pinia).connect({
    worldQuestStart: () => {
      explorerStarted += 1;
      return { active: true, mode: 'fly' };
    },
    worldQuestStop: () => {},
    worldQuestTeleport: () => {
      teleported += 1;
      return true;
    },
    worldQuestResetDistance: () => {},
  });

  const app = createApp(ArenaBrowser).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
    localStorage.clear();
  });
  await settle();

  assert.match(host.textContent, /World Quest/);
  assert.match(host.textContent, /Instant Play/);

  const playBtn = [...host.querySelectorAll('button')].find((b) =>
    b.textContent.includes('Instant Play'),
  );
  playBtn.click();
  await settle();
  await settle();

  assert.equal(explorerStarted, 1);
  assert.ok(teleported >= 1);
  const optionBtns = [...host.querySelectorAll('.wq-option')];
  assert.ok(optionBtns.length >= 2);
  optionBtns[0].click();
  await settle();

  assert.equal(submitted.length, 1);

  const lbTab = [...host.querySelectorAll('[role="tab"]')].find((b) =>
    b.textContent.includes('Leaderboard'),
  );
  lbTab.click();
  await settle();
  assert.match(host.textContent, /MarathonPilot/);
  assert.match(host.textContent, /Longest Play/);
});
