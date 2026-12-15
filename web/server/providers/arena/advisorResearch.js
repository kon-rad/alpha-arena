// Only operator research using public sources may enter this shared notebook.
import { createAnalystRuntime } from './analystRuntime.js';
import { createResearchStore } from './researchStore.js';

export function initializeResearch(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS advisor_research(
    id INTEGER PRIMARY KEY, persona TEXT NOT NULL, created TEXT NOT NULL,
    model TEXT NOT NULL, note TEXT NOT NULL, evidence TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS advisor_research_persona ON advisor_research(persona,id);`);
}

export function latestResearch(db, persona) {
  const row = db
    .prepare(
      'SELECT created,model,note,evidence FROM advisor_research WHERE persona=? ORDER BY id DESC LIMIT 1',
    )
    .get(persona);
  return row ? { ...row, evidence: JSON.parse(row.evidence) } : null;
}

export async function researchAdvisor({
  db,
  persona,
  readSources,
  env = process.env,
  fetchImpl = fetch,
  researchStore = createResearchStore({ db, env }),
}) {
  if (env.ARENA_LLM_PROVIDER !== 'owned')
    throw Error('Research requires an operator-owned model.');
  const records = await readSources(persona, {});
  const evidence = records.filter(
    (record) => record.status === 'available' && record.items?.length,
  );
  if (!evidence.length)
    throw Error('No fresh public source records available.');
  const runtime = createAnalystRuntime({
    env,
    fetchImpl,
    readSources: async () => evidence,
  });
  const note = await runtime.reply({
    persona,
    researchNote: await researchStore.latest(persona.id),
    text: 'Draft one short research note for future visitors. Identify a testable market question, cite the dated public evidence, explain uncertainty and specify what to check next. If there is no supported discrepancy, say so. An observation alone is not evidence that a market is mispriced.',
  });
  const created = new Date().toISOString();
  await researchStore.save({ persona: persona.id, created, model: env.ARENA_LLM_MODEL, note, evidence });
  return { persona: persona.id, created, note, evidence };
}
