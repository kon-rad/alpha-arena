import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import ArenaDesk from './views/panels/ArenaDesk.vue';
import ArenaAccount from './views/panels/ArenaAccount.vue';

const settle = async () => {
  await nextTick();
  await new Promise((resolve) => setImmediate(resolve));
  await nextTick();
};

const WALLET = '0x1234567890abcdef1234567890abcdef1234a1b2';

test('top nav displays wallet address ending and avatar when signed in and updates on avatar events', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/auth/session')) {
      return Response.json({
        authenticated: true,
        address: WALLET,
        avatarUrl: '/api/v1/users/u1/avatar?v=1111111111111111',
      });
    }
    if (url.endsWith('/preferences')) {
      return Response.json({ settings: {} });
    }
    return Response.json({ fetchedAt: new Date().toISOString(), items: [] });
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

  const accountLink = host.querySelector('.arena-desk__controls .arena-desk__account');
  assert.ok(accountLink);
  assert.equal(accountLink.getAttribute('href'), '/account');
  assert.equal(accountLink.getAttribute('title'), WALLET);
  assert.equal(
    accountLink.querySelector('.arena-desk__account-label')?.textContent.trim(),
    '…a1b2',
  );
  const avatarImg = accountLink.querySelector('img.arena-desk__avatar');
  assert.ok(avatarImg);
  assert.equal(
    avatarImg.getAttribute('src'),
    '/api/v1/users/u1/avatar?v=1111111111111111',
  );

  // Live update when avatar is removed
  window.dispatchEvent(
    new CustomEvent('arena:account-updated', {
      detail: { authenticated: true, address: WALLET, avatarUrl: null },
    }),
  );
  await nextTick();
  assert.equal(accountLink.querySelector('img.arena-desk__avatar'), null);
  assert.equal(
    accountLink.querySelector('.arena-desk__avatar--fallback')?.textContent.trim(),
    'B2',
  );

  // Live update when a new avatar is uploaded
  window.dispatchEvent(
    new CustomEvent('arena:account-updated', {
      detail: {
        authenticated: true,
        address: WALLET,
        avatarUrl: '/api/v1/users/u1/avatar?v=2222222222222222',
      },
    }),
  );
  await nextTick();
  assert.equal(
    accountLink.querySelector('img.arena-desk__avatar')?.getAttribute('src'),
    '/api/v1/users/u1/avatar?v=2222222222222222',
  );
});

test('ArenaAccount uploads and removes a profile avatar and notifies the top nav', async (t) => {
  let uploadedMethod = '';
  let uploadedType = '';
  let deleted = false;
  const events = [];
  const onUpdate = (e) => events.push(e.detail);
  window.addEventListener('arena:account-updated', onUpdate);
  t.after(() => window.removeEventListener('arena:account-updated', onUpdate));

  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === '/api/v1/me') {
      return Response.json({
        id: 'u1',
        address: WALLET,
        name: 'Operator',
        bio: '',
        public: 0,
        revision: 1,
        avatarUrl: null,
      });
    }
    if (url === '/api/v1/me/calls') {
      return Response.json({ items: [], memoryEnabled: false });
    }
    if (url === '/api/v1/me/avatar' && options.method === 'PUT') {
      uploadedMethod = options.method;
      uploadedType = options.headers['Content-Type'];
      return Response.json({
        avatarUrl: '/api/v1/users/u1/avatar?v=abcdef0123456789',
      });
    }
    if (url === '/api/v1/me/avatar' && options.method === 'DELETE') {
      deleted = true;
      return Response.json({ avatarUrl: null });
    }
    return Response.json({});
  });

  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(ArenaAccount, { path: '/account' }).use(createPinia());
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });

  await settle();

  const fileInput = host.querySelector('input.arena-profile-avatar__input');
  assert.ok(fileInput);
  const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'me.png', {
    type: 'image/png',
  });
  Object.defineProperty(fileInput, 'files', {
    value: [pngFile],
    configurable: true,
  });
  fileInput.dispatchEvent(new Event('change'));
  await settle();

  assert.equal(uploadedMethod, 'PUT');
  assert.equal(uploadedType, 'image/png');
  const preview = host.querySelector('img.arena-profile-avatar__img');
  assert.ok(preview);
  assert.equal(
    preview.getAttribute('src'),
    '/api/v1/users/u1/avatar?v=abcdef0123456789',
  );
  assert.deepEqual(events.at(-1), {
    authenticated: true,
    address: WALLET,
    avatarUrl: '/api/v1/users/u1/avatar?v=abcdef0123456789',
  });

  // Remove avatar
  const removeButton = [...host.querySelectorAll('.arena-profile-avatar__buttons button')]
    .find((btn) => btn.textContent.trim() === 'Remove');
  assert.ok(removeButton);
  removeButton.click();
  await settle();

  assert.equal(deleted, true);
  assert.equal(host.querySelector('img.arena-profile-avatar__img'), null);
  assert.deepEqual(events.at(-1), {
    authenticated: true,
    address: WALLET,
    avatarUrl: null,
  });
});
