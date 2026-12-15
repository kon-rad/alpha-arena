import { randomUUID, createHash } from 'node:crypto';
import { authenticatedAgent, externalAgentById } from './agentNetwork.js';
import { sqliteExternalAgentSessions } from './externalAgentSessionStore.js';

const fail = (status, error) => { throw Object.assign(Error(error), { status }); };
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const transientFrames = new Map();
function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS external_agent_sessions(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
    request_id TEXT NOT NULL, request_hash TEXT NOT NULL, context TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ended_at TEXT, UNIQUE(owner,request_id));
    CREATE INDEX IF NOT EXISTS external_agent_sessions_owner ON external_agent_sessions(owner,updated_at DESC);
    CREATE TABLE IF NOT EXISTS external_agent_events(
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, sender TEXT NOT NULL,
    request_id TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE(session_id,sender,request_id));
    CREATE INDEX IF NOT EXISTS external_agent_events_session ON external_agent_events(session_id,sequence);`);
}
async function payload(req, limit = 32768) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415,'json_required');
  const chunks=[]; let size=0;
  for await (const chunk of req) { size+=chunk.length; if(size>limit) fail(413,'request_too_large'); chunks.push(chunk); }
  try { const value=JSON.parse(Buffer.concat(chunks)); if(value && typeof value==='object' && !Array.isArray(value)) return value; } catch {}
  fail(400,'invalid_json');
}
const requestId = (value) => { if(typeof value!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(value)) fail(400,'invalid_request_id'); return value; };
function context(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value)) > 8192) fail(400,'invalid_globe_context');
  return value;
}
function safeGlobe(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) fail(400,'invalid_globe_actions');
  const result={};
  if (value.flyTo != null) {
    const {latitude,longitude,altitudeKm}=value.flyTo;
    if (![latitude,longitude,altitudeKm].every(Number.isFinite) || Math.abs(latitude)>90 || Math.abs(longitude)>180 || altitudeKm<0.05 || altitudeKm>50000) fail(400,'invalid_fly_to');
    result.flyTo={latitude,longitude,altitudeKm};
  }
  if (value.layers != null) {
    if (!Array.isArray(value.layers) || value.layers.length>8 || value.layers.some(x=>!x || typeof x.id!=='string' || !/^[a-z0-9-]{1,64}$/.test(x.id) || typeof x.enabled!=='boolean')) fail(400,'invalid_layer_actions');
    result.layers=value.layers.map(({id,enabled})=>({id,enabled}));
  }
  if (Object.keys(result).length > 2) fail(400,'invalid_globe_actions');
  return result;
}
function media(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) fail(400,'invalid_media');
  const result={};
  for (const key of ['audioUrl','videoUrl']) if(value[key] != null) {
    if(typeof value[key]!=='string' || value[key].length>1000) fail(400,'invalid_media_url');
    let url; try { url=new URL(value[key]); } catch {}
    if(url?.protocol!=='https:' || url.username || url.password) fail(400,'media_url_must_be_https');
    result[key]=url.href;
  }
  if(!Object.keys(result).length) fail(400,'empty_media');
  return result;
}
function publicSession(row) { return { id:row.id, agentId:row.agent_id, status:row.status, createdAt:row.created_at, updatedAt:row.updated_at, endedAt:row.ended_at }; }
async function events(store,id,after=0,includeFrames=false) { const now=Date.now(); for(const [key,value] of transientFrames) if(value.expires<now) transientFrames.delete(key); return (await store.events(id,after)).map(e=>{const value=JSON.parse(e.payload),frame=transientFrames.get(id+':'+e.sequence);return {...e,payload:includeFrames&&frame?{...value,frame:frame.data}:value};}); }

/** Durable sessions: owner cookie for user traffic; agent bearer key for runtime polling and replies. */
export async function externalAgentCalls({db,req,path,user,send,sessionStore,findAgent,authenticateAgent}) {
  if(!/^(agent-sessions(?:\/|$)|agent-runtime(?:\/|$))/.test(path)) return false;
  if (!sessionStore) schema(db);
  const store = sessionStore ?? sqliteExternalAgentSessions(db);
  const lookup = findAgent ?? ((id) => externalAgentById(db,id));
  const authenticate = authenticateAgent ?? (() => authenticatedAgent(db,req));
  const method=req.method;
  if(path==='agent-sessions' && method==='POST') {
    if(!user) fail(401,'wallet_sign_in_required'); const b=await payload(req),id=requestId(b.requestId);
    const agent=await lookup(b.agentId); if(!agent) fail(404,'external_agent_not_found');
    const ctx=context(b.context),hash=digest([b.agentId,ctx]);
    const now=new Date().toISOString();
    const row=await store.create({id:randomUUID(),owner:user.id,agent_id:b.agentId,request_id:id,request_hash:hash,context:JSON.stringify(ctx),created_at:now,updated_at:now}); if(row.agent_id!==b.agentId||row.request_hash!==hash) fail(409,'request_id_already_used');
    send(201,publicSession(row)); return true;
  }
  if(path==='agent-sessions' && method==='GET') {
    if(!user) fail(401,'wallet_sign_in_required'); const items=await store.listOwner(user.id); send(200,{items:items.map(publicSession)}); return true;
  }
  if(path==='agent-runtime/sessions' && method==='GET') {
    const agent=await authenticate(); if(!agent) fail(401,'agent_api_key_required');
    const items=await Promise.all((await store.listAgent(agent.id)).map(async row=>({...publicSession(row),context:JSON.parse(row.context),events:await events(store,row.id,0,true)})));
    send(200,{items}); return true;
  }
  const runtime=/^agent-runtime\/sessions\/([\w-]+)(?:\/(responses))?$/.exec(path);
  if(runtime) {
    const agent=await authenticate(); if(!agent) fail(401,'agent_api_key_required');
    const row=await store.byAgent(runtime[1],agent.id); if(!row) fail(404,'session_not_found');
    if(!runtime[2] && method==='GET') { const after=Number(new URL(req.url,'http://localhost').searchParams.get('after')||0); if(!Number.isSafeInteger(after)||after<0) fail(400,'invalid_cursor'); send(200,{...publicSession(row),context:JSON.parse(row.context),events:await events(store,row.id,after,true)}); return true; }
    if(runtime[2] && method==='POST') {
      if(row.status!=='active') fail(409,'session_ended'); const b=await payload(req); const rid=requestId(b.requestId);
      if(typeof b.text!=='string'||!b.text.trim()||b.text.length>12000) fail(400,'invalid_response_text');
      const response={text:b.text.trim(),globe:safeGlobe(b.globe),media:media(b.media)};
      const now=new Date().toISOString(); const result=await store.append({id:row.id,actor:agent.id,sender:'agent',requestId:rid,encoded:JSON.stringify(response),now});
      send(result.replayed?200:201,result.replayed?{accepted:true,replayed:true}:{accepted:true}); return true;
    }
  }
  const match=/^agent-sessions\/([\w-]+)(?:\/(messages|end))?$/.exec(path);
  if(!match) return false;
  if(!user) fail(401,'wallet_sign_in_required'); const row=await store.byOwner(match[1],user.id); if(!row) fail(404,'session_not_found');
  if(!match[2]&&method==='GET') { send(200,{...publicSession(row),events:await events(store,row.id)}); return true; }
  if(match[2]==='messages'&&method==='POST') {
    if(row.status!=='active') fail(409,'session_ended'); const b=await payload(req,420000),rid=requestId(b.requestId);
    if(typeof b.text!=='string'||!b.text.trim()||b.text.length>4000) fail(400,'invalid_message'); const ctx=context(b.context),value={text:b.text.trim(),context:ctx, ...(typeof b.frame==='string'&&/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(b.frame)&&b.frame.length<400000?{frame:b.frame}:{})};
    if (b.frame != null && (typeof b.frame !== 'string' || !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(b.frame) || b.frame.length >= 400000)) fail(400,'invalid_camera_frame');
    const storedValue={text:value.text,context:value.context,...(value.frame?{frameHash:digest(value.frame)}:{})};
    const now=new Date().toISOString(); const result=await store.append({id:row.id,actor:user.id,sender:'user',requestId:rid,encoded:JSON.stringify(storedValue),now});
    if(result.replayed) { send(200,{accepted:true,replayed:true}); return true; }
    if(value.frame){for(const [key,stored] of transientFrames)if(stored.expires<Date.now())transientFrames.delete(key);transientFrames.set(row.id+':'+result.sequence,{data:value.frame,expires:Date.now()+60000});while(transientFrames.size>256)transientFrames.delete(transientFrames.keys().next().value);}
    send(201,{accepted:true}); return true;
  }
  if(match[2]==='end'&&method==='POST') { const now=new Date().toISOString(); await store.end(row.id,user.id,now); send(200,{ended:true}); return true; }
  fail(405,'method_not_allowed');
}
