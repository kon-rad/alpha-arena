import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  createWorldQuestHandler,
  validateQuestionPayload,
} from './worldQuest.js';

async function invoke(handler, { method = 'GET', path, body = null }) {
  const raw = body ? Buffer.from(JSON.stringify(body)) : null;
  const req = Readable.from(raw ? [raw] : []);
  req.method = method;
  req.url = '/api/v1/' + path;
  req.headers = raw ? { 'content-type': 'application/json' } : {};
  const headers = {};
  const res = {
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
  };
  let status = 0;
  let data = null;
  const handled = await handler(req, res, path.split('?')[0], (s, d) => {
    status = s;
    data = d;
  });
  return { handled, status, data, headers };
}

test('leaderboard stores runs, sorts by score / longest play / streak, and updates monotonically', async (t) => {
  const handler = createWorldQuestHandler({
    databaseUrl: '',
    sqlitePath: ':memory:',
    env: {},
  });
  t.after(() => handler.close());

  const r1 = await invoke(handler, {
    method: 'POST',
    path: 'game/runs',
    body: {
      runId: 'wq_alpha_001',
      handle: 'AtlasAce',
      mode: 'endless',
      score: 1200,
      durationSec: 420,
      bestStreak: 6,
      correctCount: 8,
      answeredCount: 9,
      citiesVisited: 7,
      distanceKm: 45.2,
      lastCity: 'Tokyo',
    },
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.ok, true);
  assert.equal(r1.data.run.score, 1200);
  assert.equal(r1.data.ranks.score, 1);

  const r2 = await invoke(handler, {
    method: 'POST',
    path: 'game/runs',
    body: {
      runId: 'wq_marathon_002',
      handle: 'GlobeWalker',
      mode: 'endless',
      score: 650,
      durationSec: 1850,
      bestStreak: 3,
      correctCount: 5,
      answeredCount: 6,
      citiesVisited: 14,
      distanceKm: 190.5,
      lastCity: 'Tallinn',
    },
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.data.ranks.score, 2);
  assert.equal(r2.data.ranks.duration, 1);

  const r3 = await invoke(handler, {
    method: 'POST',
    path: 'game/runs',
    body: {
      runId: 'wq_daily_003',
      handle: 'DailySprinter',
      mode: 'daily',
      dailyDate: '2026-12-22',
      score: 900,
      durationSec: 110,
      bestStreak: 5,
      correctCount: 5,
      answeredCount: 5,
      citiesVisited: 5,
      distanceKm: 12.0,
      lastCity: 'Paris',
    },
  });
  assert.equal(r3.status, 200);

  // Monotonic update: lower score cannot regress saved run, higher duration applies
  const r1Update = await invoke(handler, {
    method: 'POST',
    path: 'game/runs',
    body: {
      runId: 'wq_alpha_001',
      handle: 'AtlasAce',
      mode: 'endless',
      score: 400,
      durationSec: 900,
      bestStreak: 2,
      correctCount: 8,
      answeredCount: 9,
      citiesVisited: 9,
      distanceKm: 80,
    },
  });
  assert.equal(r1Update.data.run.score, 1200);
  assert.equal(r1Update.data.run.durationSec, 900);
  assert.equal(r1Update.data.run.bestStreak, 6);

  // Sort by top score
  const byScore = await invoke(handler, {
    path: 'game/leaderboard?sort=score&mode=all',
  });
  assert.equal(byScore.status, 200);
  assert.deepEqual(
    byScore.data.items.map((i) => i.handle),
    ['AtlasAce', 'DailySprinter', 'GlobeWalker'],
  );
  assert.equal(byScore.data.stats.totalRuns, 3);
  assert.equal(byScore.data.stats.longestPlaySec, 1850);

  // Sort by longest play
  const byDuration = await invoke(handler, {
    path: 'game/leaderboard?sort=duration&mode=all',
  });
  assert.deepEqual(
    byDuration.data.items.map((i) => i.handle),
    ['GlobeWalker', 'AtlasAce', 'DailySprinter'],
  );

  // Filter by daily date
  const byDaily = await invoke(handler, {
    path: 'game/leaderboard?sort=score&mode=daily&dailyDate=2026-12-22',
  });
  assert.equal(byDaily.data.items.length, 1);
  assert.equal(byDaily.data.items[0].handle, 'DailySprinter');
});

test('game/runs clamps implausible spoofed scores', async (t) => {
  const handler = createWorldQuestHandler({
    databaseUrl: '',
    sqlitePath: ':memory:',
    env: {},
  });
  t.after(() => handler.close());

  const res = await invoke(handler, {
    method: 'POST',
    path: 'game/runs',
    body: {
      runId: 'wq_spoof_001',
      handle: 'Cheater',
      score: 999_999_999,
      correctCount: 1,
      answeredCount: 1,
      citiesVisited: 1,
      distanceKm: 0,
    },
  });
  assert.equal(res.status, 200);
  assert.ok(res.data.run.score <= 850);
});

test('game/question falls back to procedural without LLM and parses valid LLM output when configured', async (t) => {
  const noLlm = createWorldQuestHandler({
    databaseUrl: '',
    sqlitePath: ':memory:',
    env: {},
  });
  t.after(() => noLlm.close());

  const fallback = await invoke(noLlm, {
    method: 'POST',
    path: 'game/question',
    body: { city: 'Tokyo', country: 'Japan', lat: 35.67, lon: 139.65 },
  });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.data.source, 'procedural');
  assert.equal(fallback.data.question, null);

  const withLlm = createWorldQuestHandler({
    databaseUrl: '',
    sqlitePath: ':memory:',
    env: {
      ARENA_LLM_BASE_URL: 'https://llm.example.test/v1',
      ARENA_LLM_MODEL: 'test-model',
      ARENA_LLM_API_KEY: 'test-key',
    },
    fetchImpl: async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                prompt: 'Which iconic bay borders Tokyo to the south?',
                options: ['Tokyo Bay', 'Osaka Bay', 'Ise Bay', 'Suruga Bay'],
                correctIndex: 0,
                hint: 'It shares the capital’s name.',
                fact: 'Tokyo Bay connects the Kanto region to the Pacific Ocean.',
                category: 'Coastal Geography',
              }),
            },
          },
        ],
      }),
  });
  t.after(() => withLlm.close());

  const aiRes = await invoke(withLlm, {
    method: 'POST',
    path: 'game/question',
    body: { city: 'Tokyo', country: 'Japan', lat: 35.67, lon: 139.65 },
  });
  assert.equal(aiRes.status, 200);
  assert.equal(aiRes.data.source, 'ai');
  assert.equal(aiRes.data.question.correctIndex, 0);
  assert.equal(aiRes.data.question.options[0], 'Tokyo Bay');
});

test('validateQuestionPayload rejects malformed or duplicate options', () => {
  assert.equal(validateQuestionPayload(null), null);
  assert.equal(
    validateQuestionPayload({
      prompt: 'Too short?',
      options: ['A', 'B', 'C', 'D'],
      correctIndex: 0,
      fact: 'Valid fact text here.',
    }),
    null,
  );
  assert.equal(
    validateQuestionPayload({
      prompt: 'Which river runs through Paris, France?',
      options: ['Seine', 'seine', 'Thames', 'Rhine'],
      correctIndex: 0,
      fact: 'The Seine flows through central Paris.',
    }),
    null,
  );
});
