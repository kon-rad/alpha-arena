import { fromDegrees, toLonLatH } from "../geo/ellipsoid.js";

/**
 * Draw a distinct AlphaArena 3D Gaussian Splat pin onto an offscreen canvas.
 * Shows an optional preview thumbnail or an isometric 3D Gaussian orb emblem,
 * plus a crisp "3D" badge and pointer notch.
 */
function buildSplatPinCanvas(img, { accent = '#31d3df', isLocal = false } = {}) {
  const size = 50;
  const pad = 4;
  const w = size + pad * 2;
  const h = size + pad * 2 + 9;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const r = 8;
  // Shadow + dark Arena frame with pointer notch
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.62)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 2;

  ctx.beginPath();
  ctx.moveTo(pad + r, pad);
  ctx.lineTo(pad + size - r, pad);
  ctx.quadraticCurveTo(pad + size, pad, pad + size, pad + r);
  ctx.lineTo(pad + size, pad + size - r);
  ctx.quadraticCurveTo(pad + size, pad + size, pad + size - r, pad + size);
  ctx.lineTo(w / 2 + 6, pad + size);
  ctx.lineTo(w / 2, h - 2);
  ctx.lineTo(w / 2 - 6, pad + size);
  ctx.lineTo(pad + r, pad + size);
  ctx.quadraticCurveTo(pad, pad + size, pad, pad + size - r);
  ctx.lineTo(pad, pad + r);
  ctx.quadraticCurveTo(pad, pad, pad + r, pad);
  ctx.closePath();
  ctx.fillStyle = '#081118';
  ctx.fill();
  ctx.restore();

  // Inner viewport
  const inset = pad + 2;
  const inner = size - 4;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect?.(inset, inset, inner, inner, 6);
  if (!ctx.roundRect) ctx.rect(inset, inset, inner, inner);
  ctx.clip();

  if (img) {
    const iw = img.naturalWidth || img.width || inner;
    const ih = img.naturalHeight || img.height || inner;
    const side = Math.min(iw, ih);
    const sx = (iw - side) / 2;
    const sy = (ih - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, inset, inset, inner, inner);
  } else {
    // Rich dark radial backdrop + glowing Gaussian splat cloud emblem
    const cx = w / 2;
    const cy = pad + size / 2;
    const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, inner * 0.6);
    grad.addColorStop(0, isLocal ? '#203c38' : '#163544');
    grad.addColorStop(1, '#081119');
    ctx.fillStyle = grad;
    ctx.fillRect(inset, inset, inner, inner);

    // Soft overlapping colored Gaussian lobes
    const blobs = [
      [-6, -4, 11, 7, -0.4, isLocal ? 'rgba(166, 234, 213, 0.55)' : 'rgba(49, 211, 223, 0.55)'],
      [6, 3, 10, 6, 0.5, 'rgba(119, 121, 189, 0.62)'],
      [0, -1, 7, 7, 0, 'rgba(220, 245, 248, 0.72)'],
      [5, -7, 5, 4, 0.2, 'rgba(255, 188, 92, 0.58)'],
    ];
    for (const [dx, dy, rx, ry, rot, color] of blobs) {
      ctx.save();
      ctx.translate(cx + dx, cy + dy);
      ctx.rotate(rot);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Crisp wireframe cube outline over the Gaussian cloud
    ctx.strokeStyle = 'rgba(218, 244, 247, 0.72)';
    ctx.lineWidth = 1.25;
    const hexR = 12;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      const px = cx + Math.cos(a) * hexR;
      const py = cy + Math.sin(a) * hexR;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  }

  // Top-right "3D" pill badge
  const badgeW = 20;
  const badgeH = 12;
  const bx = inset + inner - badgeW - 2;
  const by = inset + 2;
  ctx.fillStyle = 'rgba(5, 11, 16, 0.86)';
  ctx.beginPath();
  ctx.roundRect?.(bx, by, badgeW, badgeH, 3);
  if (!ctx.roundRect) ctx.rect(bx, by, badgeW, badgeH);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = accent;
  ctx.font = 'bold 8px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('3D', bx + badgeW / 2, by + badgeH / 2 + 0.5);

  ctx.restore();

  // Outer accent border
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect?.(pad + 1, pad + 1, size - 2, size - 2, 7);
  if (!ctx.roundRect) ctx.rect(pad + 1, pad + 1, size - 2, size - 2);
  ctx.stroke();

  return canvas;
}

// The scene host is opaque. Use the same projection and horizon checks as wind markers.
export function attachSplatsGlobe(renderer, container, store) {
  const { canvas, query, frame, camera } = renderer;
  if (!canvas || !query || !frame || !container) return () => {};
  const pins = new Map();
  let releaseControls = null;
  let wasSuspended = false;
  const pause = (paused) => {
    if (paused === Boolean(releaseControls)) return;
    if (paused) {
      wasSuspended = frame.diagnostics().suspended;
      releaseControls = camera.controls.suspend('splat-viewer');
      frame.suspend(true);
    } else {
      releaseControls();
      releaseControls = null;
      frame.suspend(wasSuspended || Boolean(document.hidden));
      frame.requestRender('splat closed');
    }
  };
  function coords(x, y) {
    const point = query.pickEllipsoid(x, y);
    return point && toLonLatH(point);
  }
  store.registerGlobeBridge({
    flyTo: (lon, lat, height) => camera.flyTo({ lon, lat, height }, { durationS: 1.1 }),
    getCameraCenter: () => coords(canvas.clientWidth / 2, canvas.clientHeight / 2),
    setGlobePaused: pause,
  });
  function project() {
    // Startup and tab visibility can resume the loop while the dialog is open.
    if (releaseControls) {
      frame.suspend(true);
      return;
    }
    if (!pins.size) return;
    const rect = canvas.getBoundingClientRect();
    const parent = container.getBoundingClientRect();
    for (const { button, position } of pins.values()) {
      const p = query.project(position);
      button.hidden = !p || p.x < 0 || p.y < 0 || p.x > rect.width ||
        p.y > rect.height || query.isOccluded(position);
      if (!button.hidden) button.style.transform =
        `translate(${p.x + rect.left - parent.left}px,${p.y + rect.top - parent.top}px) translate(-50%,-100%)`;
    }
  }
  function sync() {
    const items = store.layerEnabled ? store.allItems : [];
    const ids = new Set(items.map(item => item.id));
    for (const [id, pin] of pins) {
      if (ids.has(id)) continue;
      pin.button.remove();
      pins.delete(id);
    }
    for (const item of items) {
      const { id, title, lon, lat, altM, thumbUrl, isLocal } = item;
      let pin = pins.get(id);
      if (!pin) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'aa-splat-pin';
        button.style.cssText = 'position:absolute;top:0;left:0;background:none;border:0;padding:0;cursor:pointer;z-index:1';
        button.onclick = () => store.openSplat(id);
        container.append(button);
        pin = { button };
        pins.set(id, pin);
      }
      pin.position = fromDegrees(lon, lat, altM || 0);
      pin.button.title = title;
      pin.button.setAttribute('aria-label', 'Open 3D splat: ' + title);
      pin.button.disabled = store.pickingLocation;
      if (pin.button.firstChild && pin.thumb === thumbUrl) continue;
      pin.thumb = thumbUrl;
      const draw = img => pin.button.replaceChildren(buildSplatPinCanvas(img, {
        accent: isLocal ? '#a6ead5' : '#31d3df', isLocal,
      }));
      draw(null);
      if (thumbUrl) {
        const image = new Image();
        image.onload = () => { if (pin.thumb === thumbUrl) draw(image); };
        image.src = thumbUrl;
      }
    }
    project();
  }
  function pick(event) {
    if (!store.pickingLocation) return;
    const rect = canvas.getBoundingClientRect();
    const point = coords(event.clientX - rect.left, event.clientY - rect.top);
    if (point) {
      event.stopImmediatePropagation();
      store.completeLocationPick(point);
    }
  }
  canvas.addEventListener('click', pick, true);
  const off = frame.on('postRender', project);
  const unsubscribe = store.$subscribe(sync);
  sync();
  if (!store.loading && !store.items.length) store.load();
  return () => {
    pause(false);
    unsubscribe();
    off();
    canvas.removeEventListener('click', pick, true);
    store.registerGlobeBridge(null);
    for (const { button } of pins.values()) button.remove();
    pins.clear();
  };
}
