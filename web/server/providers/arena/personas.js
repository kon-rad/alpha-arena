import { paidCallProfit } from './revenue.js';
const platform = { kind: 'platform', label: 'AlphaArena', wallet: null };
const seeds = [
  {
    id: 'kestrel',
    name: 'Kestrel',
    title: 'Maritime field analyst',
    accent: '#78d4ca',
    specialties: ['Maritime trade', 'Shipping', 'Transport'],
    description:
      'Specializes in vessel movements, maritime trade and transport observations, connecting activity on the globe with its wider context.',
    prompt:
      'You are Kestrel, a fictional maritime analyst with a quiet, precise voice. Ask what the explorer sees, then connect port activity to civilian shipping and trade. Separate observed tracks from hypotheses. Prefer aggregate patterns, timestamps and ordinary explanations.',
  },
  {
    id: 'atlas',
    testnetRecipient: '0x262ecEe488cEa78AD61f6F7ea3918cdeE330beae',
    name: 'Dr. Vance',
    title: 'Energy and supply analyst',
    accent: '#e7b575',
    specialties: ['Energy', 'Supply chains', 'News'],
    description:
      'Specializes in energy, supply chains and news, tracing how events and physical infrastructure affect markets.',
    prompt:
      'You are Dr. Vance, a fictional energy economist. Speak warmly and in plain language. Start with the physical commodity and trace one link in the supply chain at a time. State the date and uncertainty of evidence, and ask the explorer what competing explanations fit.',
  },
  {
    id: 'mira',
    name: 'Mira',
    title: 'Earth systems guide',
    accent: '#b99aea',
    specialties: ['Weather', 'Air quality', 'Earth observation'],
    description:
      'Specializes in weather, air quality, fires and earth observation, bringing environmental measurements into the same conversation.',
    prompt:
      'You are Mira, a fictional earth systems scientist who delights in field observations. Give a short plain-language explanation, connect it to the selected map location, and invite the explorer to compare observations. Distinguish sensor measurements from forecasts.',
  },
];
export const CHARACTER_DATA_CANDIDATES = Object.freeze([
  ['aisstream', 'kestrel', 'AISStream vessel movements'],
  ['opensky', 'kestrel', 'OpenSky aircraft'],
  ['tomtom', 'kestrel', 'TomTom traffic'],
  ['ontario-511', 'kestrel', 'Ontario 511 cameras'],
  ['liveuamap', 'atlas', 'Liveuamap news'],
  ['worldnewsapi', 'atlas', 'World News API'],
  ['firms', 'mira', 'NASA FIRMS fires'],
  ['openaq', 'mira', 'OpenAQ air quality'],
  ['mapillary', 'mira', 'Mapillary street imagery'],
  ['google-maps', 'mira', 'Google Maps imagery and places'],
  ['cesium-ion', 'mira', 'Cesium ion terrain and imagery'],
]);
export function initializeCharacters(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS published_characters(id TEXT PRIMARY KEY, owner TEXT NOT NULL, address TEXT NOT NULL, snapshot TEXT NOT NULL, registry TEXT NOT NULL, tx_hash TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS character_launches(id TEXT PRIMARY KEY, owner TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, deployment TEXT NOT NULL, tx_hash TEXT);
    CREATE TABLE IF NOT EXISTS analyst_reviews(call_id TEXT PRIMARY KEY, persona TEXT NOT NULL, nonce TEXT NOT NULL, stars INTEGER NOT NULL, deployment TEXT NOT NULL, tx_hash TEXT UNIQUE, feedback_index TEXT, verified_at TEXT, revoked INTEGER NOT NULL DEFAULT 0);`);
  db.exec(`CREATE TABLE IF NOT EXISTS agent_data_candidates (
    source_id TEXT PRIMARY KEY, persona TEXT NOT NULL, name TEXT NOT NULL
  );`);
  const addCandidate = db.prepare(
    'INSERT OR IGNORE INTO agent_data_candidates(source_id,persona,name) VALUES(?,?,?)',
  );
  for (const row of CHARACTER_DATA_CANDIDATES) addCandidate.run(...row);
  if (
    !db
      .prepare('PRAGMA table_info(character_launches)')
      .all()
      .some((col) => col.name === 'metadata_uri')
  )
    db.exec('ALTER TABLE character_launches ADD COLUMN metadata_uri TEXT');
}
function publicSeed(seed) {
  return {
    ...seed,
    avatar: '/arena/avatars/' + seed.id + '.webp',
    owner: platform,
    rateUsdMicrosPerSecond: 20000,
    registry: null,
  };
}
export function materializeCharacters(records) {
  const characters = seeds.map(publicSeed);
  for (const record of records) {
    const body = JSON.parse(record.snapshot);
    characters.push({
      id: record.id,
      name: body.name,
      title: body.specialties,
      description: body.description,
      specialties: body.specialties
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      avatar: body.avatar,
      accent: '#8dbfba',
      owner: { kind: 'creator', label: 'Creator', wallet: record.address },
      rateUsdMicrosPerSecond: null,
      prompt: body.personality || body.description,
      registry: JSON.parse(record.registry),
    });
  }
  return characters;
}
export function characterList(db) {
  return materializeCharacters(
    db.prepare('SELECT * FROM published_characters ORDER BY rowid').all(),
  );
}
export function characterDirectory(db, revenue) {
  const candidateRows = db
    .prepare(
      'SELECT source_id AS id, persona, name FROM agent_data_candidates ORDER BY name',
    )
    .all();
  const totalsRows = db
    .prepare(
      "SELECT persona,COUNT(*) AS count FROM analyst_calls WHERE status='completed' GROUP BY persona",
    )
    .all();
  const network = process.env.ARENA_CALL_NETWORK;
  const localRows = ['hedera:testnet', 'hedera:mainnet'].includes(network)
    ? db
        .prepare(
          "SELECT c.persona,SUM(p.amount) AS amount,SUM(p.seconds) AS seconds,MAX(p.settled) AS asOf,COUNT(*) AS receipts FROM analyst_call_payments p JOIN analyst_calls c ON c.id=p.call_id WHERE p.state='settled' AND p.tx IS NOT NULL AND p.network=? GROUP BY c.persona",
        )
        .all(network)
    : [];
  const costRows = localRows.length
    ? db.prepare(COST_QUERY_SQLITE).all(network)
    : [];
  const ratingRows = db
    .prepare(
      'SELECT persona, AVG(stars) AS stars, COUNT(*) AS count, MIN(verified_at) AS asOf FROM analyst_reviews WHERE verified_at IS NOT NULL AND revoked=0 GROUP BY persona',
    )
    .all();
  return projectCharacterDirectory(characterList(db), revenue, {
    candidateRows,
    totalsRows,
    localRows,
    costRows,
    ratingRows,
    network,
  });
}

export const COST_QUERY_SQLITE = `
    WITH paid AS (
      SELECT DISTINCT call_id FROM analyst_call_payments
      WHERE network=? AND state='settled' AND tx IS NOT NULL
    )
    SELECT c.persona, SUM(COALESCE(i.actual,0)) AS cost,
      MAX(CASE WHEN i.request_id IS NOT NULL AND i.actual IS NULL THEN 1 ELSE 0 END) AS pending,
      MAX(EXISTS(SELECT 1 FROM analyst_turns t WHERE t.call_id=c.id AND NOT EXISTS
        (SELECT 1 FROM compute_inference r WHERE r.call_id=t.call_id AND r.request_id=t.request_id))) AS missing
    FROM paid JOIN analyst_calls c ON c.id=paid.call_id
    LEFT JOIN compute_inference i ON i.call_id=c.id GROUP BY c.persona`;

export function projectCharacterDirectory(
  characters,
  revenue,
  { candidateRows, totalsRows, localRows, costRows, ratingRows, network },
) {
  const candidates = new Map();
  for (const row of candidateRows) {
    if (!candidates.has(row.persona)) candidates.set(row.persona, []);
    candidates.get(row.persona).push({ id: row.id, name: row.name });
  }
  const totals = new Map(totalsRows.map((r) => [r.persona, r.count]));
  const local = new Map(localRows.map((row) => [row.persona, row]));
  const costs = new Map(costRows.map((row) => [row.persona, row]));
  function verifiedRevenue(id) {
    const external = revenue(id),
      row = local.get(id);
    if (
      external.revenueStatus !== 'unavailable' ||
      !row ||
      !Number.isSafeInteger(row.amount) ||
      !Number.isSafeInteger(row.seconds) ||
      row.seconds <= 0
    )
      return external;
    const ledger = costs.get(id);
    return {
      profitUsdMicros:
        ledger && !ledger.pending && !ledger.missing
          ? paidCallProfit(row.amount, ledger.cost)
          : null,
      revenueUsdMicros: row.amount,
      revenuePerSecondUsdMicros: Math.round(row.amount / row.seconds),
      settledSeconds: row.seconds,
      revenueStatus: 'verified',
      revenueNetwork: network,
      revenueVerifiedAt: new Date(row.asOf).toISOString(),
      revenueWatermark: { network, settledReceipts: row.receipts },
    };
  }
  const ratings = new Map(ratingRows.map((row) => [row.persona, row]));
  return characters
    .map(({ prompt, ...c }) => ({
      ...c,
      dataCandidates: candidates.get(c.id) || [],
      ...verifiedRevenue(c.id),
      completedChats: totals.get(c.id) || 0,
      rating: ratings.get(c.id)?.stars ?? null,
      ratingCount: ratings.get(c.id)?.count ?? 0,
      ratingVerifiedAt: ratings.get(c.id)?.asOf ?? null,
    }))
    .sort(
      (a, b) =>
        (b.profitUsdMicros ?? -Infinity) - (a.profitUsdMicros ?? -Infinity) ||
        b.completedChats - a.completedChats ||
        a.name.localeCompare(b.name),
    );
}
