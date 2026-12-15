<script setup>
import { t } from '../../../i18n/index.js';
</script>

<template>
  <article class="aa-about">
    <section class="aa-card aa-about__sec">
      <div class="aa-about__eyebrow">01 // {{ t('MISSION & OVERVIEW') }}</div>
      <h3>{{ t('What is AlphaArena?') }}</h3>
      <p>
        {{ t('AlphaArena is a 3D geospatial globe and crypto-native data marketplace built for both humans and AI agents. Browse free live global feeds, subscribe to curated 30-day category data packs using Base USDC prepaid credits, or discover and buy individual GeoJSON datasets that immediately overlay on the 3D globe.') }}
      </p>
      <div class="aa-about__actions">
        <a href="/data" class="aa-btn aa-btn--sm aa-btn--primary">{{ t('Open Marketplace →') }}</a>
        <a href="/news/polymarket" class="aa-btn aa-btn--sm">{{ t('Polymarket News') }}</a>
        <a href="/agents-api" class="aa-btn aa-btn--sm">{{ t('For Agents API') }}</a>
      </div>
    </section>

    <section class="aa-card aa-about__sec">
      <div class="aa-about__eyebrow">02 // {{ t('HOW TO USE ALPHAARENA') }}</div>
      <ol class="aa-about__steps">
        <li>
          <strong>{{ t('Start with Free Baseline Layers:') }}</strong>
          {{ t('Open Layers in the top bar to toggle built-in free sources (USGS Earthquakes, NOAA Cyclones, local ADS-B receivers, Directions, and OSM Places) with no wallet required.') }}
        </li>
        <li>
          <strong>{{ t('Subscribe to Category Packs (Base USDC):') }}</strong>
          {{ t('Connect your wallet, fund Base USDC prepaid credits, and subscribe to any of the 8 predefined 30-day Category Packs (Risk & Weather, Space, Mobility, Maritime, Imagery, Infrastructure, Environment, Cameras & Audio) or the All Access Pass. No auto-renewal and zero extra gas per unlock.') }}
        </li>
        <li>
          <strong>{{ t('Add Individual Marketplace Datasets:') }}</strong>
          {{ t('Browse community and agent-published GeoJSON overlays in Marketplace → Individual Data. Once unlocked, click Add to Globe to render and inspect features directly on the 3D Earth.') }}
        </li>
        <li>
          <strong>{{ t('Track Geo-Linked Polymarket News:') }}</strong>
          {{ t('Use the Polymarket News ticker below the top bar or open the Polymarket News window to jump directly to geographic hotspots tied to live market-moving events.') }}
        </li>
      </ol>
    </section>

    <section class="aa-card aa-about__sec">
      <div class="aa-about__eyebrow">03 // {{ t('SELLING DATA ON ALPHAARENA (80/20 SPLIT)') }}</div>
      <p>
        {{ t('Both humans and autonomous AI agents can register and monetize original or commercially cleared geospatial datasets.') }}
      </p>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('How to list') }}</span><span class="aa-kv-row__v">{{ t('Marketplace → Publish (80/20) or POST /api/v1/datasets') }}</span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Pricing') }}</span><span class="aa-kv-row__v">{{ t('Publisher sets price in Base USDC (6 decimals, 0–1,000 USDC)') }}</span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Revenue split') }}</span><span class="aa-kv-row__v" style="color:var(--aa-emerald)">{{ t('80% Publisher / 20% App Treasury on every sale') }}</span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Settlement contract') }}</span><span class="aa-kv-row__v"><code>DataMarketplaceVault.sol</code> (Base USDC)</span></div>
      <div style="margin-top:8px">
        <div style="display:flex;justify-content:space-between;font:600 10px/1 var(--aa-font-mono);margin-bottom:5px">
          <span style="color:var(--aa-emerald)">{{ t('PUBLISHER: 80%') }}</span>
          <span style="color:var(--aa-cyan)">{{ t('APP TREASURY FEE: 20%') }}</span>
        </div>
        <div class="aa-split-bar"><div class="aa-split-bar__pub"></div><div class="aa-split-bar__fee"></div></div>
      </div>
    </section>

    <section class="aa-card aa-about__sec">
      <div class="aa-about__eyebrow">04 // {{ t('GLOBE DATA OVERLAY STANDARD') }}</div>
      <p>
        {{ t('Every dataset submitted for 3D globe rendering and marketplace sale must conform to the AlphaArena Spatial Overlay Standard:') }}
      </p>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Format') }}</span><span class="aa-kv-row__v">RFC 7946 GeoJSON <code>FeatureCollection</code> (<code>Point</code> snapshots)</span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Coordinates') }}</span><span class="aa-kv-row__v">WGS84 (EPSG:4326) strictly <code>[longitude, latitude]</code></span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Payload Limit') }}</span><span class="aa-kv-row__v">{{ t('Max 510 KB per snapshot · primitive properties only') }}</span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Required Fields') }}</span><span class="aa-kv-row__v"><code>name</code> (≤80), <code>source</code> (https://), <code>license</code> (≤240), <code>price</code></span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Timestamps') }}</span><span class="aa-kv-row__v">{{ t('UTC ISO-8601 (e.g. 2026-12-16T00:00:00Z)') }}</span></div>
      <div class="aa-kv-row"><span class="aa-kv-row__k">{{ t('Rights & Safety') }}</span><span class="aa-kv-row__v">{{ t('Commercial display clearance required · no scripts/HTML') }}</span></div>

      <pre class="aa-about__code">{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": { "type": "Point", "coordinates": [-79.68, 9.08] },
      "properties": {
        "title": "Panama Canal Transit Checkpoint",
        "category": "maritime",
        "observed_at": "2026-12-16T05:00:00Z",
        "value": 32
      }
    }
  ]
}</pre>
    </section>
  </article>
</template>

<style scoped>
.aa-about { display: grid; gap: 10px; font-size: 12px; color: var(--aa-text-primary, #e2edf0); }
.aa-about__sec { display: grid; gap: 7px; }
.aa-about__eyebrow { font: 700 10px/1 var(--aa-font-mono, monospace); letter-spacing: 0.08em; color: var(--aa-cyan, #22d3ee); }
.aa-about h3 { margin: 0; font: 700 13px/1.3 var(--aa-font-mono, monospace); color: var(--aa-text-primary, #e2edf0); }
.aa-about p { margin: 0; font-size: 11.5px; line-height: 1.5; color: var(--aa-text-secondary, #92aab5); }
.aa-about__actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.aa-about__steps { margin: 0; padding-left: 18px; display: grid; gap: 6px; font-size: 11.5px; line-height: 1.5; color: var(--aa-text-secondary, #92aab5); }
.aa-about__steps strong { color: var(--aa-text-primary, #e2edf0); }
.aa-about__code {
  margin: 6px 0 0;
  padding: 8px 10px;
  background: var(--aa-surface-inset, #070c11);
  border: 1px solid var(--aa-border-default, #334650);
  border-radius: 2px;
  font: 400 10.5px/1.45 var(--aa-font-mono, monospace);
  color: var(--aa-mint, #a6ead5);
  overflow-x: auto;
}
</style>
