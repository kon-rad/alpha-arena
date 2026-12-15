// Mirrored preview coordinates. Two accepted frames engage or release a pinch.
// Reset the drag baseline whenever a hand is lost or the mode changes.
export function createPinchReader() {
  const tracks = new Map();
  let previous = null;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  return function update(result, aspect = 1) {
    const seen = new Set(),
      held = [];
    for (const [i, points] of (result.landmarks || []).entries()) {
      const label = result.handedness[i]?.[0];
      if (!points[9] || !label || label.score < 0.65) continue;
      // The model expects selfie-mirrored input. The video pixels are unmirrored.
      const hand = label.categoryName === 'Left' ? 'right' : 'left';
      if (seen.has(hand)) continue;
      seen.add(hand);
      const metric = (n) => ({ x: points[n].x * aspect, y: points[n].y });
      const ratio =
        dist(metric(4), metric(8)) /
        Math.max(0.0001, dist(metric(0), metric(9)));
      const t = tracks.get(hand) || { closed: false, streak: 0 };
      t.streak = (t.closed ? ratio > 0.42 : ratio < 0.28) ? t.streak + 1 : 0;
      if (t.streak >= 2) {
        t.closed = !t.closed;
        t.streak = 0;
      }
      const x = 1 - (points[4].x + points[8].x) / 2,
        y = (points[4].y + points[8].y) / 2;
      t.x = t.x == null ? x : t.x + 0.6 * (x - t.x);
      t.y = t.y == null ? y : t.y + 0.6 * (y - t.y);
      tracks.set(hand, t);
      if (t.closed) held.push({ hand, x: t.x, y: t.y });
    }
    for (const side of tracks.keys()) if (!seen.has(side)) tracks.delete(side);
    if (!held.length) {
      previous = null;
      return null;
    }
    const [a, b] = held;
    const sample = b
      ? {
          kind: 'zoom',
          span: Math.max(0.025, Math.hypot((a.x - b.x) * aspect, a.y - b.y)),
        }
      : { kind: a.hand === 'right' ? 'pan' : 'orbit', x: a.x, y: a.y };
    const last = previous;
    previous = sample;
    if (last?.kind !== sample.kind) return null;
    if (b) return { kind: 'zoom', delta: Math.log(sample.span / last.span) };
    return { kind: sample.kind, dx: sample.x - last.x, dy: sample.y - last.y };
  };
}
