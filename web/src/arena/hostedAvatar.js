/** Signalling is same-origin. The peer only receives the bridge's tracks. */
function until(target, event, predicate, signal) {
  return new Promise((resolve, reject) => {
    function done() {
      target.removeEventListener(event, check);
      signal.removeEventListener('abort', abort);
    }
    function check() {
      if (predicate()) {
        done();
        resolve();
      }
    }
    function abort() {
      done();
      reject(signal.reason);
    }
    target.addEventListener(event, check);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else check();
  });
}

export function connectHostedAvatar({
  video,
  request,
  onClosed,
  Peer = window.RTCPeerConnection,
  Stream = window.MediaStream,
}) {
  const ctrl = new AbortController();
  const peerId = crypto.randomUUID();
  let pc,
    stream,
    connected = false,
    playing = false,
    sequence = 0,
    offerSent = false;
  const api = (suffix, body = {}, signal = ctrl.signal) =>
    request(suffix, { ...body, peerId }, signal);
  function stop() {
    video.muted = true;
    if (!playing) return;
    playing = false;
    void api('avatar-stop', { sequence: ++sequence }).catch(() => {});
  }
  function close() {
    if (ctrl.signal.aborted) return;
    ctrl.abort();
    connected = playing = false;
    if (pc) {
      pc.onconnectionstatechange = pc.ontrack = null;
      pc.close();
    }
    stream?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    if (offerSent)
      void api('avatar-close', {}, AbortSignal.timeout(8000)).catch(() => {});
    onClosed();
  }
  async function connect() {
    if (!Peer || !Stream) throw Error('WebRTC unavailable');
    const lifetime = AbortSignal.any([ctrl.signal, AbortSignal.timeout(25000)]);
    const { iceServers } = await api('avatar-ice', {}, lifetime);
    lifetime.throwIfAborted();
    pc = new Peer({ iceServers });
    stream = new Stream();
    pc.ontrack = ({ track }) => {
      if (!['video', 'audio'].includes(track.kind)) return;
      stream.addTrack(track);
      track.addEventListener('ended', close, { once: true });
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState))
        close();
    };
    for (const type of ['video', 'audio'])
      pc.addTransceiver(type, { direction: 'recvonly' });
    await pc.setLocalDescription(await pc.createOffer());
    await until(
      pc,
      'icegatheringstatechange',
      () => pc.iceGatheringState === 'complete',
      lifetime,
    );
    const { type, sdp } = pc.localDescription;
    offerSent = true;
    const answer = await api('avatar-offer', { type, sdp }, lifetime);
    lifetime.throwIfAborted();
    await pc.setRemoteDescription(answer);
    await until(
      pc,
      'connectionstatechange',
      () => pc.connectionState === 'connected',
      lifetime,
    );
    lifetime.throwIfAborted();
    if (!stream.getVideoTracks().length || !stream.getAudioTracks().length)
      throw Error('Missing remote media');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    if (!ctrl.signal.aborted) connected = true;
  }
  void connect().catch(close);
  return {
    ready: () => connected,
    stop,
    close,
    async renew() {
      if (!connected) return false;
      try {
        const { iceServers } = await api('avatar-extend');
        if (ctrl.signal.aborted) return false;
        pc.setConfiguration({ ...pc.getConfiguration(), iceServers });
        return true;
      } catch {
        close();
        return false;
      }
    },
    async speak(text, signal) {
      if (!connected) return false;
      const seq = ++sequence;
      playing = true;
      video.muted = false;
      try {
        await video.play();
        if (signal.aborted || !playing || sequence !== seq) return true;
        await api(
          'avatar-speech',
          { text, sequence: seq },
          AbortSignal.any([ctrl.signal, signal]),
        );
        return true;
      } catch {
        if (signal.aborted) return true;
        close();
        return false;
      }
    },
  };
}
