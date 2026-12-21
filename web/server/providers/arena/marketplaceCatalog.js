// Canonical Phase 3 Data Marketplace Catalog (8 Category Packs + All Access).
// Prices are stored in integer USDC micro-units (1 USDC = 1_000_000).
// Only commercially cleared packs with server-proxied delivery routes have status='published' & pilotCleared=true.

export const USDC_MICROS = 1_000_000;

export const BASE_NETWORKS = Object.freeze({
  84532: Object.freeze({
    chainId: 84532,
    name: 'Base Sepolia',
    usdcAddress: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    explorerBaseUrl: 'https://sepolia.basescan.org',
    testnet: true,
  }),
  8453: Object.freeze({
    chainId: 8453,
    name: 'Base',
    usdcAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    explorerBaseUrl: 'https://basescan.org',
    testnet: false,
  }),
});

export function getVaultRuntimeConfig(env = process.env) {
  const rawChain = Number(env.ARENA_BASE_CHAIN_ID || 84532);
  const network = BASE_NETWORKS[rawChain] || BASE_NETWORKS[84532];
  return {
    chainId: network.chainId,
    networkName: network.name,
    testnet: network.testnet,
    usdcAddress: env.ARENA_BASE_USDC_ADDRESS || network.usdcAddress,
    vaultAddress: env.ARENA_BASE_VAULT_ADDRESS || '',
    treasuryAddress: env.ARENA_BASE_TREASURY_ADDRESS || '',
    explorerBaseUrl: network.explorerBaseUrl,
    treasuryFeeBps: 2000,
    publisherShareBps: 8000,
  };
}

export const FREE_RESOURCE_KEYS = Object.freeze(
  new Set([
    'builtin:usgs-earthquakes',
    'builtin:noaa-alerts',
    'builtin:polymarket-news',
    'builtin:cisa-kev',
  ]),
);

export const DATA_PRODUCTS_CATALOG = Object.freeze([
  Object.freeze({
    id: 'risk-weather',
    slug: 'risk-weather',
    name: 'Risk & Weather',
    description:
      'First cleared pilot pack: server-proxied global hazard telemetry including USGS earthquakes, WFIGS wildfire perimeters, NASA FIRMS thermal hotspots, and NOAA severe weather alerts.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 19 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'published',
    pilotCleared: true,
    components: Object.freeze([
      {
        resourceKey: 'builtin:wfigs-wildfires',
        provider: 'NIFC WFIGS',
        rightsStatus: 'cleared',
        attribution: 'National Interagency Fire Center (Public Domain)',
      },
      {
        resourceKey: 'builtin:nasa-firms',
        provider: 'NASA FIRMS',
        rightsStatus: 'cleared',
        attribution: 'NASA Earthdata FIRMS (Public Domain / Attribution)',
      },
      {
        resourceKey: 'builtin:noaa-cyclones',
        provider: 'NOAA NHC',
        rightsStatus: 'cleared',
        attribution: 'NOAA National Hurricane Center (Public Domain)',
      },
      {
        resourceKey: 'builtin:usgs-earthquakes-pro',
        provider: 'USGS',
        rightsStatus: 'cleared',
        attribution: 'U.S. Geological Survey (Public Domain)',
      },
    ]),
  }),
  Object.freeze({
    id: 'mobility',
    slug: 'mobility',
    name: 'Mobility',
    description: 'Live global aviation, ADS-B flight tracks, and urban transit feeds.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 19 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([
      {
        resourceKey: 'builtin:opensky-flights',
        provider: 'OpenSky Network',
        rightsStatus: 'review',
        attribution: 'The OpenSky Network (Commercial license review)',
      },
    ]),
  }),
  Object.freeze({
    id: 'maritime',
    slug: 'maritime',
    name: 'Maritime',
    description: 'Global AIS vessel positions, shipping lanes, and port congestion.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 15 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([
      {
        resourceKey: 'builtin:aisstream-vessels',
        provider: 'AISStream',
        rightsStatus: 'review',
        attribution: 'AISStream (Commercial redistribution review)',
      },
    ]),
  }),
  Object.freeze({
    id: 'space',
    slug: 'space',
    name: 'Space',
    description: 'Orbital constellations, TLE propagation, and launch trajectories.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 12 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([
      {
        resourceKey: 'builtin:celestrak-satellites',
        provider: 'CelesTrak',
        rightsStatus: 'review',
        attribution: 'CelesTrak (Attribution & commercial review)',
      },
    ]),
  }),
  Object.freeze({
    id: 'imagery',
    slug: 'imagery',
    name: 'Imagery',
    description: 'High-resolution satellite basemaps, SAR overlays, and temporal earth observation.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 12 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([]),
  }),
  Object.freeze({
    id: 'infrastructure',
    slug: 'infrastructure',
    name: 'Infrastructure',
    description: 'Submarine cables, power grids, telecom towers, and logistics chokepoints.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 12 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([]),
  }),
  Object.freeze({
    id: 'environment',
    slug: 'environment',
    name: 'Environment',
    description: 'Air quality, ocean currents, sea surface temperature, and hydrology sensors.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 12 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([]),
  }),
  Object.freeze({
    id: 'cameras-audio',
    slug: 'cameras-audio',
    name: 'Cameras & Audio',
    description: 'Public traffic cameras, city webcams, and live RF/ATC audio feeds.',
    kind: 'category_pack',
    revision: 1,
    priceMicros: 15 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([]),
  }),
  Object.freeze({
    id: 'all-access',
    slug: 'all-access',
    name: 'All Access',
    description: 'Every commercially cleared AlphaArena category pack under a single 30-day pass.',
    kind: 'bundle',
    revision: 1,
    priceMicros: 69 * USDC_MICROS,
    termDays: 30,
    currency: 'USDC',
    status: 'preview',
    pilotCleared: false,
    components: Object.freeze([]),
  }),
]);

export function findProductById(productId) {
  return DATA_PRODUCTS_CATALOG.find((p) => p.id === productId) || null;
}

export function findPackForResource(resourceKey) {
  for (const product of DATA_PRODUCTS_CATALOG) {
    if (product.components.some((c) => c.resourceKey === resourceKey)) {
      return product;
    }
  }
  return null;
}
