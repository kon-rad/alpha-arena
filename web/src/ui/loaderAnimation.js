import { prefersReducedMotion } from '../reducedMotion.js';

/**
 * Interactive orbital telemetry animation for #loading-screen.
 * Responds to pointer movement (parallax gyro tilt + triangulation filaments + live coords)
 * and pointer clicks (expanding cyan/mint sonar telemetry pings).
 * Automatically disposes its animation loop once #loading-screen becomes .hidden.
 */
export function initLoaderAnimation(doc = document) {
  if (typeof window === 'undefined' || !doc) return () => {};
  const screen = doc.getElementById('loading-screen');
  const canvas = doc.getElementById('loader-canvas');
  if (!screen || !canvas) return () => {};
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  const coordsEl = doc.getElementById('loader-coords');
  const reduced = prefersReducedMotion();
  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = 0;
  let disposed = false;

  const pointer = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5, active: false };
  const pings = [];
  const nodes = Array.from({ length: 42 }, (_, i) => ({
    angle: (i / 42) * Math.PI * 2,
    radius: 0.18 + ((i * 37) % 100) / 310,
    speed: (i % 2 === 0 ? 1 : -1) * (0.0012 + ((i * 19) % 10) * 0.00022),
    color: i % 9 === 0 ? '#f59e0b' : i % 3 === 0 ? '#a6ead5' : '#22d3ee',
    size: i % 7 === 0 ? 2.4 : 1.5,
  }));

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function onMove(event) {
    if (!width || !height) return;
    pointer.tx = Math.max(0, Math.min(1, event.clientX / width));
    pointer.ty = Math.max(0, Math.min(1, event.clientY / height));
    pointer.active = true;
    if (coordsEl) {
      const lat = (0.5 - pointer.ty) * 160;
      const lon = (pointer.tx - 0.5) * 360;
      const ns = lat >= 0 ? 'N' : 'S';
      const ew = lon >= 0 ? 'E' : 'W';
      coordsEl.textContent = `${Math.abs(lat).toFixed(2)}°${ns} · ${Math.abs(lon).toFixed(2)}°${ew}`;
    }
  }

  function onClick(event) {
    if (reduced) return;
    pings.push({ x: event.clientX, y: event.clientY, r: 6, alpha: 0.85 });
    if (pings.length > 8) pings.shift();
  }

  function draw(now) {
    if (disposed || screen.classList.contains('hidden')) {
      cleanup();
      return;
    }

    pointer.x += (pointer.tx - pointer.x) * 0.08;
    pointer.y += (pointer.ty - pointer.y) * 0.08;

    const cx = width * 0.5 + (pointer.x - 0.5) * 32;
    const cy = height * 0.5 + (pointer.y - 0.5) * 24;
    const baseR = Math.min(width, height) * 0.36;

    ctx.clearRect(0, 0, width, height);

    // Subtle 32px workstation blueprint grid
    ctx.strokeStyle = 'rgba(148, 182, 194, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < width; x += 32) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = 0; y < height; y += 32) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();

    // Concentric rotating orbital telemetry rings
    const t = reduced ? 0 : now * 0.00035;
    const rings = [
      { r: baseR * 0.62, dash: [24, 10, 6, 10], color: 'rgba(166, 234, 213, 0.24)', dir: 1 },
      { r: baseR * 0.86, dash: [42, 16], color: 'rgba(34, 211, 238, 0.20)', dir: -0.7 },
      { r: baseR * 1.12, dash: [4, 12], color: 'rgba(148, 182, 194, 0.16)', dir: 0.4 },
    ];
    for (const ring of rings) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * ring.dir);
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = 1.2;
      ctx.setLineDash(ring.dash);
      ctx.beginPath();
      ctx.arc(0, 0, ring.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Orbiting geospatial data nodes + pointer triangulation filaments
    const px = pointer.x * width;
    const py = pointer.y * height;
    for (const node of nodes) {
      if (!reduced) node.angle += node.speed;
      const nr = baseR * (node.radius * 2.4);
      const nx = cx + Math.cos(node.angle) * nr;
      const ny = cy + Math.sin(node.angle) * nr * 0.82;

      if (pointer.active) {
        const dist = Math.hypot(nx - px, ny - py);
        if (dist < 170) {
          ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - dist / 170) * 0.34})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(nx, ny);
          ctx.lineTo(px, py);
          ctx.stroke();
        }
      }

      ctx.fillStyle = node.color;
      ctx.beginPath();
      ctx.arc(nx, ny, node.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // Interactive click sonar pings
    for (let i = pings.length - 1; i >= 0; i--) {
      const p = pings[i];
      p.r += 3.6;
      p.alpha *= 0.94;
      if (p.alpha < 0.02) {
        pings.splice(i, 1);
        continue;
      }
      ctx.strokeStyle = `rgba(166, 234, 213, ${p.alpha})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (!reduced) rafId = window.requestAnimationFrame(draw);
  }

  const observer = new MutationObserver(() => {
    if (screen.classList.contains('hidden')) cleanup();
  });
  observer.observe(screen, { attributes: true, attributeFilter: ['class'] });

  function cleanup() {
    if (disposed) return;
    disposed = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    observer.disconnect();
    window.removeEventListener('resize', resize);
    screen.removeEventListener('pointermove', onMove);
    screen.removeEventListener('pointerdown', onClick);
  }

  resize();
  window.addEventListener('resize', resize);
  screen.addEventListener('pointermove', onMove);
  screen.addEventListener('pointerdown', onClick);
  rafId = window.requestAnimationFrame(draw);

  return cleanup;
}
