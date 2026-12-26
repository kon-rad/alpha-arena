import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { useSplatsStore } from '../ui/stores/splats.js';
import { attachSplatsGlobe } from './splatsGlobe.js';

test('switching scenes, closing and unmounting release only the viewer camera hold', () => {
  const store = useSplatsStore(createPinia());
  store.items = [{ id: 'test', title: 'Test', lon: 1, lat: 2 }];
  let held = 0, suspended = false, project;
  const container = document.createElement('div');
  const renderer = {
    canvas: document.createElement('canvas'),
    camera: { controls: { suspend() { held++; return () => held--; } } },
    frame: {
      diagnostics: () => ({ suspended }),
      suspend: value => { suspended = value; },
      on(event, fn) { assert.equal(event, 'postRender'); project = fn; return () => { project = null; }; },
      requestRender() {},
    },
    query: { project: () => ({ x: 0, y: 0 }), isOccluded: () => false },
  };
  const detach = attachSplatsGlobe(renderer, container, store);
  container.querySelector('button').click();
  assert.equal(store.activeSplat.id, 'test');
  store.setGlobePaused(true);
  store.setGlobePaused(true);
  assert.equal(held, 1);
  suspended = false;
  project();
  assert.equal(suspended, true);
  store.closeViewer();
  assert.equal(held, 0);
  assert.equal(suspended, false);
  suspended = true;
  store.setGlobePaused(true);
  detach();
  assert.equal(held, 0);
  assert.equal(suspended, true);
  assert.equal(project, null);
  assert.equal(container.childElementCount, 0);
});
