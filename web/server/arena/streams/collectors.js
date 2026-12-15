import { feeds, fetchSource } from '../../providers/arena.js';
import { tickerSources } from '../../providers/arena/tickers.js';
import { tagRequest, weatherMarketRequest } from '../../providers/arena/markets.js';
import { readResponseJsonCapped, readResponseTextCapped } from '../../providers/common/http.js';
import { normalizeFirePerimeterSnapshot } from '../../../src/layers/perimeters/records.js';
import { normalizeDroneAirspaceSnapshot } from '../../../src/layers/droneAirspace/records.js';
import { celestrakOmmUrl, launchLibraryRecentUrl } from '../../../src/data/spaceProviderRequests.js';
import { launchLibraryRequestHeaders } from '../../providers/space/launch-library.js';
import { fetchLatestExport, fetchExport, eventReports } from '../../providers/news/gdeltEvents.js';

const MIB = 1024 * 1024;

const WFIGS_URL =
  'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/' +
  'WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query?' +
  new URLSearchParams({
    where: '1=1',
    outFields: [
      'poly_IncidentName',
      'attr_UniqueFireIdentifier',
      'attr_IncidentSize',
      'attr_PercentContained',
      'attr_POOState',
      'attr_IncidentTypeCategory',
      'attr_FireDiscoveryDateTime',
      'poly_DateCurrent',
      'poly_PolygonDateTime',
      'attr_FireCause',
      'attr_FireBehaviorGeneral',
      'attr_TotalIncidentPersonnel',
      'attr_POOCounty',
      'attr_EstimatedCostToDate',
      'attr_IncidentComplexityLevel',
      'attr_CpxName',
    ].join(','),
    maxAllowableOffset: '0.001',
    outSR: '4326',
    f: 'geojson',
  }).toString();

const FAA_SUA_URL =
  'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/' +
  'Special_Use_Airspace/FeatureServer/0/query?' +
  new URLSearchParams({
    where: "TYPE_CODE IN ('P','R')",
    outFields: [
      'NAME',
      'TYPE_CODE',
      'UPPER_VAL',
      'UPPER_UOM',
      'UPPER_CODE',
      'LOWER_VAL',
      'LOWER_UOM',
      'LOWER_CODE',
      'TIMESOFUSE',
      'CONT_AGENT',
      'CITY',
      'STATE',
      'OBJECTID',
    ].join(','),
    maxAllowableOffset: '0.001',
    outSR: '4326',
    f: 'geojson',
  }).toString();

const NHC_STORMS_URL = 'https://www.nhc.noaa.gov/CurrentStorms.json';
const CELESTRAK_CORE_GROUPS = ['stations', 'visual', 'gps-ops', 'glo-ops', 'galileo', 'geo'];

async function fetchJson(url, { timeoutMs = 20_000, maxBytes = 12 * MIB, headers = {} } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, { headers, signal });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const retry = res.headers.get('Retry-After');
    const delay =
      retry &&
      (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now());
    throw Object.assign(new Error(`HTTP ${res.status}`), {
      status: res.status,
      retryAfter: Number.isFinite(delay) ? Math.max(0, delay) : 0,
    });
  }
  return readResponseJsonCapped(res, maxBytes, signal);
}

/**
 * Build the complete map of scheduled Tier A + Tier B stream collectors.
 * Each collector returns `{ result, entities?, snapshotKey? }` or an array of
 * snapshots (e.g. CelesTrak groups) ready for `streamStore.writeSnapshot()`.
 */
export function buildScheduledCollectors() {
  const collectors = new Map();

  // --- Tier A: Core Arena Feeds ---
  for (const [id, source] of feeds) {
    collectors.set(id, {
      intervalSec: id === 'markets-open' ? 60 : id === 'cisa' || id === 'electron' ? 900 : 300,
      async collect() {
        const result = await fetchSource(source);
        return [{ snapshotKey: 'default', result }];
      },
    });
  }

  // --- Tier A: Market Tags & Weather Markets ---
  collectors.set('market-tags', {
    intervalSec: 1800,
    async collect() {
      const result = await fetchSource(tagRequest());
      return [{ snapshotKey: 'default', result }];
    },
  });

  collectors.set('weather-markets', {
    intervalSec: 120,
    async collect() {
      const source = weatherMarketRequest(new URLSearchParams({ category: 'weather', page: '1' }));
      const result = await fetchSource(source);
      return [{ snapshotKey: 'weather:1', result }];
    },
  });

  // --- Tier A: Tickers (crypto, ai, fx) ---
  for (const [key, source] of tickerSources) {
    const streamId = `tickers:${key}`;
    collectors.set(streamId, {
      intervalSec: key === 'crypto' ? 60 : key === 'ai' ? 300 : 900,
      async collect() {
        const result = await fetchSource(source);
        return [{ snapshotKey: 'default', result }];
      },
    });
  }

  // --- Tier B: NOAA NHC Cyclones ---
  collectors.set('cyclones', {
    intervalSec: 300,
    async collect() {
      const raw = await fetchJson(NHC_STORMS_URL, { timeoutMs: 15_000, maxBytes: 4 * MIB });
      const fetchedAt = new Date().toISOString();
      const storms = Array.isArray(raw?.activeStorms) ? raw.activeStorms : [];
      const entities = storms
        .filter((s) => s?.id)
        .map((s) => ({
          entityId: String(s.id),
          observedAt: s.lastUpdate || fetchedAt,
          lat: Number.isFinite(Number(s.latitudeNumeric)) ? Number(s.latitudeNumeric) : null,
          lon: Number.isFinite(Number(s.longitudeNumeric)) ? Number(s.longitudeNumeric) : null,
          title: [s.classification, s.name].filter(Boolean).join(' ') || String(s.id),
          category: s.classification || 'cyclone',
          severity: Number(s.intensity) >= 64 ? 'hurricane' : 'tropical',
          sourceUrl: s.publicAdvisory?.url || null,
          attributes: s,
        }));
      return [
        {
          snapshotKey: 'nhc',
          result: { fetchedAt, stale: false, items: entities, raw },
          entities,
        },
      ];
    },
  });

  // --- Tier B: NIFC WFIGS Fire Perimeters ---
  collectors.set('fire-perimeters', {
    intervalSec: 300,
    async collect() {
      const features = [];
      for (let page = 0; page < 5; page++) {
        const url = page === 0 ? WFIGS_URL : `${WFIGS_URL}&resultOffset=${features.length}`;
        const payload = await fetchJson(url, { timeoutMs: 30_000, maxBytes: 16 * MIB });
        if (!Array.isArray(payload?.features)) throw new Error('invalid_fire_perimeters');
        features.push(...payload.features);
        const more =
          payload?.exceededTransferLimit === true ||
          payload?.properties?.exceededTransferLimit === true;
        if (!more || !payload.features.length) break;
      }
      const fetchedAt = new Date().toISOString();
      const rows = normalizeFirePerimeterSnapshot({ features });
      const entities = rows.map((r) => ({
        entityId: String(r.id || r.uniqueFireId || r.name),
        observedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : fetchedAt,
        lat: Number.isFinite(r.lat) ? r.lat : null,
        lon: Number.isFinite(r.lon) ? r.lon : null,
        title: r.name || String(r.id),
        category: r.category || 'wildfire',
        severity: r.acres >= 10_000 ? 'major' : r.acres >= 1_000 ? 'moderate' : 'active',
        attributes: r,
      }));
      return [
        {
          snapshotKey: 'default',
          result: { fetchedAt, stale: false, rows },
          entities,
        },
      ];
    },
  });

  // --- Tier B: CelesTrak Core Satellite OMM Groups ---
  collectors.set('celestrak', {
    intervalSec: 21_600,
    async collect() {
      const fetchedAt = new Date().toISOString();
      const snapshots = [];
      for (const group of CELESTRAK_CORE_GROUPS) {
        const url = celestrakOmmUrl(group);
        const signal = AbortSignal.timeout(20_000);
        const res = await fetch(url, { signal });
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          throw Object.assign(new Error(`CelesTrak ${group} HTTP ${res.status}`), {
            status: res.status,
            retryAfter: res.status === 429 || res.status === 403 ? 3_600_000 : 0,
          });
        }
        const text = await readResponseTextCapped(res, 12 * MIB, signal);
        const records = JSON.parse(text);
        if (!Array.isArray(records)) continue;
        const entities = records
          .filter((r) => r?.NORAD_CAT_ID != null)
          .map((r) => ({
            entityId: String(r.NORAD_CAT_ID),
            observedAt: r.EPOCH ? `${r.EPOCH}Z` : fetchedAt,
            title: r.OBJECT_NAME || `NORAD ${r.NORAD_CAT_ID}`,
            category: group,
            attributes: r,
          }));
        snapshots.push({
          snapshotKey: `omm:${group}`,
          result: { fetchedAt, stale: false, group, count: records.length, items: records },
          entities,
        });
      }
      return snapshots;
    },
  });

  // --- Tier B: Launch Library 2 Rocket Launches ---
  collectors.set('rocket-launches', {
    intervalSec: 1800,
    async collect() {
      const url = launchLibraryRecentUrl();
      const payload = await fetchJson(url, {
        timeoutMs: 20_000,
        maxBytes: 12 * MIB,
        headers: launchLibraryRequestHeaders(),
      });
      const fetchedAt = new Date().toISOString();
      const results = Array.isArray(payload?.results) ? payload.results : [];
      const entities = results
        .filter((r) => r?.id)
        .map((r) => ({
          entityId: String(r.id),
          observedAt: r.net || r.window_start || fetchedAt,
          lat: Number.isFinite(Number(r.pad?.latitude)) ? Number(r.pad.latitude) : null,
          lon: Number.isFinite(Number(r.pad?.longitude)) ? Number(r.pad.longitude) : null,
          title: r.name || String(r.id),
          category: r.status?.abbrev || 'launch',
          sourceUrl: r.url || null,
          attributes: r,
        }));
      return [
        {
          snapshotKey: 'default',
          result: { fetchedAt, stale: false, count: results.length, results },
          entities,
        },
      ];
    },
  });

  // --- Tier B: FAA Special Use Airspace ---
  collectors.set('drone-airspace', {
    intervalSec: 3600,
    async collect() {
      const features = [];
      for (let page = 0; page < 5; page++) {
        const url = page === 0 ? FAA_SUA_URL : `${FAA_SUA_URL}&resultOffset=${features.length}`;
        const payload = await fetchJson(url, { timeoutMs: 25_000, maxBytes: 12 * MIB });
        if (!Array.isArray(payload?.features)) throw new Error('invalid_drone_airspace');
        features.push(...payload.features);
        const more =
          payload?.exceededTransferLimit === true ||
          payload?.properties?.exceededTransferLimit === true;
        if (!more || !payload.features.length) break;
      }
      const fetchedAt = new Date().toISOString();
      const rows = normalizeDroneAirspaceSnapshot({ features });
      const entities = rows.map((r) => ({
        entityId: String(r.id || r.name),
        observedAt: fetchedAt,
        lat: Number.isFinite(r.lat) ? r.lat : null,
        lon: Number.isFinite(r.lon) ? r.lon : null,
        title: r.name || String(r.id),
        category: r.typeCode || 'SUA',
        attributes: r,
      }));
      return [
        {
          snapshotKey: 'default',
          result: { fetchedAt, stale: false, rows },
          entities,
        },
      ];
    },
  });

  // --- Tier B: GDELT 2.0 Latest 15-min Conflict Export ---
  collectors.set('news:gdelt', {
    intervalSec: 300,
    async collect() {
      const latestUrl = await fetchLatestExport(globalThis.fetch);
      if (!latestUrl) throw new Error('gdelt_no_latest_export');
      const rawEvents = await fetchExport(latestUrl, globalThis.fetch);
      const reports = eventReports(rawEvents);
      const fetchedAt = new Date().toISOString();
      const entities = reports
        .filter((r) => r?.id || r?.url)
        .map((r) => ({
          entityId: String(r.id || r.url),
          observedAt: r.publishedAt || r.date || fetchedAt,
          lat: Number.isFinite(r.lat) ? r.lat : null,
          lon: Number.isFinite(r.lon) ? r.lon : null,
          title: r.title || r.url,
          category: r.category || 'conflict',
          severity: r.severity || null,
          sourceUrl: r.url || null,
          attributes: r,
        }));
      return [
        {
          snapshotKey: 'latest',
          result: { fetchedAt, stale: false, exportUrl: latestUrl, items: reports },
          entities,
        },
      ];
    },
  });

  return collectors;
}
