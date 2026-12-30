import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import EventStories from './views/panels/EventStories.vue';
import { usePersonalSourcesStore } from './stores/personalSources.js';
import { worldClock } from '../time/worldClock.js';
test('signed-out link restores both layers, scrubs and cleans up', async (t) => {
  const doc = {
    name: 'Test Story',
    start: 1000,
    end: 4000,
    layers: ['A', 'B'].map((name, i) => ({
      name,
      items: [{ title: name, at: 2000 + i, lat: 1, lon: 2, id: name }],
    })),
  };
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, '/api/v1/event-stories/stories/abc');
    return Response.json(doc);
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  const pinia = createPinia(),
    store = usePersonalSourcesStore(pinia);
  const app = createApp(EventStories, { storyId: 'abc' }).use(pinia);
  app.mount(root);
  t.after(() => {
    app.unmount();
    root.remove();
  });
  await new Promise((r) => setImmediate(r));
  await nextTick();
  assert.equal(store.activeSources.length, 2);
  assert.equal(worldClock.now(), 1000);
  const range = root.querySelector('input[type=range]');
  range.value = '2500';
  range.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.now(), 2500);
  assert.match(root.textContent, /Test Story/);
  root.querySelector('.transport button').click();
  assert.equal(worldClock.isPlaying(), true);
  assert.equal(worldClock.getRate(), 1);
  worldClock.seek(4500);
  assert.equal(worldClock.now(), 4000);
  assert.equal(worldClock.isPlaying(), false);
  worldClock.seek(1100);
  assert.equal(worldClock.now(), 1100);
  root.querySelector('[aria-label="Close Event Stories"]').click();
  assert.equal(store.activeSources.length, 0);
  assert.ok(worldClock.isLive());
});

test('YouTube player seeks, pauses, resumes and unmounts on rewind after consent', async (t) => {
  const doc = {
    name: 'Linked media',
    start: 1000,
    end: 18000,
    layers: [
      {
        name: 'Clips',
        items: [
          {
            title: 'Video',
            at: 2000,
            lat: 1,
            lon: 2,
            id: 'v',
            url: 'https://youtu.be/ROboUHfPUrU',
          },
        ],
      },
    ],
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(doc));
  const calls = [];
  const before = window.YT;
  window.YT = {
    Player: class {
      constructor(el, { events }) {
        calls.push('create');
        queueMicrotask(() => events.onReady());
      }
      getCurrentTime() {
        return this.time || 0;
      }
      mute() {
        calls.push('mute');
      }
      seekTo(at) {
        this.time = at;
        calls.push(at);
      }
      pauseVideo() {
        calls.push('pause');
      }
      playVideo() {
        calls.push('play');
      }
      destroy() {
        calls.push('destroy');
      }
    },
  };
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp(EventStories, { storyId: 'video' }).use(createPinia());
  app.mount(root);
  t.after(() => {
    app.unmount();
    root.remove();
    window.YT = before;
  });
  const settle = async () => {
    await new Promise((r) => setImmediate(r));
    await nextTick();
  };
  await settle();
  worldClock.seek(5000);
  await settle();
  assert.deepEqual(calls, []);
  root.querySelector('input[type=checkbox]').click();
  await settle();
  assert.deepEqual(calls, ['create', 'mute', 3, 'pause']);
  root.querySelector('.transport button').click();
  await settle();
  assert.equal(calls.at(-1), 'play');
  worldClock.pause();
  await settle();
  assert.equal(calls.at(-1), 'pause');
  worldClock.seek(1000);
  await settle();
  assert.equal(calls.at(-1), 'destroy');
});
