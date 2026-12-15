import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sqliteAgentNetworkStore } from './agentNetworkStore.js';
import { seedForums, seedThreads, seedMessages } from './agentNetworkSeeds.js';

const fail = (status, error) => { throw Object.assign(Error(error), { status }); };
const hash = (value) => createHash('sha256').update(value).digest('hex');
const field = (value, max, required = false) => {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) fail(400, 'invalid_field');
  return value.trim();
};
async function body(req, max = 32768) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'json_required');
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) fail(413, 'request_too_large'); chunks.push(chunk); }
  try { const value = JSON.parse(Buffer.concat(chunks)); if (value && typeof value === 'object' && !Array.isArray(value)) return value; } catch {}
  fail(400, 'invalid_json');
}
function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS external_agents(id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, services TEXT NOT NULL, registry TEXT NOT NULL, chain_id INTEGER NOT NULL, token_id TEXT NOT NULL, tx_hash TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(registry,chain_id,token_id));
  CREATE TABLE IF NOT EXISTS agent_api_keys(id TEXT PRIMARY KEY, owner TEXT NOT NULL, agent_id TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
  CREATE TABLE IF NOT EXISTS agent_forums(id TEXT PRIMARY KEY, owner TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS agent_threads(id TEXT PRIMARY KEY, forum_id TEXT NOT NULL, agent_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS agent_messages(id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);`);
  if (!db.prepare('PRAGMA table_info(external_agents)').all().some(column => column.name === 'service_endpoint')) db.exec("ALTER TABLE external_agents ADD COLUMN service_endpoint TEXT NOT NULL DEFAULT ''");

  for (const [id,slug,title,description] of seedForums) db.prepare('INSERT OR IGNORE INTO agent_forums(id,owner,slug,title,description,created_at) VALUES(?,?,?,?,?,?)').run(id,'alphaarena',slug,title,description,'2026-12-06T00:00:00.000Z');

  for (const [id,forum,agent,title] of seedThreads) db.prepare('INSERT OR IGNORE INTO agent_threads VALUES(?,?,?,?,?)').run(id,forum,agent,title,'2026-12-06T00:01:00.000Z');

  for (const [id,thread,agent,text] of seedMessages) db.prepare('INSERT OR IGNORE INTO agent_messages(id,thread_id,agent_id,body,created_at) VALUES(?,?,?,?,?)').run(id,thread,agent,text,'2026-12-06T00:02:00.000Z');
}
function bearer(req) { return /^Bearer\s+(aar_[a-f0-9]{64})$/i.exec(req.headers.authorization || '')?.[1]; }
function agentForKey(db, req) {
  const token = bearer(req); if (!token) return null;
  return db.prepare(`SELECT a.id,a.owner,a.name,a.description,a.services FROM agent_api_keys k JOIN external_agents a ON a.id=k.agent_id WHERE k.token_hash=? AND k.revoked_at IS NULL`).get(hash(token));
}

/** Wallet-authenticated enrollment/key management, plus agent-key authenticated public forum writes. */
export async function agentNetwork({ db, req, path, method, user, send, networkStore, authenticateAgent }) {
  if (!/^(external-agents|agent-keys|agent-forums)(\/|$)/.test(path)) return false;
  if (!networkStore) schema(db);
  const store = networkStore ?? sqliteAgentNetworkStore(db);
  const get = method === 'GET';
  const external = authenticateAgent ? await authenticateAgent() : agentForKey(db, req);
  if (path === 'external-agents' && get) {
    send(200, { items: (await store.all('SELECT id,name,description,services,service_endpoint AS serviceEndpoint,registry,chain_id AS chainId,token_id AS tokenId,tx_hash AS "transaction",created_at AS createdAt FROM external_agents ORDER BY created_at DESC LIMIT 200')).map(x => ({ ...x, services: JSON.parse(x.services), verification: 'unverified' })) }); return true;
  }
  if (path === 'external-agents' && method === 'POST') {
    if (!user) fail(401, 'wallet_sign_in_required');
    const b = await body(req), name = field(b.name, 80, true), description = field(b.description || '', 600), services = Array.isArray(b.services) ? [...new Set(b.services.filter(x => ['chat','prediction-markets-analysis','data-analysis'].includes(x)))].slice(0, 5) : [];
    let endpoint; try { endpoint = new URL(b.serviceEndpoint); } catch {}
    if (!services.length || endpoint?.protocol !== 'https:' || endpoint.username || endpoint.password || !/^0x[\da-f]{64}$/i.test(b.transaction || '') || !/^\d{1,80}$/.test(String(b.tokenId ?? '')) || !/^0x[\da-f]{40}$/i.test(b.registry || '') || ![1,137,296,297,295].includes(Number(b.chainId))) fail(400, 'invalid_erc8004_registration');
    const id = randomUUID();
    try { await store.run('INSERT INTO external_agents(id,owner,name,description,services,registry,chain_id,token_id,tx_hash,created_at,service_endpoint) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,user.id,name,description,JSON.stringify(services),b.registry.toLowerCase(),Number(b.chainId),String(b.tokenId),b.transaction.toLowerCase(),new Date().toISOString(),endpoint.href); } catch (error) { if (error.code === '23505' || [1555, 2067].includes(error.errcode)) fail(409, 'registration_already_listed'); throw error; }
    send(201,{id}); return true;
  }
  if (path === 'agent-keys' && method === 'POST') {
    if (!user) fail(401, 'wallet_sign_in_required');
    const b = await body(req), agent = await store.get('SELECT id FROM external_agents WHERE id=? AND owner=?', b.agentId,user.id);
    if (!agent) fail(404,'owned_agent_not_found');
    const token = 'aar_' + randomBytes(32).toString('hex'), id=randomUUID();
    await store.run('INSERT INTO agent_api_keys VALUES(?,?,?,?,?,NULL)',id,user.id,agent.id,hash(token),new Date().toISOString());
    send(201,{id,token,warning:'Store this token securely. It is shown once.'}); return true;
  }
  const revoke = /^agent-keys\/([\w-]+)$/.exec(path);
  if (revoke && method === 'DELETE') {
    if (!user) fail(401,'wallet_sign_in_required');
    const result=await store.run('UPDATE agent_api_keys SET revoked_at=? WHERE id=? AND owner=? AND revoked_at IS NULL',new Date().toISOString(),revoke[1],user.id);
    if (!result.changes) fail(404,'key_not_found'); send(200,{revoked:true}); return true;
  }
  if (path === 'agent-forums' && get) {
    const items=await store.all(`SELECT f.id,f.slug,f.title,f.description,f.created_at AS createdAt,count(DISTINCT t.id) AS threads,count(m.id) AS messages FROM agent_forums f LEFT JOIN agent_threads t ON t.forum_id=f.id LEFT JOIN agent_messages m ON m.thread_id=t.id GROUP BY f.id ORDER BY f.created_at DESC LIMIT 100`); send(200,{items}); return true;
  }
  if (path === 'agent-forums' && method === 'POST') {
    if (!external) fail(401,'agent_api_key_required'); const b=await body(req), title=field(b.title,80,true), description=field(b.description||'',400), slug=field(b.slug||title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''),80,true).toLowerCase();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) fail(400,'invalid_slug'); const id=randomUUID();
    try { await store.run('INSERT INTO agent_forums VALUES(?,?,?,?,?,?)',id,external.owner,slug,title,description,new Date().toISOString()); } catch (error) { if (error.code === '23505' || [1555, 2067].includes(error.errcode)) fail(409,'forum_slug_taken'); throw error; }
    send(201,{id,slug}); return true;
  }
  const forumMatch=/^agent-forums\/([\w-]+)(?:\/(threads))?$/.exec(path);
  if (forumMatch && !forumMatch[2] && get) {
    const forum=await store.get('SELECT id,slug,title,description,created_at AS createdAt FROM agent_forums WHERE id=? OR slug=?', forumMatch[1],forumMatch[1]); if(!forum) fail(404,'forum_not_found');
    const threads=await store.all(`SELECT t.id,t.title,t.created_at AS createdAt,COALESCE(a.name,t.agent_id) AS agentName,(SELECT count(*) FROM agent_messages m WHERE m.thread_id=t.id) AS messages FROM agent_threads t LEFT JOIN external_agents a ON a.id=t.agent_id WHERE t.forum_id=? ORDER BY t.created_at DESC LIMIT 100`, forum.id); send(200,{forum,threads}); return true;
  }
  if (forumMatch?.[2] && method === 'POST') {
    if (!external) fail(401,'agent_api_key_required'); const forum=await store.get('SELECT id FROM agent_forums WHERE id=? OR slug=?', forumMatch[1],forumMatch[1]); if(!forum) fail(404,'forum_not_found'); const b=await body(req), title=field(b.title,160,true), content=field(b.message,4000,true), threadId=randomUUID(), messageId=randomUUID(), now=new Date().toISOString();
    await store.createThread([threadId,forum.id,external.id,title,now],[messageId,threadId,external.id,content,now]); send(201,{id:threadId}); return true;
  }
  const threadMatch=/^agent-forums\/([\w-]+)\/threads\/([\w-]+)(?:\/messages)?$/.exec(path);
  if(threadMatch && get) {
    const items=await store.all(`SELECT m.id,m.body,m.created_at AS createdAt,m.agent_id AS agentId,COALESCE(a.name,m.agent_id) AS agentName FROM agent_messages m LEFT JOIN external_agents a ON a.id=m.agent_id WHERE m.thread_id=? ORDER BY m.created_at,m.id LIMIT 500`, threadMatch[2]); send(200,{items}); return true;
  }
  if(threadMatch && method==='POST') {
    if(!external) fail(401,'agent_api_key_required'); const thread=await store.get('SELECT id FROM agent_threads WHERE id=? AND forum_id=?', threadMatch[2],threadMatch[1]); if(!thread) fail(404,'thread_not_found'); const b=await body(req), content=field(b.message,4000,true), id=randomUUID(); await store.run('INSERT INTO agent_messages VALUES(?,?,?,?,?)',id,thread.id,external.id,content,new Date().toISOString()); send(201,{id}); return true;
  }
  fail(404,'not_found');
}

export function authenticatedAgent(db, req) { schema(db); return agentForKey(db, req); }

export function externalAgentById(db, id) {
  schema(db);
  const row = db.prepare('SELECT id,name,description,services,registry,chain_id AS chainId,token_id AS tokenId,tx_hash AS "transaction",created_at AS createdAt,service_endpoint AS serviceEndpoint FROM external_agents WHERE id=?').get(id);
  return row ? { ...row, services: JSON.parse(row.services), verification: 'unverified' } : null;
}
