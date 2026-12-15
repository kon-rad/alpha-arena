import '../testSupport/registerDom.mjs';
import { createApp, nextTick } from 'vue';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AnalystCall from '../ui/views/panels/AnalystCall.vue';

const persona = {
  id: 'mira',
  name: 'Mira',
  description: 'Earth systems.',
  accent: '#a7b6f1',
};
const tick = async () => {
  await nextTick();
  await new Promise((resolve) => setImmediate(resolve));
  await nextTick();
};
const mount = (t, props) => {
  const root = document.body.appendChild(document.createElement('div'));
  const app = createApp(AnalystCall, { persona, ...props });
  app.mount(root);
  let mounted = true;
  const unmount = () => {
    if (mounted) {
      app.unmount();
      root.remove();
      mounted = false;
    }
  };
  t.after(unmount);
  return {
    root,
    unmount,
    button: (label) =>
      [...root.querySelectorAll('button')].find(
        (b) => b.textContent.trim() === label,
      ),
  };
};
test('signed-in preview sends fresh spatial context each turn, keeps frames off by default, saves a call once and ends it', async (t) => {
  const requests = [];
  let latitude = 1,
    ended = null;
  const providers = { llm: true, tts: false, stt: false, vision: true };
  t.mock.method(globalThis, 'fetch', async (url, o = {}) => {
    const body = o.body && JSON.parse(o.body);
    requests.push([url, body]);
    if (url.endsWith('/capabilities')) return Response.json(providers);
    if (url.endsWith('/auth/session'))
      return Response.json({ authenticated: true });
    if (url.endsWith('/me/calls'))
      return Response.json({ id: 'test-call', providers });
    if (url.endsWith('/turn')) return Response.json({ reply: 'Mountains.' });
    if (url.endsWith('/end')) return Response.json({ ended: true });
    assert.fail(url);
  });
  const { root, button } = mount(t, {
    getContext: () => ({ viewportCenter: [latitude, 100] }),
    onEnded: (data) => {
      ended = data;
    },
  });
  await tick();
  const camera = root.querySelector('input[type=checkbox]');
  camera.click();
  button('Start call').click();
  await tick();
  assert.equal(root.querySelectorAll('video').length, 2);
  for (const question of ['Where are we?', 'And now?']) {
    const input = root.querySelector('form input');
    input.value = question;
    input.dispatchEvent(new Event('input'));
    root
      .querySelector('form')
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await tick();
    latitude++;
  }
  const turns = requests
    .filter(([url]) => url.endsWith('/turn'))
    .map((r) => r[1]);
  assert.deepEqual(
    turns.map((r) => r.context.viewportCenter[0]),
    [1, 2],
  );
  assert.ok(turns.every((r) => !('frame' in r)));
  assert.notEqual(turns[0].requestId, turns[1].requestId);
  assert.equal(root.querySelectorAll('ol li').length, 4);
  button('End call').click();
  await tick();
  assert.deepEqual(ended, { callId: 'test-call', personaId: 'mira' });
});
test('late camera permission releases every track after the call window closes', async (t) => {
  let allow,
    stopped = 0;
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: () =>
        new Promise((resolve) => {
          allow = resolve;
        }),
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
    else delete navigator.mediaDevices;
  });
  const providers = { llm: true, stt: false, tts: false, vision: false };
  const ended = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/end')) ended.push(url);
    return Response.json(
      url.endsWith('/capabilities')
        ? providers
        : url.endsWith('/auth/session')
          ? { authenticated: true }
          : { id: 'closing', providers },
    );
  });
  const { button, unmount } = mount(t);
  await tick();
  button('Start call').click();
  await tick();
  assert.equal(typeof allow, 'function');
  unmount();
  allow({
    getTracks: () => [
      {
        stop: () => {
          stopped++;
        },
      },
    ],
  });
  await tick();
  assert.equal(stopped, 1);
  assert.equal(ended.length, 1);
});
test('a guest is sent to wallet sign-in before capture or creating a call', async (t) => {
  const calls = [];
  let signIn = false;
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);
    return Response.json(
      url.endsWith('/capabilities') ? { llm: true } : { authenticated: false },
    );
  });
  const { button } = mount(t, {
    onSignIn: () => {
      signIn = true;
    },
  });
  await tick();
  button('Wallet sign-in').click();
  await tick();
  assert.equal(signIn, true);
  assert.equal(calls.includes('/api/v1/me/calls'), false);
});
test('sending one camera frame needs explicit consent on that turn and stops on revocation', async (t) => {
  let stopped = 0;
  const track = {
      stop() {
        stopped++;
      },
    },
    stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => stream },
  });
  t.after(() => {
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
    else delete navigator.mediaDevices;
  });
  const providers = { llm: true, vision: true },
    turns = [];
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    if (url.endsWith('/turn')) {
      turns.push(JSON.parse(o.body));
      return Response.json({ reply: 'Acknowledged.' });
    }
    return Response.json(
      url.endsWith('/capabilities')
        ? providers
        : url.endsWith('/auth/session')
          ? { authenticated: true }
          : { id: 'camera-call', providers },
    );
  });
  const { root, button } = mount(t);
  await tick();
  const preview = root.querySelector('[data-analyst-webcam]');
  Object.defineProperties(preview, {
    srcObject: { configurable: true, writable: true, value: null },
    play: { value: async () => {} },
    readyState: { value: 4 },
    videoWidth: { value: 640 },
    videoHeight: { value: 480 },
  });
  button('Start call').click();
  await tick();
  assert.ok(root.querySelector('.devices'), root.textContent);
  const consent = [...root.querySelectorAll('label')]
    .find((l) => l.textContent.includes('Share camera frame'))
    .querySelector('input');
  const proto = Object.getPrototypeOf(document.createElement('canvas'));
  t.mock.method(proto, 'getContext', () => ({ drawImage() {} }));
  t.mock.method(proto, 'toDataURL', () => 'data:image/jpeg;base64,/9j/QQ==');
  for (const turn of [0, 1, 2]) {
    if (turn > 0) consent.click();
    const input = root.querySelector('form input');
    input.value = 'Question ' + turn;
    input.dispatchEvent(new Event('input'));
    root
      .querySelector('form')
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await tick();
  }
  assert.deepEqual(
    turns.map((r) => r.frame),
    [undefined, 'data:image/jpeg;base64,/9j/QQ==', undefined],
  );
  button('End call').click();
  await tick();
  assert.equal(stopped, 1);
});

test('paid calls show an exact quote before wallet signing or starting camera and inference', async (t) => {
  const caps = { llm: true, billing: { mode: 'x402', seconds: 30 } },
    calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push([url, init]);
    if (url.endsWith('/capabilities')) return Response.json(caps);
    if (url.endsWith('/session'))
      return Response.json({ authenticated: true, address: '0xabc' });
    return Response.json(
      {
        x402Version: 2,
        callId: 'call-77',
        resource: { url: location.origin + '/api/v1/me/calls' },
        accepts: [
          {
            scheme: 'exact',
            network: 'hedera:testnet',
            amount: '600000',
            payTo: '0.0.55',
            asset: '0.0.429274',
            maxTimeoutSeconds: 120,
            extra: { feePayer: '0.0.77' },
          },
        ],
        buyer: '0.0.44',
        seconds: 30,
        memo: 'call-77',
        nodeAccountId: '0.0.3',
      },
      { status: 402 },
    );
  });
  const { root, button } = mount(t);
  await tick();
  button('Start call').click();
  await tick();
  assert.ok(button('Approve payment'));
  assert.match(root.textContent, /0\.60/);
  assert.doesNotMatch(root.textContent, /Free preview/);
  assert.equal(root.querySelector('form'), null);
  button('Cancel').click();
  await tick();
  assert.equal(button('Approve payment'), undefined);
  assert.ok(calls.every(([, init]) => !init.headers?.['PAYMENT-SIGNATURE']));
});
