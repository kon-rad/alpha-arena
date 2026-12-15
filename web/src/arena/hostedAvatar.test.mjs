import test from 'node:test';
import assert from 'node:assert/strict';
import { connectHostedAvatar } from './hostedAvatar.js';

class Stream {
  tracks = [];
  addTrack(t) {
    this.tracks.push(t);
  }
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
}
test('hosted session negotiates receive-only tracks, stops interrupted speech and releases media', async () => {
  const directions = [],
    api = [],
    tracks = [];
  let closed = false;
  class Peer extends EventTarget {
    iceGatheringState = 'complete';
    addTransceiver(kind, opts) {
      directions.push([kind, opts.direction]);
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' };
    }
    async setLocalDescription(d) {
      this.localDescription = d;
    }
    async setRemoteDescription(d) {
      assert.equal(d.type, 'answer');
      for (const kind of ['audio', 'video']) {
        const track = Object.assign(new EventTarget(), {
          kind,
          stop() {
            this.stopped = true;
          },
        });
        tracks.push(track);
        this.ontrack({ track });
      }
      this.connectionState = 'connected';
    }
    close() {
      closed = true;
    }
  }
  const video = { play: async () => {} };
  const avatar = connectHostedAvatar({
    video,
    Peer,
    Stream,
    onClosed() {},
    request: async (action, body) => {
      api.push([action, body]);
      if (action === 'avatar-ice') return { iceServers: [] };
      if (action === 'avatar-offer') return { type: 'answer', sdp: 'v=0' };
      return {};
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(directions, [
    ['video', 'recvonly'],
    ['audio', 'recvonly'],
  ]);
  assert.equal(avatar.ready(), true);
  assert.equal(video.muted, true);
  assert.equal(
    await avatar.speak('Stored reply', new AbortController().signal),
    true,
  );
  assert.equal(video.muted, false);
  avatar.stop();
  avatar.close();
  avatar.close();
  assert.equal(closed, true);
  assert.equal(video.srcObject, null);
  assert.ok(tracks.every((t) => t.stopped));
  assert.deepEqual(
    api.map(([action]) => action),
    [
      'avatar-ice',
      'avatar-offer',
      'avatar-speech',
      'avatar-stop',
      'avatar-close',
    ],
  );
  assert.ok(api[3][1].sequence > api[2][1].sequence);
});
test('a late ICE configuration cannot resurrect an abandoned peer', async () => {
  let resolve,
    peers = 0,
    released = 0;
  const avatar = connectHostedAvatar({
    video: {},
    Peer: class {
      constructor() {
        peers++;
      }
    },
    Stream,
    request: () =>
      new Promise((r) => {
        resolve = r;
      }),
    onClosed() {
      released++;
    },
  });
  avatar.close();
  resolve({ iceServers: [] });
  await new Promise((r) => setImmediate(r));
  assert.equal(peers, 0);
  assert.equal(released, 1);
  assert.equal(avatar.ready(), false);
});
test('renewal refreshes ICE credentials and scopes a late close to the same peer', async () => {
  let config = { iceServers: [] },
    hooks = [];
  class Peer extends EventTarget {
    iceGatheringState = 'complete';
    getConfiguration() {
      return config;
    }
    setConfiguration(v) {
      config = v;
    }
    addTransceiver() {}
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' };
    }
    async setLocalDescription(v) {
      this.localDescription = v;
    }
    async setRemoteDescription() {
      for (const kind of ['video', 'audio'])
        this.ontrack({
          track: Object.assign(new EventTarget(), { kind, stop() {} }),
        });
      this.connectionState = 'connected';
    }
    close() {}
  }
  const avatar = connectHostedAvatar({
    video: { play: async () => {} },
    Peer,
    Stream,
    onClosed() {},
    request: async (action, b) => {
      hooks.push([action, b.peerId]);
      if (action === 'avatar-ice') return config;
      if (action === 'avatar-extend')
        return {
          iceServers: [{ urls: 'turn:example.test', username: 'renewed' }],
        };
      return {};
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(await avatar.renew(), true);
  assert.equal(config.iceServers[0].username, 'renewed');
  avatar.close();
  assert.equal(new Set(hooks.map((row) => row[1])).size, 1);
});
