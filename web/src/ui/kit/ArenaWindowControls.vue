<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

// Shared desktop window interaction. The host keeps ownership of its content,
// visibility and scroll region; this component only changes its geometry.
const controls = ref(null);
let cleanup;
onMounted(() => {
  const host = controls.value.closest('.ui-panel, #pp-toggles, .arena-browser');
  const header = host?.querySelector('.panel-header, .pp-header-row, .arena-windowbar');
  if (!host || !header) return;
  const win = host.ownerDocument.defaultView;
  const rail = host.matches('.ui-panel, #pp-toggles');
  const enabled = () => host.matches('.arena-browser, #data-panel, #utilities-panel, #scene-panel, #pp-toggles') && win.matchMedia('(min-width: 721px)').matches &&
    host.ownerDocument.body.matches(':has(.arena-desk):not(.cockpit-mode)');
  let gesture;
  let dx = 0, dy = 0;
  function start(event, corner = '') {
    if (!enabled() || event.button !== 0 || (!corner && event.target.closest('button, input, select, textarea, a, [role="button"]'))) return;
    const rect = host.getBoundingClientRect();
    gesture = { id: event.pointerId, target: event.currentTarget, corner, x: event.clientX, y: event.clientY, rect, dx, dy };
    event.target.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }
  function move(event) {
    if (!gesture || event.pointerId !== gesture.id) return;
    const g = gesture;
    const minTop = (parseFloat(win.getComputedStyle(host.ownerDocument.body).getPropertyValue('--arena-desk-height')) || 34) + 4;
    let left = g.rect.left, top = g.rect.top, right = g.rect.right, bottom = g.rect.bottom;
    const x = event.clientX - g.x, y = event.clientY - g.y;
    if (!g.corner) {
      left = Math.max(0, Math.min(win.innerWidth - g.rect.width, left + x));
      top = Math.max(minTop, Math.min(win.innerHeight - header.offsetHeight, top + y));
    } else {
      const minWidth = Math.min(260, win.innerWidth);
      const minHeight = Math.min(180, win.innerHeight - minTop);
      if (g.corner.includes('w')) left = Math.max(0, Math.min(right - minWidth, left + x));
      if (g.corner.includes('e')) right = Math.max(left + minWidth, Math.min(win.innerWidth, right + x));
      if (g.corner.includes('n')) top = Math.max(minTop, Math.min(bottom - minHeight, top + y));
      if (g.corner.includes('s')) bottom = Math.max(top + minHeight, Math.min(win.innerHeight, bottom + y));
      host.style.setProperty('--arena-window-width', `${right - left}px`);
      host.style.setProperty('--arena-window-height', `${bottom - top}px`);
    }
    if (rail) {
      dx = g.dx + left - g.rect.left;
      dy = g.dy + top - g.rect.top;
      host.style.left = `${dx}px`;
      host.style.top = `${dy}px`;
    } else {
      host.style.left = `${left}px`;
      host.style.top = `${top}px`;
      host.style.right = 'auto';
      host.style.bottom = 'auto';
    }
  }
  function end(event) {
    if (!gesture || event.pointerId !== gesture.id) return;
    gesture = null;
  }
  function resetGeometry() {
    gesture = null;
    dx = dy = 0;
    for (const property of ['left', 'top', 'right', 'bottom', '--arena-window-width', '--arena-window-height']) host.style.removeProperty(property);
  }
  const down = (event) => start(event);
  const cornerDown = (event) => start(event, event.target.dataset.corner);
  header.addEventListener('pointerdown', down);
  controls.value.addEventListener('pointerdown', cornerDown);
  for (const node of [header, controls.value]) {
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
    node.addEventListener('lostpointercapture', end);
  }
  const resetIfNeeded = () => { if (!enabled()) resetGeometry(); };
  win.addEventListener('resize', resetGeometry);
  const observer = new win.MutationObserver(resetIfNeeded);
  observer.observe(host.ownerDocument.body, { attributes: true, attributeFilter: ['class'] });
  const element = controls.value;
  cleanup = () => {
    observer.disconnect();
    win.removeEventListener('resize', resetGeometry);
    header.removeEventListener('pointerdown', down);
    element.removeEventListener('pointerdown', cornerDown);
    for (const node of [header, element]) {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', end);
      node.removeEventListener('pointercancel', end);
      node.removeEventListener('lostpointercapture', end);
    }
  };
});
onBeforeUnmount(() => cleanup?.());
</script>

<template>
  <div ref="controls" class="arena-window-controls" aria-hidden="true">
    <span v-for="corner in ['nw', 'ne', 'sw', 'se']" :key="corner" class="arena-window-corner" :class="`is-${corner}`" :data-corner="corner"></span>
  </div>
</template>
