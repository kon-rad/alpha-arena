import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import ArenaBrowser from './views/panels/ArenaBrowser.vue';
import ArenaDesk from './views/panels/ArenaDesk.vue';
import ArenaDataMarket from './views/panels/ArenaDataMarket.vue';
import ArenaCharacters from './views/panels/ArenaCharacters.vue';
import { useDisplayStore } from './stores/display.js';
import { useDataLibraryStore } from './stores/dataLibrary.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useStoriesStore } from './stores/stories.js';

const settle = async () => {
  await nextTick();
  await new Promise((resolve) => setImmediate(resolve));
  await nextTick();
};

test('desktop starts two sourced tickers, isolates outages and remembers visible rows', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    if (url.endsWith('/auth/session')) return Response.json({ authenticated: false });
    if (url.endsWith('/ai')) return new Response('', { status: 503 });
    return Response.json({
      fetchedAt: new Date().toISOString(),
      items: [
        {
          id: 'btc',
          label: 'BTC',
          value: '$120',
          url: 'https://example.org/btc',
          source: 'Kraken',
        },
      ],
    });
  });
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(ArenaDesk).use(createPinia());
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
    localStorage.clear();
  });
  await settle();
  assert.deepEqual([...new Set(requests.filter((url) => url.includes('/tickers/')))].sort(), [
    '/api/v1/tickers/ai',
    '/api/v1/tickers/crypto',
  ]);
  assert.match(
    host.querySelector('.arena-tape--crypto').textContent,
    /BTC.*\$120.*Kraken/,
  );
  assert.match(
    host.querySelector('.arena-tape--ai').textContent,
    /Unavailable/,
  );
  host.querySelector('input[value="crypto"]').click();
  await nextTick();
  host.querySelector('input[value="fx"]').click();
  await settle();
  assert.equal(!!host.querySelector('.arena-tape--crypto'), false);
  assert.ok(host.querySelector('.arena-tape--fx'));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(
    JSON.parse(localStorage.getItem('alphaarena.desk.tickers.v1')).enabled,
    ['ai', 'fx'],
  );
});

test('Data marketplace opens the library from the top navigation', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [], authenticated: false }));
  const host = document.createElement('div');
  document.body.append(host);
  const pinia = createPinia();
  let opened = 0;
  useDataLibraryStore(pinia).connect({ open: () => { opened += 1; } });
  const app = createApp(ArenaDesk).use(pinia);
  app.mount(host);
  t.after(() => { app.unmount(); host.remove(); });
  const link = host.querySelector('#data-library-browse');
  assert.equal(link.getAttribute('href'), '/data');
  assert.equal(link.getAttribute('aria-controls'), 'data-library');
  link.click();
  assert.equal(opened, 1);
});

test('a deep-linked call stays docked while browsing another window', async (t) => {
  const persona = {
    id: 'mira',
    name: 'Mira',
    accent: '#ded',
    description: 'Weather analyst',
    specialties: [],
    owner: { kind: 'platform' },
    completedChats: 0,
  };
  t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json(
      url.endsWith('agents/mira')
        ? { item: persona }
        : url.includes('capabilities')
          ? { llm: true }
          : url.includes('/auth/session')
            ? { authenticated: false }
            : { items: [] },
    ),
  );
  history.replaceState(null, '', '/calls/mira');
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(ArenaBrowser).use(createPinia());
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  await settle();
  const call = host.querySelector('.arena-call-window');
  assert.ok(call);
  assert.match(call.textContent, /Mira/);
  assert.equal(host.querySelector('dialog').open, false);
  host.querySelector('nav a[href="/markets"]').click();
  await settle();
  assert.equal(location.pathname, '/markets');
  assert.equal(host.querySelector('dialog').open, true);
  assert.equal(host.querySelector('.arena-call-window'), call);
});

test('a pending data purchase can be recovered from its transaction and imported', async (t) => {
  let verified = false,
    imports = 0;
  const transaction = '0x' + 'ab'.repeat(32);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/reconcile')) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { transaction });
      verified = true;
      return Response.json({ ok: true });
    }
    if (url.endsWith('/overlay'))
      return verified
        ? Response.json({ type: 'FeatureCollection', features: [] })
        : Response.json({ error: 'Receipt pending' }, { status: 402 });
    return Response.json({
      items: [
        {
          id: 'stations',
          name: 'Weather stations',
          price: 10000,
          count: 1,
          source: 'https://example.org',
          published: '2026-01-15',
          license: 'CC0',
        },
      ],
      paidCheckout: true,
    });
  });
  const pinia = createPinia();
  const display = useDisplayStore(pinia);
  display.publishGeoImport({});
  display.connect({
    importGeoFiles(files) {
      assert.equal(files[0].name, 'Weather stations.geojson');
      imports++;
      return [{ ok: true }];
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(ArenaDataMarket).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  await settle();
  host.querySelector('article button').click();
  await settle();
  assert.match(host.textContent, /Receipt pending/);
  const input = host.querySelector('article form input');
  input.value = transaction;
  input.dispatchEvent(new Event('input'));
  host
    .querySelector('article form')
    .dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.match(host.textContent, /Overlay added/);
  assert.equal(imports, 1);
  assert.ok(!host.querySelector('article form'));
});

test('leaderboard keeps stale earnings, verified zero and unavailable separate', (t) => {
  const common = {
    owner: { kind: 'platform' },
    specialties: [],
    completedChats: 0,
    rateUsdMicrosPerSecond: 20000,
  };
  const data = {
    items: [
      { ...common, id: 'unavailable', name: 'Alpha', revenueUsdMicros: null },
      {
        ...common,
        id: 'earned',
        name: 'Bravo',
        revenueUsdMicros: 1120000,
        revenueStatus: 'stale',
        rating: 4.5,
        ratingVerifiedAt: '2026-01-20T12:00:00Z',
      },
      {
        ...common,
        id: 'zero',
        name: 'Charlie',
        revenueUsdMicros: 0,
        revenueStatus: 'verified',
      },
    ],
  };
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(ArenaCharacters, { data, path: '/leaderboard' });
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  const rows = [...host.querySelectorAll('.persona-row')];
  assert.deepEqual(
    rows.map((row) => row.querySelector('.persona-name').textContent),
    ['Bravo', 'Charlie', 'Alpha'],
  );
  assert.match(rows[0].textContent, /1.12 · Stale/);
  assert.match(rows[0].textContent, /4.5 \/ 5 · Updated/);
  assert.match(rows[1].textContent, /Revenue\s*\$0/);
  assert.match(rows[2].textContent, /Revenue\s*Unavailable/);
});

test('leaderboard ranks paid call margins and shows full wallets, observed zero and missing readings', (t) => {
  const host = document.createElement('div');
  document.body.append(host);
  const address = '0x' + 'ab'.repeat(20);
  const items = [
    {
      name: 'High sales',
      profitUsdMicros: -100,
      revenueUsdMicros: 10000,
      reserveWallet: { address, status: 'unavailable' },
    },
    { name: 'Unranked', profitUsdMicros: null, revenueUsdMicros: 30000 },
    {
      name: 'Retained earnings',
      profitUsdMicros: 10,
      revenueUsdMicros: 100,
      reserveWallet: {
        address,
        status: 'observed',
        balanceUsdcMicros: 0,
        network: 'hedera:testnet',
      },
    },
  ].map((p, i) => ({ ...p, id: String(i) }));
  const app = createApp(ArenaCharacters, {
    data: { items },
    path: '/leaderboard',
  });
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  const rows = [...host.querySelectorAll('.persona-row')];
  assert.deepEqual(
    rows.map((row) => row.querySelector('.persona-name').textContent),
    ['Retained earnings', 'High sales', 'Unranked'],
  );
  assert.equal(
    rows[0].querySelector('.persona-wallet code').textContent,
    address,
  );
  assert.match(
    rows[0].querySelector('.persona-wallet').textContent,
    /USDC balance\s*0.*hedera:testnet/,
  );
  assert.match(
    rows[1].querySelector('.persona-wallet').textContent,
    /USDC balance\s*Unavailable/,
  );
  assert.match(
    rows[2].querySelector('.persona-wallet').textContent,
    /Placeholder wallet/,
  );
});

test('character profile signs a verified release only on the matching network and rechecks its receipt', async (t) => {
  const persona = {
    id: 'mira',
    name: 'Mira',
    description: 'Weather',
    specialties: [],
    owner: { kind: 'platform' },
    payoutAvailable: true,
  };
  const wallet = '0x' + 'a'.repeat(40),
    receiver = '0x' + 'b'.repeat(40),
    hash = '0x' + 'c'.repeat(64);
  const transaction = { to: receiver, value: '0x0', data: '0x86d1a69f' };
  let chain = '0x127',
    sends = 0,
    sessionWallet = wallet;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/auth/session'))
      return Response.json({ authenticated: true, address: sessionWallet });
    const confirmed = url.endsWith('/' + hash);
    return Response.json({
      chainId: 296,
      receiver,
      network: 'hedera:testnet',
      payTo: '0.0.234',
      transaction,
      gross: '1200000',
      pending: confirmed ? '0' : '1200000',
      released: confirmed ? '1200000' : '0',
      recipients: [],
      receipt: confirmed
        ? { sender: wallet, status: 'confirmed', distributed: '1200000' }
        : null,
    });
  });
  const prev = window.ethereum;
  window.ethereum = {
    request: async ({ method, params }) => {
      if (method === 'eth_chainId') return chain;
      if (method === 'eth_requestAccounts' || method === 'eth_accounts')
        return [wallet];
      assert.equal(method, 'eth_sendTransaction');
      assert.deepEqual(params, [
        { ...transaction, from: wallet, chainId: '0x128' },
      ]);
      sends++;
      return hash;
    },
  };
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(ArenaCharacters, {
    data: { item: persona },
    path: '/agents/mira',
  });
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
    window.ethereum = prev;
    localStorage.clear();
  });
  const details = host.querySelector('.split-payout');
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
  await settle();
  assert.match(details.textContent, /1.2 USDC/);
  const release = () =>
    [...details.querySelectorAll('button')]
      .find((b) => b.textContent.trim() === 'Release to recipients')
      .click();
  release();
  await settle();
  assert.match(details.textContent, /Select the matching/);
  assert.equal(sends, 0);
  chain = '0x128';
  sessionWallet = receiver;
  release();
  await settle();
  assert.equal(sends, 0);
  sessionWallet = wallet;
  release();
  await settle();
  assert.equal(sends, 1);
  assert.match(details.textContent, /Release confirmed/);
  assert.match(details.textContent, new RegExp(hash));
});


test('every View destination opens through its owner without a legacy rail', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [], authenticated: false }));
  const host = document.createElement('div');
  document.body.append(host);
  const pinia = createPinia();
  const opened = [];
  usePanelChromeStore(pinia).connect({ open: (id) => opened.push(id) });
  useStoriesStore(pinia).connect({ open: () => { opened.push('stories'); return true; } });
  const app = createApp(ArenaDesk).use(pinia);
  app.mount(host);
  t.after(() => { app.unmount(); host.remove(); });
  for (const id of ['data-panel', 'utilities-panel', 'scene-panel', 'pp-toggles', 'stories']) {
    const menu = host.querySelector('.arena-desk__view-menu');
    menu.open = true;
    const item = host.querySelector(`[data-view-panel="${id}"]`);
    assert.ok(item && !item.disabled, `${id} is available`);
    item.click();
    assert.equal(opened.at(-1), id);
    assert.equal(menu.open, false);
  }
});
