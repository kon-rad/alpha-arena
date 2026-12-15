<script setup>
import { computed } from 'vue';

/**
 * AlphaArena custom inline SVG icon system.
 * 24x24 geometric grid, stroke="currentColor", stroke-width="1.6",
 * square architectural linecaps matching the 90s Workstation x Palantir style guide.
 * Replaces all legacy emoji glyphs across Data Layers and HUD controls.
 */
const ICON_PATHS = Object.freeze({
  flights: '<path d="M12 3v18M4 13l8-4 8 4M9 20l3-2 3 2"/>',
  military: '<polygon points="12,3 20,19 12,15 4,19"/>',
  'local-adsb': '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13"/>',
  traffic: '<rect x="4" y="7" width="16" height="9"/><path d="M6 7l2-3h8l2 3M6 16v3M18 16v3M7 12h2M15 12h2"/>',
  transit: '<rect x="5" y="4" width="14" height="14"/><path d="M5 11h14M8 18v2M16 18v2M8 14h2M14 14h2"/>',
  rail: '<rect x="6" y="3" width="12" height="13"/><path d="M6 10h12M9 16l-3 5M15 16l3 5M7 19h10"/>',
  bikeshare: '<circle cx="6.5" cy="16.5" r="3.5"/><circle cx="17.5" cy="16.5" r="3.5"/><path d="M6.5 16.5L10 9h4l3.5 7.5M10 9l-2-3h3"/>',
  'gnss-integrity': '<circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M9 9l6 6M15 9l-6 6"/>',
  'ais-live-vessels': '<path d="M3 16l9 4 9-4-2-6H5l-2 6zM8 10V5h8v5"/>',
  'sea-marks': '<path d="M12 4v14M7 18h10M12 4l6 3-6 3"/>',
  shipwrecks: '<circle cx="12" cy="6" r="2"/><path d="M12 8v12M7 13h10M5 17a7 7 0 0 0 14 0"/>',
  satellites: '<rect x="9" y="9" width="6" height="6"/><path d="M3 7l4 4M17 13l4 4M15 9l4-4M5 19l4-4M2 5l4-2 2 4-4 2zM16 17l4-2 2 4-4 2z"/>',
  'rocket-launches': '<path d="M12 3c3 3 4 7 4 11H8c0-4 1-8 4-11zM8 14l-3 3v2h4M16 14l3 3v2h-4M12 18v3"/>',
  'recent-imagery': '<rect x="3" y="4" width="18" height="16"/><path d="M3 15l5-5 4 4 3-3 6 5"/><circle cx="9" cy="8.5" r="1.5"/>',
  wind: '<path d="M3 8h11a2.5 2.5 0 1 0-2.5-2.5M3 12h15a2.5 2.5 0 1 1-2.5 2.5M3 16h8"/>',
  'weather-radar': '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6-6"/>',
  'weather-satellite': '<path d="M6 17h11a4 4 0 0 0 .5-7.9A5.5 5.5 0 0 0 7 7.5 4 4 0 0 0 6 17z"/>',
  'weather-lightning': '<polygon points="13,3 5,13 11,13 10,21 19,10 13,10"/>',
  'weather-cyclones': '<circle cx="12" cy="12" r="3"/><path d="M12 3a9 9 0 0 1 8 5M12 21a9 9 0 0 1-8-5M3 12a9 9 0 0 1 5-8M21 12a9 9 0 0 1-5 8"/>',
  earthquakes: '<polyline points="2,12 6,12 8.5,5 12,19 15.5,9 18,12 22,12"/>',
  'local-firms': '<path d="M12 3c3 4 6 6.5 6 11a6 6 0 1 1-12 0c0-2.5 1-4.5 2.5-6.5.5 2 1.5 2.5 2.5 2.5 0-2.5 0-5 1-7z"/>',
  'fire-perimeters': '<polygon points="12,3 20,8 18,19 6,20 4,9"/><circle cx="12" cy="12" r="2.5"/>',
  news: '<rect x="3" y="4" width="18" height="16"/><path d="M7 8h10M7 12h6M7 16h8"/>',
  's2-ghostmaps': '<polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5"/><path d="M12 3v18M4 7.5l16 9M20 7.5l-16 9"/>',
  'street-level': '<rect x="3" y="6" width="18" height="13"/><circle cx="12" cy="12.5" r="3.5"/><path d="M8 6l1.5-2h5L16 6"/>',
  'alpr-cameras': '<rect x="3" y="7" width="18" height="10"/><path d="M7 12h10M7 10v4M17 10v4"/>',
  'military-installations': '<polygon points="12,3 21,9 18,20 6,20 3,9"/><circle cx="12" cy="12" r="2"/>',
  'drone-airspace': '<circle cx="12" cy="12" r="8"/><path d="M6.3 6.3l11.4 11.4M12 4v3M12 17v3"/>',
  'local-datacenters': '<rect x="4" y="4" width="16" height="5"/><rect x="4" y="10" width="16" height="5"/><rect x="4" y="16" width="16" height="4"/>',
  'local-dams': '<path d="M3 6h18v12H3zM3 13l5-2 4 2 4-2 5 2"/>',
  'telegeography-submarine-cables': '<path d="M3 12c3-4 6 4 9 0s6 4 9 0M3 17c3-4 6 4 9 0s6 4 9 0"/>',
  'air-quality': '<circle cx="8" cy="12" r="2"/><circle cx="15" cy="8" r="2.5"/><circle cx="16" cy="16" r="2"/><path d="M10 11l3-2M10 13l4 2"/>',
  'wildlife-sightings': '<path d="M4 15c2-6 7-9 14-9-1 5-4 9-9 10l-3 3"/>',
  'ski-pistes': '<polyline points="3,19 9,7 14,15 17,11 21,19"/>',
  cctv: '<path d="M3 9l13-4 3 6-13 4zM9 14v5h5"/>',
  radio: '<rect x="3" y="8" width="18" height="12"/><path d="M7 8l9-4M8 14h2M14 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0"/>',
  directions: '<polygon points="12,3 21,12 12,21 3,12"/><path d="M10 14v-3h4M12 9l2 2-2 2"/>',
  'osm-places': '<path d="M12 21s-6-5.5-6-10a6 6 0 1 1 12 0c0 4.5-6 10-6 10z"/><circle cx="12" cy="11" r="2"/>',
  link: '<path d="M10 14l4-4M8 11l-2 2a3 3 0 0 0 4.2 4.2l2-2M16 13l2-2a3 3 0 0 0-4.2-4.2l-2 2"/>',
  layers: '<polygon points="12,4 21,9 12,14 3,9"/><polyline points="3,13 12,18 21,13"/><polyline points="3,17 12,22 21,17"/>',
});

const props = defineProps({
  name: { type: String, default: '' },
  layerId: { type: String, default: '' },
  size: { type: Number, default: 16 },
});

const markup = computed(() => {
  const key = props.name || props.layerId || '';
  if (ICON_PATHS[key]) return ICON_PATHS[key];
  if (key.includes('imagery') || key.includes('ortho') || key.includes('dop') || key.includes('topo')) {
    return ICON_PATHS['recent-imagery'];
  }
  if (key.includes('cctv') || key.includes('camera')) return ICON_PATHS.cctv;
  if (key.includes('fire')) return ICON_PATHS['fire-perimeters'];
  if (key.includes('weather') || key.includes('alert')) return ICON_PATHS['weather-radar'];
  if (key.includes('power') || key.includes('bridge') || key.includes('building') || key.includes('cadastre')) {
    return ICON_PATHS['local-datacenters'];
  }
  if (key.includes('water') || key.includes('river') || key.includes('tide') || key.includes('depth') || key.includes('nautical')) {
    return ICON_PATHS['ais-live-vessels'];
  }
  return ICON_PATHS.layers;
});
</script>

<template>
  <svg
    class="aa-svg-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.65"
    stroke-linecap="square"
    stroke-linejoin="miter"
    aria-hidden="true"
    v-html="markup"
  />
</template>

<style scoped>
.aa-svg-icon {
  display: inline-block;
  flex: 0 0 auto;
  vertical-align: middle;
}
</style>
