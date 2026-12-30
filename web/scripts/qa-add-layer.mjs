// Run from web after npm run build. Serve the production UI on loopback only.
// Substitute wallet sessions, keeping the real account handler and SQLite store.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { preview } from 'vite';
import puppeteer from 'puppeteer';
import { accounts } from '../server/providers/arena/account.js';
import { createPersonalSourceStore } from '../server/providers/arena/personalSources.js';

const db = new DatabaseSync(':memory:');
let user = { id: 'alice' };
const account = accounts({
  origin: '',
  personalSourceStore: createPersonalSourceStore(db, {
    secretsKey: randomBytes(32).toString('hex'),
  }),
  postgresFactory: () => ({
    async ready() {},
    async close() {},
    personas: { async initialize() {} },
    agentNetwork: { async initialize() {} },
    auth: {
      async userForSession() {
        return user;
      },
    },
  }),
});
const api = '/api/v1/personal-sources';
const server = await preview({
  configFile: false,
  envFile: false,
  preview: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'local-account-fixture',
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          if (!req.url.startsWith('/api/')) return next();
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          const send = (status, data) =>
            res.writeHead(status).end(JSON.stringify(data));
          if (req.url !== api) return send(404, {});
          account(req, res, 'personal-sources', send).catch(next);
        });
      },
    },
  ],
});
let browser;
try {
  browser = await puppeteer.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  await page.setRequestInterception(true);
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === base || ['data:', 'blob:'].includes(url.protocol))
      req.continue();
    else req.abort();
  });
  const click = (selector) => page.locator(selector).click();
  const list = () =>
    page.evaluate(async (path) => {
      const response = await fetch(path);
      return { status: response.status, ...(await response.json()) };
    }, api);
  await page.goto(base + '/?welcome=0', { waitUntil: 'domcontentloaded' });
  await click('[data-view-panel="data-panel"]');
  await click('.aa-personal-layers__add');
  await click('.aa-ps-head button');
  await page.locator('.aa-ps-form input[type=text]').fill('Field observations');
  await page
    .locator('.aa-ps-form input[type=url]')
    .fill('https://observations.example.org');
  await page.select('.aa-ps-form select:has(option[value=bearer])', 'none');
  const created = page.waitForResponse(
    (r) => r.url() === base + api && r.request().method() === 'POST',
  );
  await click('.aa-ps-form button[type=submit]');
  const response = await created;
  assert.equal(response.status(), 201);
  const { item } = await response.json();
  assert.equal(item.name, 'Field observations');
  await page.waitForSelector('.aa-ps-card strong', { visible: true });
  assert.deepEqual(
    (await list()).items.map((s) => s.id),
    [item.id],
  );
  await page.goto(base + '/?welcome=0', { waitUntil: 'domcontentloaded' });
  await click('[data-view-panel="data-panel"]');
  const row = '.aa-pl-item .aa-pl-name';
  await page.waitForSelector(row, { visible: true });
  assert.equal(await page.$eval(row, (el) => el.textContent.trim()), item.name);
  user = { id: 'bob' };
  assert.deepEqual((await list()).items, []);
  user = null;
  assert.equal((await list()).status, 401);
  console.log(
    'PASS create, list, fresh Data Layers view, owner isolation and signed-out rejection',
  );
} finally {
  await browser?.close();
  await server.close();
  await account.close();
  db.close();
}
