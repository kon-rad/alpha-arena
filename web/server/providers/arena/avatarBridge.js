import { createHmac, randomUUID } from 'node:crypto';
import { readResponseJsonCapped } from '../common/http.js';

const fail = (status, message) => Object.assign(Error(message), { status });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const maxSdp = 64 * 1024;

function isReceiveOnly(sdp) {
  if (typeof sdp !== 'string' || sdp.length > maxSdp || !sdp.startsWith('v=0'))
    return false;
  const [, ...media] = sdp.split(/(?:^|\n)m=/);
  return (
    media.length === 2 &&
    ['audio', 'video'].every((type) =>
      media.some((section) => section.startsWith(type + ' ')),
    ) &&
    media.every((section) => {
      const directions = [
        ...section.matchAll(
          /(?:^|\n)a=(sendrecv|sendonly|recvonly|inactive)\r?(?=\n|$)/g,
        ),
      ];
      return directions.length === 1 && directions[0][1] === 'recvonly';
    })
  );
}

export function createAvatarBridge(env, fetchImpl) {
  let base;
  try {
    const url = new URL(env.ARENA_AVATAR_BASE_URL);
    if (
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (env.ARENA_AVATAR_SECRET || '').length >= 32
    )
      base = url.href.replace(/\/$/, '');
  } catch {}
  function ice(id, paidUntilMs) {
    const urls = (env.ARENA_AVATAR_TURN_URLS || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) =>
        /^turns?:[\w.:[\]-]+(?:\?transport=(?:tcp|udp))?$/.test(s),
      );
    if (!urls.length || !env.ARENA_AVATAR_TURN_SECRET) return [];
    const expiry = Math.min(Date.now() + 3600000, paidUntilMs ?? Infinity);
    if (!Number.isFinite(expiry) || expiry <= Date.now())
      throw fail(402, 'Call entitlement expired.');
    const username = Math.floor(expiry / 1000) + ':' + id;
    return [
      {
        urls,
        username,
        credential: createHmac('sha1', env.ARENA_AVATAR_TURN_SECRET)
          .update(username)
          .digest('base64'),
      },
    ];
  }
  async function send(id, action, data, signal, sequence, peerId) {
    if (
      peerId != null &&
      (typeof peerId !== 'string' || !/^[a-z0-9-]{16,80}$/i.test(peerId))
    )
      throw fail(400, 'Invalid avatar peer ID.');
    if (!base) throw fail(503, 'Avatar bridge is unavailable.');
    const iat = Math.floor(Date.now() / 1000);
    const path = '/sessions/' + encodeURIComponent(id) + '/' + action;
    const jwt =
      b64({ alg: 'HS256', typ: 'JWT' }) +
      '.' +
      b64({
        iss: 'alphaarena',
        aud: 'avatar-bridge',
        sub: id,
        act: action,
        ...(peerId && { peerId }),
        iat,
        exp: iat + 30,
        jti: randomUUID(),
      });
    const auth =
      jwt +
      '.' +
      createHmac('sha256', env.ARENA_AVATAR_SECRET)
        .update(jwt)
        .digest('base64url');
    const deadline = AbortSignal.timeout(action === 'offer' ? 18000 : 8000);
    try {
      const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const response = await fetchImpl(base + path, {
        method: 'POST',
        signal: lifetime,
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + auth,
          ...(peerId && { 'X-Arena-Peer': peerId }),
          'Content-Type': Buffer.isBuffer(data)
            ? 'audio/mpeg'
            : 'application/json',
          ...(sequence != null
            ? { 'X-Playback-Sequence': String(sequence) }
            : {}),
        },
        body: Buffer.isBuffer(data) ? data : JSON.stringify(data),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw Error();
      }
      if (action === 'offer') {
        const answer = await readResponseJsonCapped(
          response,
          maxSdp * 2,
          lifetime,
        );
        if (
          answer?.type !== 'answer' ||
          typeof answer.sdp !== 'string' ||
          answer.sdp.length > maxSdp ||
          !answer.sdp.startsWith('v=0')
        )
          throw Error();
        return { type: 'answer', sdp: answer.sdp };
      }
      await response.body?.cancel();
    } catch {
      throw fail(502, 'Avatar bridge is unavailable.');
    }
  }
  return {
    enabled: Boolean(base),
    ice,
    offer(id, personaId, offer, signal, paidUntilMs) {
      if (
        paidUntilMs != null &&
        (!Number.isSafeInteger(paidUntilMs) || paidUntilMs <= Date.now())
      )
        throw fail(402, 'Call entitlement expired.');
      if (offer?.type !== 'offer' || !isReceiveOnly(offer.sdp))
        throw fail(400, 'Invalid receive-only video offer.');
      return send(
        id,
        'offer',
        {
          personaId,
          type: 'offer',
          sdp: offer.sdp,
          ...(paidUntilMs != null
            ? { expiresAt: new Date(paidUntilMs).toISOString() }
            : {}),
        },
        signal,
        undefined,
        offer.peerId,
      );
    },
    play: (id, audio, sequence, signal, peerId) =>
      send(id, 'audio', audio, signal, sequence, peerId),
    stop: (id, sequence, signal, peerId) =>
      send(id, 'stop', {}, signal, sequence, peerId),
    extend: (id, deadline, peerId, signal) => {
      if (!Number.isSafeInteger(deadline) || deadline <= Date.now() || !peerId)
        throw fail(402, 'Call entitlement expired.');
      return send(
        id,
        'extend',
        { expiresAt: new Date(deadline).toISOString() },
        signal,
        undefined,
        peerId,
      );
    },
    close: (id, peerId) =>
      base
        ? send(id, 'close', {}, undefined, undefined, peerId)
        : Promise.resolve(),
  };
}
