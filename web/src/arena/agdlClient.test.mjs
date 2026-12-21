import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PLAYER_CONFIG,
  findAdjacentMark,
  isItemVisibleAtTime,
  mergePlayerConfig,
  resolveApiUrl,
} from './agdlClient.js';

test('mergePlayerConfig merges manifest defaults and user overrides safely', () => {
  const cfg = mergePlayerConfig(
    { renderStyle: 'dot', pinSize: 'lg', cameraPriority: 25 },
    { pinSize: 'sm', cameraAltitudeM: 50, accentColor: 'not-a-color' },
  );
  assert.equal(cfg.renderStyle, 'dot');
  assert.equal(cfg.pinSize, 'sm');
  assert.equal(cfg.cameraPriority, 25);
  assert.equal(cfg.cameraAltitudeM, 250); // clamped minimum
  assert.equal(cfg.accentColor, DEFAULT_PLAYER_CONFIG.accentColor);
});

test('isItemVisibleAtTime supports stay, window, fade, and backward scrubbing', () => {
  const item = { id: '1', timestampMs: 1000 };

  // Before timestamp -> hidden in all modes
  assert.equal(isItemVisibleAtTime(item, 999, { persistence: 'stay' }).visible, false);

  // Stay mode -> remains visible indefinitely after timestamp
  const stay = isItemVisibleAtTime(item, 999_999_999, { persistence: 'stay' });
  assert.equal(stay.visible, true);
  assert.equal(stay.opacity, 1);

  // Window mode -> visible inside window, hidden after
  const winIn = isItemVisibleAtTime(item, 1500, { persistence: 'window', windowDurationMs: 1000 });
  const winOut = isItemVisibleAtTime(item, 2500, { persistence: 'window', windowDurationMs: 1000 });
  assert.equal(winIn.visible, true);
  assert.equal(winOut.visible, false);

  // Fade mode -> opacity decreases linearly
  const fadeMid = isItemVisibleAtTime(item, 1500, { persistence: 'fade', windowDurationMs: 1000 });
  assert.equal(fadeMid.visible, true);
  assert.ok(fadeMid.opacity > 0.45 && fadeMid.opacity < 0.55);
});

test('resolveApiUrl joins relative and absolute URLs cleanly', () => {
  assert.equal(resolveApiUrl('http://127.0.0.1:8787/', '/v1/manifest.json'), 'http://127.0.0.1:8787/v1/manifest.json');
  assert.equal(resolveApiUrl('http://127.0.0.1:8787', 'https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
});

test('findAdjacentMark steps forward and backward cleanly', () => {
  const marks = [100, 200, 300];
  assert.equal(findAdjacentMark(marks, 150, 1), 200);
  assert.equal(findAdjacentMark(marks, 200, 1), 300);
  assert.equal(findAdjacentMark(marks, 250, -1), 200);
  assert.equal(findAdjacentMark(marks, 100, -1), 100);
});
