import {
  add,
  sub,
  scale,
  rotate,
  normalize,
  distance,
  toLonLatH,
  fromDegrees,
  clamp,
  wrapLongitude,
} from '../geo/index.js';
import { cameraOf, canvasOf, findQuery } from '../render/rendererOf.js';

function centerPoint(viewer) {
  const canvas = canvasOf(viewer),
    query = findQuery(viewer);
  if (!canvas?.clientWidth || !query) return null;
  const x = canvas.clientWidth / 2,
    y = canvas.clientHeight / 2,
    ray = query.pickRay(x, y);
  return (ray && query.pickGlobe(ray)) || query.pickEllipsoid(x, y);
}

export function analystContext(viewer, layers, card) {
  const pose = cameraOf(viewer)?.pose();
  const point = centerPoint(viewer);
  const center = point && toLonLatH(point);
  return {
    viewportCenter: center ? [center.lat, center.lon] : null,
    zoomAltitudeKm: Number.isFinite(pose?.height) ? pose.height / 1000 : null,
    activeLayers: layers
      .filter((l) => l.enabled)
      .map((l) => l.id)
      .slice(0, 64),
    selectedEntity: card
      ? {
          title: String(card.title || card.name || '').slice(0, 160),
          source: String(card.layerId || '').slice(0, 70),
          id: String(card.identity?.id || '').slice(0, 100),
        }
      : null,
    observedAt: new Date().toISOString(),
  };
}

export function moveGlobe(viewer, gesture) {
  const camera = cameraOf(viewer),
    pose = camera?.pose();
  if (!pose || !pose.frameIsIdentity) return;
  const { lon, lat, height, heading, pitch, roll } = pose;
  if (gesture.kind === 'pan') {
    const sensitivity = clamp(height / 65000, 0.001, 140);
    const dx = clamp(gesture.dx, -0.2, 0.2) * sensitivity,
      dy = clamp(gesture.dy, -0.2, 0.2) * sensitivity;
    camera.setView({
      destination: fromDegrees(
        wrapLongitude(
          lon -
            (dx * Math.cos(heading) - dy * Math.sin(heading)) /
              Math.max(0.15, Math.cos((lat * Math.PI) / 180)),
        ),
        clamp(
          lat + dy * Math.cos(heading) + dx * Math.sin(heading),
          -89.95,
          89.95,
        ),
        height,
      ),
      orientation: { heading, pitch, roll },
    });
    return;
  }
  const pivot = centerPoint(viewer);
  if (!pivot) return;
  const offset = sub(pose.position, pivot);
  const yaw = clamp(gesture.dx || 0, -0.2, 0.2) * 3,
    tilt = clamp(gesture.dy || 0, -0.2, 0.2) * 2;
  const turn = (v) =>
    rotate(rotate(v, pose.right, tilt), normalize(pivot), yaw);
  const zoom = gesture.kind === 'zoom';
  const next = zoom
    ? scale(offset, Math.exp(-clamp(gesture.delta, -0.25, 0.25)))
    : turn(offset);
  const eye = add(pivot, next),
    altitude = toLonLatH(eye)?.height;
  if (!(altitude > 5 && altitude < 65000000) || distance(eye, pivot) < 10)
    return;
  camera.setView({
    destination: eye,
    orientation: {
      direction: zoom ? pose.direction : turn(pose.direction),
      up: zoom ? pose.up : turn(pose.up),
    },
  });
}
