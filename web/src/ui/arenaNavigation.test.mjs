import '../testSupport/registerDom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import ArenaBrowser from './views/panels/ArenaBrowser.vue';
const settle = async () => {
  await nextTick();
  await new Promise((resolve) => setImmediate(resolve));
  await nextTick();
};
test('market routes keep the globe element, preserve history filters and handle a missing quote', async (t) => {
  const id = '0x' + 'ac'.repeat(32);
  history.replaceState({ globe: true }, '', '/?layer=weather#view');
  document.body.innerHTML =
    '<canvas id="globe"></canvas><a href="/markets">Browse markets</a><div id="mount"></div>';
  const canvas = document.querySelector('canvas'),
    host = document.querySelector('#mount');
  t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json(
      String(url).includes(id)
        ? {
            item: {
              id,
              title: 'Rain?',
              status: 'closed',
              outcomes: [{ name: 'Yes', price: null }],
            },
            updates: [],
            reporting: { items: [] },
          }
        : { items: [{ id, title: 'Rain?', status: 'closed' }] },
    ),
  );
  const app = createApp(ArenaBrowser).use(createPinia());
  app.mount(host);
  t.after(() => app.unmount());
  document.querySelector('a').click();
  await settle();
  assert.equal(location.pathname, '/markets');
  assert.equal(document.querySelector('dialog').open, true);
  host.querySelector('input').value = 'rain';
  host.querySelector('input').dispatchEvent(new Event('input'));
  host.querySelector('select').value = 'closed';
  host.querySelector('select').dispatchEvent(new Event('change'));
  host
    .querySelector('form')
    .dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const listURL = location.href;
  host.querySelector('li a').click();
  await settle();
  assert.equal(location.pathname, '/markets/' + id);
  assert.match(host.textContent, /Quote unavailable/);
  history.back();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(location.href, listURL);
  await settle();
  assert.equal(host.querySelector('input').value, 'rain');
  assert.equal(host.querySelector('select').value, 'closed');
  host.querySelector('header button').click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(
    location.pathname + location.search + location.hash,
    '/?layer=weather#view',
  );
  await settle();
  assert.equal(host.querySelector('dialog').open, false);
  assert.equal(canvas, document.querySelector('canvas'));
});

test('wallet owner can sign, preview, save, sign out, and reopen a private card through Arena', async (t) => {
  const { accounts } = await import('../../server/providers/arena/account.js');
  const { Readable } = await import('node:stream');
  const { secp256k1 } = await import('@noble/curves/secp256k1');
  const { keccak_256 } = await import('@noble/hashes/sha3');
  const key = secp256k1.utils.randomPrivateKey();
  const address =
    '0x' +
    Buffer.from(
      keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(-20),
    ).toString('hex');
  window.ethereum = {
    request: async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x89';
      if (method === 'personal_sign') {
        const bytes = Buffer.from(params[0].slice(2), 'hex');
        const sig = secp256k1.sign(
          keccak_256(
            Buffer.concat([
              Buffer.from('\x19Ethereum Signed Message:\n' + bytes.length),
              bytes,
            ]),
          ),
          key,
        );
        return '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16);
      }
      return [address];
    },
  };
  let cookie = '';
  const handle = accounts({ file: ':memory:' });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const req = Readable.from(options.body ? [Buffer.from(options.body)] : []);
    const headers = Object.fromEntries(
      Object.entries(options.headers || {}).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    Object.assign(req, {
      method: options.method || 'GET',
      headers: {
        ...headers,
        host: 'localhost',
        origin: 'http://localhost',
        cookie,
      },
      socket: {},
    });
    let response;
    await handle(
      req,
      {
        setHeader(_, v) {
          cookie = v.split(';')[0];
        },
      },
      url.slice('/api/v1/'.length),
      (status, body) => {
        response = Response.json(body, { status });
      },
    );
    return response;
  });
  history.replaceState(null, '', '/agents/new');
  document.body.innerHTML = '<div id="mount"></div>';
  const host = document.querySelector('#mount'),
    app = createApp(ArenaBrowser).use(createPinia());
  app.mount(host);
  t.after(() => {
    app.unmount();
    delete window.ethereum;
  });
  async function waitFor(fn) {
    for (let i = 0; i < 50; i++) {
      await settle();
      if (fn()) return;
    }
    assert.fail(host.textContent);
  }
  const button = (s) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === s);
  const enter = async () => {
    await waitFor(() => button('Connect wallet'));
    button('Connect wallet').click();
    await waitFor(() => button('Sign challenge'));
    button('Sign challenge').click();
  };
  await enter();
  await waitFor(() => button('Save private draft'));
  for (const [index, value] of [
    [0, 'Storm'],
    [1, 'Tracks rainfall'],
    [3, 'Weather'],
  ]) {
    const field = host.querySelectorAll('main form input,main form textarea')[
      index
    ];
    field.value = value;
    field.dispatchEvent(new Event('input'));
  }
  await settle();
  assert.match(host.querySelector('main section').textContent, /Storm/);
  host
    .querySelector('form')
    .dispatchEvent(new Event('submit', { cancelable: true }));
  await waitFor(() => location.pathname.startsWith('/my/agents/'));
  const draftPath = location.pathname;
  host.querySelector('nav a[href="/account"]').click();
  await waitFor(() => button('Sign out'));
  button('Sign out').click();
  await waitFor(() => location.pathname === '/sign-in');
  history.replaceState(null, '', draftPath);
  window.dispatchEvent(new Event('popstate'));
  await enter();
  await waitFor(() => host.querySelector('main form input')?.value === 'Storm');
});
