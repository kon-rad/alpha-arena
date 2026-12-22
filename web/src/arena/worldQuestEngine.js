/**
 * @module arena/worldQuestEngine
 * @description Procedural + Live-Public-Data + AI-Enriched Geography Quest Engine
 * for AlphaArena World Quest. Uses bundled Wikidata world cities (31,827 cities),
 * curated 3D city landmarks (`cityPois.js`), live USGS/AIS/OpenSky telemetry,
 * and optional server-side LLM enrichment (`/api/v1/game/question`).
 */
import { CITY_POIS } from '../cityPois.js';
import { greatCircleKm } from '../geoDistance.js';
import { countryName, loadCities } from '../data/wikidataCities.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** Instant zero-latency starter atlas so gameplay starts in <1 ms before Wikidata finishes streaming. */
export const STARTER_CITIES = Object.freeze([
  { name: 'Tokyo', country: 'JP', countryName: 'Japan', lat: 35.6762, lon: 139.6503, population: 14094034, fact: 'Greater Tokyo is the world’s most populous metropolitan area, framed by Tokyo Bay and Mount Fuji.' },
  { name: 'New York City', country: 'US', countryName: 'United States', lat: 40.7128, lon: -74.006, population: 8804190, fact: 'New York spans five boroughs across islands and estuaries where the Hudson River meets the Atlantic.' },
  { name: 'Paris', country: 'FR', countryName: 'France', lat: 48.8566, lon: 2.3522, population: 2102650, fact: 'Paris grew from Île de la Cité on the Seine River into Europe’s iconic radial boulevard capital.' },
  { name: 'London', country: 'GB', countryName: 'United Kingdom', lat: 51.5074, lon: -0.1278, population: 8982000, fact: 'London straddles the tidal River Thames and anchors the Prime Meridian at Greenwich (0° longitude).' },
  { name: 'San Francisco', country: 'US', countryName: 'United States', lat: 37.7749, lon: -122.4194, population: 873965, fact: 'San Francisco sits on a hilly peninsula guarding the Golden Gate strait into San Francisco Bay.' },
  { name: 'Dubai', country: 'AE', countryName: 'United Arab Emirates', lat: 25.2048, lon: 55.2708, population: 3655000, fact: 'Dubai rises along the Persian Gulf coast and is home to the 828-meter Burj Khalifa.' },
  { name: 'Austin', country: 'US', countryName: 'United States', lat: 30.2672, lon: -97.7431, population: 974447, fact: 'Austin sits along the Balcones Escarpment where the Colorado River winds through the Texas Hill Country.' },
  { name: 'Tallinn', country: 'EE', countryName: 'Estonia', lat: 59.437, lon: 24.7536, population: 453864, fact: 'Tallinn overlooks the Gulf of Finland on the Baltic Sea, blending a medieval Hanseatic Old Town with digital innovation.' },
  { name: 'Washington, D.C.', country: 'US', countryName: 'United States', lat: 38.9072, lon: -77.0369, population: 689545, fact: 'Washington, D.C. was purposefully laid out along the Potomac River by Pierre Charles L’Enfant in 1791.' },
  { name: 'Singapore', country: 'SG', countryName: 'Singapore', lat: 1.3521, lon: 103.8198, population: 5917600, fact: 'Singapore is an equatorial island city-state at the southern tip of the Malay Peninsula and one of Earth’s busiest shipping crossroads.' },
  { name: 'Sydney', country: 'AU', countryName: 'Australia', lat: -33.8688, lon: 151.2093, population: 5312163, fact: 'Sydney wraps around Port Jackson, one of the largest natural harbors in the world.' },
  { name: 'Rio de Janeiro', country: 'BR', countryName: 'Brazil', lat: -22.9068, lon: -43.1729, population: 6747815, fact: 'Rio de Janeiro is sculpted between Guanabara Bay, granite monoliths like Sugarloaf, and Atlantic beaches.' },
  { name: 'Cairo', country: 'EG', countryName: 'Egypt', lat: 30.0444, lon: 31.2357, population: 10100166, fact: 'Cairo sits just south of where the Nile fans out into its fertile Mediterranean delta.' },
  { name: 'Reykjavik', country: 'IS', countryName: 'Iceland', lat: 64.1466, lon: -21.9426, population: 139875, fact: 'Reykjavik is the world’s northernmost capital of a sovereign state, warmed by geothermal springs and the Gulf Stream.' },
  { name: 'Cape Town', country: 'ZA', countryName: 'South Africa', lat: -33.9249, lon: 18.4241, population: 4618000, fact: 'Cape Town sits beneath flat-topped Table Mountain near the meeting point of the Atlantic and Indian Ocean currents.' },
  { name: 'Istanbul', country: 'TR', countryName: 'Turkey', lat: 41.0082, lon: 28.9784, population: 15655924, fact: 'Istanbul is the famous transcontinental metropolis spanning Europe and Asia across the Bosphorus Strait.' },
  { name: 'Seoul', country: 'KR', countryName: 'South Korea', lat: 37.5665, lon: 126.978, population: 9411000, fact: 'Seoul is bisected by the wide Han River and ringed by forested granite peaks like Bukhansan.' },
  { name: 'Mexico City', country: 'MX', countryName: 'Mexico', lat: 19.4326, lon: -99.1332, population: 9209944, fact: 'Mexico City rests in a high-altitude volcanic valley at 2,240 meters, built atop ancient Tenochtitlan.' },
  { name: 'Nairobi', country: 'KE', countryName: 'Kenya', lat: -1.2921, lon: 36.8219, population: 4397073, fact: 'Nairobi is the only national capital bordered directly by a major wildlife national park with lions and giraffes.' },
  { name: 'Buenos Aires', country: 'AR', countryName: 'Argentina', lat: -34.6037, lon: -58.3816, population: 3120612, fact: 'Buenos Aires faces the Río de la Plata estuary, the widest river mouth on Earth.' },
  { name: 'Mumbai', country: 'IN', countryName: 'India', lat: 19.076, lon: 72.8777, population: 12442373, fact: 'Mumbai was stitched together from seven historic islands along India’s Arabian Sea coast.' },
  { name: 'Vancouver', country: 'CA', countryName: 'Canada', lat: 49.2827, lon: -123.1207, population: 662248, fact: 'Vancouver pairs Pacific inlets with the snow-dusted Coast Mountains right at the city’s edge.' },
  { name: 'Lisbon', country: 'PT', countryName: 'Portugal', lat: 38.7223, lon: -9.1393, population: 545796, fact: 'Lisbon climbs seven hills above the Tagus River estuary near Europe’s westernmost mainland point.' },
  { name: 'Bangkok', country: 'TH', countryName: 'Thailand', lat: 13.7563, lon: 100.5018, population: 10539000, fact: 'Bangkok unfolds across the flat alluvial plain of the Chao Phraya River near the Gulf of Thailand.' },
]);

/** Deterministic PRNG (Mulberry32) for UTC Daily Sprint challenges. */
export function createSeededRng(seedInput) {
  const text = String(seedInput || Date.now());
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickRandom(list, rng) {
  if (!list.length) return null;
  return list[Math.floor(rng() * list.length)];
}

function shuffle(list, rng) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Initial compass bearing (degrees 0..360) and 8-point cardinal name from A to B. */
export function compassBearing(from, to) {
  const lat1 = from.lat * DEG;
  const lat2 = to.lat * DEG;
  const dLon = (to.lon - from.lon) * DEG;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const deg = ((Math.atan2(y, x) * RAD) % 360 + 360) % 360;
  const dirs = [
    'North',
    'Northeast',
    'East',
    'Southeast',
    'South',
    'Southwest',
    'West',
    'Northwest',
  ];
  const index = Math.round(deg / 45) % 8;
  return { deg: Math.round(deg), cardinal: dirs[index] };
}

/** Format large city populations cleanly (e.g., 14.1M, 874K). */
export function formatPopulation(pop) {
  const n = Number(pop);
  if (!Number.isFinite(n) || n <= 0) return 'Unknown';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(Math.round(n));
}

/** Format play duration cleanly (e.g. "4m 18s", "1h 12m"). */
export function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

/** Score formula: speed + streak multiplier, transparent & rewarding. */
export function calculateQuestionPoints({
  correct,
  elapsedSec = 10,
  streak = 1,
  usedHint = false,
}) {
  if (!correct) return 0;
  const base = usedHint ? 75 : 100;
  const speedBonus = Math.round(Math.max(0, 50 - Math.min(25, elapsedSec) * 2));
  const multiplier =
    streak >= 8 ? 3.0 : streak >= 5 ? 2.0 : streak >= 3 ? 1.5 : 1.0;
  return Math.round((base + speedBonus) * multiplier);
}

/** Build a viral Wordle-style share snippet. */
export function buildShareText({
  mode = 'endless',
  dailyDate = null,
  score = 0,
  bestStreak = 0,
  durationSec = 0,
  citiesVisited = 0,
  history = [],
  url = 'https://alphaarena.store/play',
}) {
  const title =
    mode === 'daily' && dailyDate
      ? `AlphaArena World Quest · Daily ${dailyDate}`
      : 'AlphaArena World Quest · Live 3D Earth';
  const grid = history
    .slice(-10)
    .map((h) => (h.correct ? (h.usedHint ? '🟡' : '🟢') : '⚪'))
    .join('');
  const lines = [
    `🌍 ${title}`,
    `Score: ${Number(score).toLocaleString('en-US')} · Streak: ${bestStreak} · Play: ${formatDuration(durationSec)} · ${citiesVisited} Cities`,
  ];
  if (grid) lines.push(grid);
  lines.push(`Explore & play free: ${url}`);
  return lines.join('\n');
}

/** Flatten all curated 3D showcase landmarks from `CITY_POIS`. */
export function getShowcaseLandmarks() {
  const items = [];
  for (const [cityKey, city] of Object.entries(CITY_POIS)) {
    for (const poi of city.pois || []) {
      items.push({
        cityKey,
        cityName: city.name,
        landmark: poi.name,
        lat: poi.lat,
        lon: poi.lon,
        height: Math.max(220, Number(poi.alt) || 550),
        headingDeg: Number(poi.heading) || 0,
        pitchDeg: Number(poi.pitch) || -22,
      });
    }
  }
  return items;
}

/** Get the 9 curated 3D jump cities for instant one-click teleport. */
export function getTeleportHubs() {
  return Object.entries(CITY_POIS).map(([key, city]) => {
    const first = city.pois?.[0];
    return {
      key,
      name: city.name,
      landmark: first?.name || city.name,
      lat: first?.lat ?? 0,
      lon: first?.lon ?? 0,
      height: Math.max(260, Number(first?.alt) || 600),
      headingDeg: Number(first?.heading) || 0,
      pitchDeg: Number(first?.pitch) || -22,
    };
  });
}

function normalizeCityRows(rows) {
  const out = [];
  for (const row of rows || []) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const pop = Number(row[3]) || 0;
    if (pop < 250_000) continue; // Keep notable cities for fun, fair geography quests
    const code = row[4] || '';
    out.push({
      name: String(row[0]),
      lat: Number(row[1]),
      lon: Number(row[2]),
      population: pop,
      country: code,
      countryName: code ? countryName(code, 'en') || code : 'Earth',
    });
    if (out.length >= 450) break; // Rows are largest-first; top 450 cover every continent cleanly
  }
  return out;
}

/** Find the nearest city in our atlas to any lat/lon coordinate. */
export function findNearestCity(cities, lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !cities?.length)
    return null;
  let best = null;
  let bestKm = Infinity;
  for (const city of cities) {
    const km = greatCircleKm({ lat, lon }, { lat: city.lat, lon: city.lon });
    if (km < bestKm) {
      bestKm = km;
      best = city;
    }
  }
  return best ? { ...best, distanceKm: Math.round(bestKm) } : null;
}

/**
 * Create a World Quest generator backed by Wikidata cities, 3D landmarks,
 * live AlphaArena feeds (USGS earthquakes, Pelyr AIS ships, OpenSky flights),
 * and optional server-side AI question generation.
 */
export function createWorldQuestEngine({
  fetchImpl = (...args) => globalThis.fetch(...args),
  loadWikidataCities = loadCities,
} = {}) {
  let cityPool = [...STARTER_CITIES];
  let wikidataLoaded = false;
  let wikidataPromise = null;
  const landmarks = getShowcaseLandmarks();
  const recentPrompts = [];
  const usedKeys = new Set();

  async function ensureAtlas() {
    if (wikidataLoaded) return cityPool;
    if (!wikidataPromise) {
      wikidataPromise = Promise.resolve()
        .then(() => loadWikidataCities(fetchImpl))
        .then((pack) => {
          const parsed = normalizeCityRows(pack?.rows);
          if (parsed.length >= 20) {
            // Merge starter facts onto matching Wikidata rows while preserving rich global spread.
            const factsByName = new Map(
              STARTER_CITIES.map((c) => [c.name.toLowerCase(), c.fact]),
            );
            const merged = parsed.map((c) => ({
              ...c,
              fact: factsByName.get(c.name.toLowerCase()) || null,
            }));
            cityPool = merged;
            wikidataLoaded = true;
          }
          return cityPool;
        })
        .catch(() => cityPool);
    }
    return wikidataPromise;
  }

  async function fetchLivePulseItem(rng) {
    const probes = shuffle(['earthquakes', 'vessels', 'flights'], rng);
    for (const kind of probes) {
      try {
        if (kind === 'earthquakes') {
          const res = await fetchImpl('/api/v1/globe/snapshot');
          if (!res.ok) continue;
          const data = await res.json();
          const candidates = (data?.items || []).filter(
            (q) =>
              Number.isFinite(q.latitude) &&
              Number.isFinite(q.longitude) &&
              Number(q.magnitude) >= 2.5,
          );
          const pick = pickRandom(candidates.slice(0, 20), rng);
          if (pick) {
            return {
              kind: 'earthquake',
              layerId: 'earthquakes',
              title: `M${Number(pick.magnitude).toFixed(1)} Earthquake`,
              detail: pick.title || 'Live seismic event',
              lat: pick.latitude,
              lon: pick.longitude,
              height: 180_000,
              source: 'USGS Live Seismic Feed',
            };
          }
        } else if (kind === 'vessels') {
          const res = await fetchImpl('/api/vessels');
          if (!res.ok) continue;
          const data = await res.json();
          const list = Array.isArray(data?.vessels)
            ? data.vessels
            : Array.isArray(data?.items)
              ? data.items
              : [];
          const candidates = list.filter(
            (v) => Number.isFinite(v.lat) && Number.isFinite(v.lon) && v.name,
          );
          const pick = pickRandom(candidates.slice(0, 40), rng);
          if (pick) {
            return {
              kind: 'vessel',
              layerId: 'vessels',
              title: `Live Ship: ${String(pick.name).trim()}`,
              detail: `${pick.typeLabel || 'Vessel'} underway at ${Math.round(Number(pick.sog || 0))} kt`,
              lat: pick.lat,
              lon: pick.lon,
              height: 45_000,
              source: data.source || 'Pelyr OPEN-AIS Live Ships',
            };
          }
        } else if (kind === 'flights') {
          const res = await fetchImpl('/api/flights');
          if (!res.ok) continue;
          const data = await res.json();
          const list = Array.isArray(data?.states)
            ? data.states
                .filter((s) => Array.isArray(s) && Number.isFinite(s[6]) && Number.isFinite(s[5]))
                .map((s) => ({ callsign: String(s[1] || 'Aircraft').trim(), lat: s[6], lon: s[5] }))
            : [];
          const pick = pickRandom(list.slice(0, 40), rng);
          if (pick) {
            return {
              kind: 'flight',
              layerId: 'flights',
              title: `Live Flight: ${pick.callsign || 'Airborne Craft'}`,
              detail: 'Live ADS-B transponder signal',
              lat: pick.lat,
              lon: pick.lon,
              height: 85_000,
              source: 'OpenSky Live Aviation',
            };
          }
        }
      } catch {
        // Try next public feed gracefully
      }
    }
    return null;
  }

  function makeLandmarkQuestion(rng) {
    const unused = landmarks.filter((l) => !usedKeys.has(`lm:${l.landmark}`));
    const target = pickRandom(unused.length ? unused : landmarks, rng);
    usedKeys.add(`lm:${target.landmark}`);
    const otherCities = [...new Set(landmarks.map((l) => l.cityName))].filter(
      (name) => name !== target.cityName,
    );
    const distractors = shuffle(otherCities, rng).slice(0, 3);
    const options = shuffle([target.cityName, ...distractors], rng);
    return {
      id: `lm-${Date.now()}-${Math.floor(rng() * 1e6)}`,
      type: 'landmark_drop',
      source: 'procedural',
      category: '3D Landmark Drop',
      prompt: `You just parachuted above ${target.landmark}. Which city are you exploring?`,
      options,
      correctIndex: options.indexOf(target.cityName),
      hint: `Coordinates: ${target.lat.toFixed(1)}°${target.lat >= 0 ? 'N' : 'S'}, ${Math.abs(target.lon).toFixed(1)}°${target.lon >= 0 ? 'E' : 'W'}.`,
      fact: `${target.landmark} is a signature 3D landmark in ${target.cityName}. Switch to Walk or Fly mode to cruise right past it!`,
      location: {
        city: target.cityName,
        landmark: target.landmark,
        lat: target.lat,
        lon: target.lon,
        height: target.height,
        headingDeg: target.headingDeg,
        pitchDeg: target.pitchDeg,
      },
      layers: [],
    };
  }

  function makePopulationDuel(rng) {
    const pool = cityPool.filter((c) => c.population >= 400_000);
    let a = pickRandom(pool, rng);
    let b = pickRandom(pool, rng);
    for (let tries = 0; tries < 20; tries++) {
      const candidate = pickRandom(pool, rng);
      if (
        candidate &&
        a &&
        candidate.name !== a.name &&
        Math.max(candidate.population, a.population) /
          Math.max(1, Math.min(candidate.population, a.population)) >=
          1.28
      ) {
        b = candidate;
        break;
      }
    }
    if (!a || !b || a.name === b.name) return makeLandmarkQuestion(rng);
    const larger = a.population >= b.population ? a : b;
    const smaller = larger === a ? b : a;
    const distKm = Math.round(
      greatCircleKm({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon }),
    );
    const pair = shuffle([a, b], rng);
    const labelOf = (c) => `${c.name}, ${c.countryName}`;
    // Add two fun comparative options to keep crisp 4-choice cadence or clean 2-city duel + margin!
    // Wait: a 2-option head-to-head duel is super crisp AND instant; let's support 2 or 4 options seamlessly!
    const options = pair.map(labelOf);
    return {
      id: `pop-${Date.now()}-${Math.floor(rng() * 1e6)}`,
      type: 'population_duel',
      source: 'procedural',
      category: 'Megacity Showdown',
      prompt: `Which city has the larger population: ${a.name} (${a.countryName}) or ${b.name} (${b.countryName})?`,
      options,
      correctIndex: options.indexOf(labelOf(larger)),
      hint: `These two cities sit ${distKm.toLocaleString('en-US')} km apart on Earth.`,
      fact: `${larger.name} (${formatPopulation(larger.population)}) edges out ${smaller.name} (${formatPopulation(smaller.population)}) — ${distKm.toLocaleString('en-US')} km apart (Wikidata).`,
      location: {
        city: larger.name,
        country: larger.countryName,
        lat: larger.lat,
        lon: larger.lon,
        height: 14_000,
        headingDeg: 20,
        pitchDeg: -38,
      },
      compareLocation: {
        city: smaller.name,
        lat: smaller.lat,
        lon: smaller.lon,
        height: 14_000,
      },
      layers: [],
    };
  }

  function makeAtlasCompassQuestion(rng) {
    const pool = cityPool.slice(0, 120);
    const origin = pickRandom(pool, rng);
    if (!origin) return makeLandmarkQuestion(rng);
    const others = shuffle(
      pool.filter((c) => c.name !== origin.name && c.country !== origin.country),
      rng,
    ).slice(0, 4);
    if (others.length < 4) return makeLandmarkQuestion(rng);

    const ranked = others
      .map((city) => ({
        city,
        km: Math.round(
          greatCircleKm(
            { lat: origin.lat, lon: origin.lon },
            { lat: city.lat, lon: city.lon },
          ),
        ),
      }))
      .sort((x, y) => x.km - y.km);

    const closest = ranked[0];
    const bearing = compassBearing(origin, closest.city);
    const shuffled = shuffle(ranked, rng);
    const options = shuffled.map((r) => `${r.city.name}, ${r.city.countryName}`);
    const correctLabel = `${closest.city.name}, ${closest.city.countryName}`;

    return {
      id: `cmp-${Date.now()}-${Math.floor(rng() * 1e6)}`,
      type: 'atlas_compass',
      source: 'procedural',
      category: 'Atlas Instinct',
      prompt: `Flying out of ${origin.name}, ${origin.countryName} — which of these cities is closest as the crow flies?`,
      options,
      correctIndex: options.indexOf(correctLabel),
      hint: `Head ${bearing.cardinal} (${bearing.deg}°) from ${origin.name}.`,
      fact: `${closest.city.name} is ${closest.km.toLocaleString('en-US')} km ${bearing.cardinal.toLowerCase()} of ${origin.name} (great-circle distance).`,
      location: {
        city: origin.name,
        country: origin.countryName,
        lat: origin.lat,
        lon: origin.lon,
        height: 18_000,
        headingDeg: bearing.deg,
        pitchDeg: -35,
      },
      layers: [],
    };
  }

  function makeCountryQuestion(rng) {
    const pool = cityPool.filter(
      (c) => c.countryName && c.countryName !== 'Earth',
    );
    const unused = pool.filter((c) => !usedKeys.has(`cty:${c.name}`));
    const target = pickRandom(
      (unused.length ? unused : pool).slice(0, 140),
      rng,
    );
    if (!target) return makeLandmarkQuestion(rng);
    usedKeys.add(`cty:${target.name}`);

    const otherCountries = [
      ...new Set(
        pool
          .map((c) => c.countryName)
          .filter((name) => name && name !== target.countryName),
      ),
    ];
    const distractors = shuffle(otherCountries, rng).slice(0, 3);
    const options = shuffle([target.countryName, ...distractors], rng);
    return {
      id: `cty-${Date.now()}-${Math.floor(rng() * 1e6)}`,
      type: 'city_mystery',
      source: 'procedural',
      category: 'World Atlas',
      prompt: `Your camera just locked onto ${target.name} (pop. ${formatPopulation(target.population)}). Which country is it in?`,
      options,
      correctIndex: options.indexOf(target.countryName),
      hint: `Located at ${target.lat.toFixed(1)}°${target.lat >= 0 ? 'N' : 'S'}, ${Math.abs(target.lon).toFixed(1)}°${target.lon >= 0 ? 'E' : 'W'}.`,
      fact:
        target.fact ||
        `${target.name} is a major city in ${target.countryName} with roughly ${formatPopulation(target.population)} residents.`,
      location: {
        city: target.name,
        country: target.countryName,
        lat: target.lat,
        lon: target.lon,
        height: 12_000,
        headingDeg: 15,
        pitchDeg: -32,
      },
      layers: [],
    };
  }

  async function makeLivePulseQuestion(rng) {
    const event = await fetchLivePulseItem(rng);
    if (!event) return null;
    const nearest = findNearestCity(cityPool, event.lat, event.lon);
    if (!nearest) return null;
    const distractors = shuffle(
      cityPool
        .filter((c) => c.name !== nearest.name && c.country !== nearest.country)
        .slice(0, 80),
      rng,
    ).slice(0, 3);
    const labelOf = (c) => `${c.name}, ${c.countryName}`;
    const options = shuffle([nearest, ...distractors].map(labelOf), rng);
    return {
      id: `live-${Date.now()}-${Math.floor(rng() * 1e6)}`,
      type: 'live_pulse',
      source: 'live-data',
      category: 'Live Earth Pulse',
      prompt: `${event.title} (${event.detail}) — which major city is closest to this live telemetry pin right now?`,
      options,
      correctIndex: options.indexOf(labelOf(nearest)),
      hint: `Telemetry source: ${event.source} · Pin at ${event.lat.toFixed(1)}°, ${event.lon.toFixed(1)}°.`,
      fact: `This live ${event.kind} was detected ~${nearest.distanceKm.toLocaleString('en-US')} km from ${nearest.name}, ${nearest.countryName} via ${event.source}.`,
      location: {
        city: nearest.name,
        country: nearest.countryName,
        lat: event.lat,
        lon: event.lon,
        height: event.height,
        headingDeg: 0,
        pitchDeg: -48,
      },
      layers: [{ id: event.layerId, enabled: true }],
    };
  }

  async function askAiHere({ lat, lon, altitudeM = 500, activeLayers = [] } = {}) {
    await ensureAtlas();
    const nearest =
      Number.isFinite(lat) && Number.isFinite(lon)
        ? findNearestCity(cityPool, lat, lon)
        : pickRandom(STARTER_CITIES, Math.random);
    try {
      const res = await fetchImpl('/api/v1/game/question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          city: nearest?.name || 'Earth',
          country: nearest?.countryName || '',
          population: nearest?.population || null,
          lat: Number.isFinite(lat) ? lat : nearest?.lat,
          lon: Number.isFinite(lon) ? lon : nearest?.lon,
          altitudeM,
          activeLayers,
          recentPrompts: recentPrompts.slice(-4),
        }),
      });
      if (res.ok) {
        const payload = await res.json();
        if (payload?.source === 'ai' && payload?.question) {
          recentPrompts.push(payload.question.prompt);
          return {
            id: `ai-${Date.now()}`,
            type: 'ai_discovery',
            source: 'ai',
            ...payload.question,
            location: nearest
              ? {
                  city: nearest.name,
                  country: nearest.countryName,
                  lat: nearest.lat,
                  lon: nearest.lon,
                  height: 3500,
                  headingDeg: 0,
                  pitchDeg: -30,
                }
              : null,
            layers: [],
          };
        }
      }
    } catch {
      // Seamless procedural fallback below
    }
    return null;
  }

  async function nextQuestion({
    mode = 'endless',
    dailyDate = null,
    questionIndex = 0,
    preferAi = false,
    playerPose = null,
    activeLayers = [],
  } = {}) {
    await ensureAtlas();
    const rng =
      mode === 'daily'
        ? createSeededRng(`alphaarena-daily-${dailyDate || 'today'}-${questionIndex}`)
        : Math.random;

    if (preferAi && mode !== 'daily') {
      const aiQ = await askAiHere({
        lat: playerPose?.lat,
        lon: playerPose?.lon,
        altitudeM: playerPose?.altitudeM,
        activeLayers,
      });
      if (aiQ) return aiQ;
    }

    // Rotate through all 5 archetypes for brisk variety.
    const slot = questionIndex % 5;
    if (slot === 0) return makeLandmarkQuestion(rng);
    if (slot === 1) return makeCountryQuestion(rng);
    if (slot === 2) return makePopulationDuel(rng);
    if (slot === 3 && mode !== 'daily') {
      const liveQ = await makeLivePulseQuestion(rng);
      if (liveQ) return liveQ;
    }
    return makeAtlasCompassQuestion(rng);
  }

  function surpriseCity(rng = Math.random) {
    const target = pickRandom(cityPool.slice(0, 250), rng) || STARTER_CITIES[0];
    return {
      name: target.name,
      countryName: target.countryName,
      population: target.population,
      lat: target.lat,
      lon: target.lon,
      height: 1800,
      headingDeg: Math.floor(rng() * 360),
      pitchDeg: -26,
    };
  }

  return {
    ensureAtlas,
    nextQuestion,
    askAiHere,
    surpriseCity,
    nearestCity: (lat, lon) => findNearestCity(cityPool, lat, lon),
    getCityCount: () => cityPool.length,
  };
}
