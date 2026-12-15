import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinchReader } from './gestures.js';

function frame(...hands) {
  const landmarks = hands.map(([_, x]) => {
    const p = Array.from({ length: 21 }, () => ({ x, y: 0.5 }));
    p[9] = { x, y: 0.3 };
    return p;
  });
  return {
    landmarks,
    handedness: hands.map(([categoryName]) => [{ categoryName, score: 0.95 }]),
  };
}
test('pinches engage with hysteresis, reset on loss, and rebase when a second hand joins', () => {
  const read = createPinchReader();
  const right = frame(['Left', 0.3]);
  assert.equal(read(right), null);
  assert.equal(read(right), null);
  assert.equal(read(frame(['Left', 0.4])).kind, 'pan');
  assert.equal(read(frame()), null);
  const left = frame(['Right', 0.8]);
  assert.equal(read(left), null);
  assert.equal(read(left), null);
  assert.equal(read(left).kind, 'orbit');
  const both = frame(['Left', 0.2], ['Right', 0.8]);
  assert.equal(read(both).kind, 'orbit');
  assert.equal(read(both), null);
  assert.ok(read(frame(['Left', 0.1], ['Right', 0.9])).delta > 0);
  assert.equal(read(left), null);
});
