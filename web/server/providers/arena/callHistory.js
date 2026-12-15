import { randomUUID, createHash } from 'node:crypto';
import { createCallBilling } from './callBilling.js';
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
function key(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(value))
    fail(400, 'Request ID required');
  return value;
}
function summary(row) {
  return {
    id: row.id,
    personaId: row.persona,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}
function messages(turns) {
  return turns.flatMap((r) => [
    { role: 'user', content: r.question },
    { role: 'assistant', content: r.reply },
  ]);
}
export function callHistory(runtime, billing = createCallBilling()) {
  const capabilities = () => ({
    ...runtime.capabilities(),
    billing: billing.capabilities(),
  });
  const liveActions = new Map();
  function abortActions(id) {
    for (const controller of liveActions.get(id)?.values() || [])
      controller.abort();
  }

  const pending = new Map();
  return async function route({
    db,
    user,
    req,
    res,
    path,
    send,
    payload,
    stillSignedIn,
    callStore,
    callMemoryStore,
    characters,
    computeStore,
    researchStore,
  }) {
    if (path === 'calls/capabilities' && req.method === 'GET') {
      send(200, capabilities());
      return true;
    }
    if (!/^me\/(calls(?:\/|$)|memory$)/.test(path)) return false;
    if (!user) fail(401, 'Sign in required');
    const owner = user.id;
    const memoryStore = callMemoryStore;
    const calls = callStore;
    const listCharacters = characters;
    const compute = computeStore;
    const research = () => researchStore;
    if (path === 'me/memory') {
      if (req.method === 'PATCH') {
        const b = await payload(req);
        if (typeof b.enabled !== 'boolean') fail(400, 'Invalid consent');
        await memoryStore.setEnabled(owner, b.enabled);
      } else if (req.method !== 'GET') fail(405, 'Method unavailable');
      send(200, { enabled: await memoryStore.enabled(owner) });
      return true;
    }
    const parts = path.split('/'),
      method = req.method;
    if (parts.length === 2) {
      if (method === 'GET') {
        const rows = await calls.list(owner);
        send(200, { items: rows.map(summary), memoryEnabled: await memoryStore.enabled(owner) });
        return true;
      }
      if (method !== 'POST') fail(405, 'Method unavailable');
      const b = await payload(req),
        requestId = key(b.requestId);
      if (billing.mode === 'disabled')
        fail(503, 'Call billing is not configured');
      const persona = (await listCharacters()).find((c) => c.id === b.personaId);
      if (!persona) fail(404, 'Character not found');
      const { inserted, row } = await calls.create({ id: randomUUID(), owner,
        persona: b.personaId, requestId, startedAt: new Date().toISOString() });
      if (row.persona !== b.personaId) fail(409, 'Request ID already used');
      await billing.initialize(db, row.id);
      if (
        row.status === 'active' &&
        !(await billing.pay({
          db,
          row,
          user,
          persona,
          requestId,
          req,
          res,
          send,
          body: b,
          stillSignedIn,
          providerReady: () => runtime.capabilities().llm === true,
          url: new URL('/api/v1/me/calls', req.headers.origin).href,
        }))
      )
        return true;
      if (!(await stillSignedIn())) fail(401, 'Sign in required');
      send(inserted ? 201 : 200, {
        ...summary(
          await calls.find(row.id, owner),
        ),
        providers: capabilities(),
        billing: await billing.view(db, row.id),
      });
      return true;
    }
    const [, , id, action] = parts;
    const row = await calls.find(id, owner);
    if (!row || parts.length > 4) fail(404, 'Call not found');
    // Older preview calls have no billing record. Only an expressly free deployment can resume them.
    if (row.status === 'active' && billing.mode === 'free')
      await billing.initialize(db, id);
    if (parts.length === 3 && method === 'GET') {
      send(200, {
        ...summary(row),
        billing: await billing.view(db, row.id),
        computeReceipts: await compute.receipts(id),
        messages: messages(await memoryStore.turns(id)),
      });
      return true;
    }
    if (method !== 'POST') fail(405, 'Method unavailable');
    if (action === 'reconcile') {
      const b = await payload(req);
      await billing.recover(db, id, key(b.requestId));
      if (!(await stillSignedIn())) fail(401, 'Sign in required');
      const current = await calls.find(id, owner);
      send(200, { ...summary(current), billing: await billing.view(db, id) });
      return true;
    }
    if (action === 'end') {
      await calls.end(id);
      abortActions(id);
      if (runtime.avatar?.enabled)
        void runtime.avatar.close(id).catch(() => {});
      send(200, { ended: true });
      return true;
    }
    if (row.status !== 'active') fail(409, 'Call has ended');
    if (action === 'heartbeat') {
      const b = await payload(req),
        requestId = key(b.requestId);
      if (
        billing.mode === 'x402' &&
        !(await calls.initialSettled(id, row.request_id))
      )
        fail(409, 'Finish initial call checkout before renewing.');
      const persona = (await listCharacters()).find((c) => c.id === row.persona);
      if (!persona) fail(404, 'Character not found');
      if (
        await billing.pay({
          db,
          row,
          user,
          persona,
          requestId,
          req,
          res,
          send,
          body: b,
          stillSignedIn,
          providerReady: () => runtime.capabilities().llm === true,
          url: new URL(
            '/api/v1/me/calls/' + id + '/heartbeat',
            req.headers.origin,
          ).href,
        })
      ) {
        if (!(await stillSignedIn())) fail(401, 'Sign in required');
        send(200, {
          ...summary(
            await calls.find(id, owner),
          ),
          billing: await billing.view(db, id),
        });
      }
      return true;
    }
    if (action === 'avatar-close' && runtime.avatar?.enabled) {
      const b = await payload(req);
      if (!b.peerId) fail(400, 'Avatar peer ID required.');
      await runtime.avatar.close(id, b.peerId);
      send(200, { closed: true });
      return true;
    }
    if (!(await billing.allowed(db, id)))
      fail(402, 'Call time has expired. Renew this call to continue.');
    const deadline = await billing.expires(db, id);
    const ctrl = new AbortController();
    const actions = liveActions.get(id) || new Map();
    if (actions.has(action)) fail(409, 'Call action already in progress');
    actions.set(action, ctrl);
    liveActions.set(id, actions);
    const timer = deadline
      ? setTimeout(() => ctrl.abort(), Math.max(1, deadline - Date.now()))
      : null;
    timer?.unref();

    const disconnected = () => ctrl.abort();
    res.once?.('close', disconnected);
    const active = async () => {
      if (ctrl.signal.aborted || !(await stillSignedIn())) return false;
      const allowed = await billing.allowed(db, id);
      return !ctrl.signal.aborted && (await stillSignedIn()) && !ctrl.signal.aborted && allowed &&
        (await calls.active(id, owner)) && !ctrl.signal.aborted && (await stillSignedIn()) && !ctrl.signal.aborted;
    };
    try {
      if (action === 'transcribe') {
        const text = await runtime.transcribe(req, { signal: ctrl.signal });
        if (!(await active())) fail(409, 'Call has ended');
        send(200, { text });
        return true;
      }
      if (action?.startsWith('avatar-') && !runtime.capabilities().avatar)
        fail(503, 'Avatar bridge is unavailable.');
      if (action === 'avatar-extend') {
        const b = await payload(req);
        if (!(await active())) fail(409, 'Call has ended');
        await runtime.avatar.extend(id, deadline, b.peerId, ctrl.signal);
        send(200, { iceServers: runtime.avatar.ice(id, deadline) });
        return true;
      }
      if (action === 'avatar-ice') {
        send(200, { iceServers: runtime.avatar.ice(id, deadline) });
        return true;
      }
      if (action === 'avatar-offer') {
        const offer = await payload(req, 100 * 1024);
        if (!(await active())) fail(409, 'Call has ended');
        const answer = await runtime.avatar.offer(
          id,
          row.persona,
          offer,
          ctrl.signal,
          deadline,
        );
        if (!(await active())) {
          void runtime.avatar.close(id, offer.peerId).catch(() => {});
          fail(409, 'Call has ended');
        }
        send(200, answer);
        return true;
      }
      if (action === 'avatar-stop') {
        const b = await payload(req);
        if (!Number.isSafeInteger(b.sequence) || b.sequence < 1)
          fail(400, 'Invalid playback sequence');
        await runtime.avatar.stop(id, b.sequence, ctrl.signal, b.peerId);
        send(200, { stopped: true });
        return true;
      }
      if (action === 'speech' || action === 'avatar-speech') {
        const b = await payload(req);
        if (
          typeof b.text !== 'string' ||
          !(await calls.hasReply(id, b.text))
        )
          fail(404, 'Assistant turn not found');
        if (
          action === 'avatar-speech' &&
          (!Number.isSafeInteger(b.sequence) || b.sequence < 1)
        )
          fail(400, 'Invalid playback sequence');
        if (!(await active())) fail(409, 'Call has ended');
        const bytes = await runtime.speak(b.text, { signal: ctrl.signal });
        if (!(await active())) fail(409, 'Call has ended');
        if (action === 'avatar-speech') {
          await runtime.avatar.play(
            id,
            bytes,
            b.sequence,
            ctrl.signal,
            b.peerId,
          );
          if (!(await active())) fail(409, 'Call has ended');
          send(200, { queued: true });
          return true;
        }
        res.setHeader('Content-Type', 'audio/mpeg');
        res.statusCode = 200;
        res.end(bytes);
        return true;
      }
      if (action !== 'turn') fail(404, 'Not found');
      const b = await payload(req, 300 * 1024),
        requestId = key(b.requestId);
      if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 4000)
        fail(400, 'Invalid message');
      const text = b.text.trim();
      if (
        b.frame != null &&
        (typeof b.frame !== 'string' ||
          !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(b.frame))
      )
        fail(400, 'Invalid camera frame');
      if (JSON.stringify(b.context || {}).length > 8192)
        fail(400, 'Globe context too large');
      const digest = createHash('sha256')
        .update(JSON.stringify([text, b.context || null, b.frame || null]))
        .digest('hex');
      const prior = await calls.findTurn(id, requestId);
      if (prior) {
        if (prior.digest !== digest) fail(409, 'Request ID already used');
        send(200, { reply: prior.reply });
        return true;
      }
      if (pending.has(id)) fail(409, 'A turn is already in progress');
      pending.set(id, ctrl);
      try {
        const persona = (await listCharacters()).find((c) => c.id === row.persona);
        const history = messages(await memoryStore.recentTurns(id));
        const memory = (await memoryStore.enabled(owner))
          ? (await memoryStore.earlierQuestions(owner, id, row.persona))
              .map((r) => ({ role: 'user', content: r.question.slice(0, 350) }))
          : [];
        const researchNote = await research().latest(persona.id);
        if (!(await active())) fail(409, 'Call has ended');
        const reply = await runtime.reply({
          researchNote,
          computeBudget: compute.create({
            callId: id,
            requestId,
            digest,
            paid: billing.mode === 'x402',
          }),
          persona,
          text,
          history,
          memory,
          context: b.context || {},
          frame: b.frame,
          signal: ctrl.signal,
        });
        if (!(await active())) fail(409, 'Call is no longer active');
        if (typeof reply !== 'string' || !reply.trim() || reply.length > 12000)
          fail(502, 'Invalid provider response');
        if (!(await calls.insertTurn({ id, owner, requestId, digest, text, reply, createdAt: new Date().toISOString() }))) fail(409, 'Call is no longer active');
        send(200, { reply });
        return true;
      } finally {
        pending.delete(id);
      }
    } finally {
      clearTimeout(timer);
      actions.delete(action);
      if (!actions.size) liveActions.delete(id);
      res.off?.('close', disconnected);
    }
  };
}
