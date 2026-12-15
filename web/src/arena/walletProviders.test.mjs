import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startWalletDiscovery,
  getWalletOptions,
  setActiveWalletProvider,
  getActiveWalletProvider,
  getActiveWalletInfo,
  resetWalletDiscoveryForTests,
} from './walletProviders.js';

function fakeWindow({ ethereum = null, ronin = null } = {}) {
  const target = new EventTarget();
  return Object.assign(target, { ethereum, ronin });
}

test('EIP-6963 discovers MetaMask, Ronin, and Zerion separately without Zerion hijacking', () => {
  resetWalletDiscoveryForTests();
  const zerionProvider = { isZerion: true, request: async () => ['0xzerion'] };
  const metamaskProvider = { isMetaMask: true, request: async () => ['0xmm'] };
  const roninProvider = { isRonin: true, request: async () => ['0xronin'] };
  const win = fakeWindow({ ethereum: zerionProvider });

  win.addEventListener('eip6963:requestProvider', () => {
    win.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
      detail: { info: { uuid: '1', name: 'Zerion', rdns: 'io.zerion.wallet', icon: '' }, provider: zerionProvider },
    }));
    win.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
      detail: { info: { uuid: '2', name: 'MetaMask', rdns: 'io.metamask', icon: '' }, provider: metamaskProvider },
    }));
    win.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
      detail: { info: { uuid: '3', name: 'Ronin Wallet', rdns: 'com.roninchain.wallet', icon: '' }, provider: roninProvider },
    }));
  });

  startWalletDiscovery(win);
  const { installed, popular } = getWalletOptions(win);
  assert.deepEqual(
    installed.map((w) => w.id),
    ['metamask', 'ronin', 'zerion'],
    'MetaMask and Ronin should appear first among installed wallets',
  );
  assert.equal(installed.find((w) => w.id === 'metamask').provider, metamaskProvider);
  assert.equal(installed.find((w) => w.id === 'ronin').provider, roninProvider);
  assert.ok(popular.some((w) => w.id === 'rainbow'));

  setActiveWalletProvider(roninProvider, installed.find((w) => w.id === 'ronin'));
  assert.equal(getActiveWalletProvider(win), roninProvider);
  assert.equal(getActiveWalletInfo().name, 'Ronin Wallet');
});

test('detects legacy window.ronin.provider when Ronin does not announce via EIP-6963', () => {
  resetWalletDiscoveryForTests();
  const zerionProvider = { isZerion: true };
  const roninProvider = { isRonin: true };
  const win = fakeWindow({ ethereum: zerionProvider, ronin: { provider: roninProvider } });

  const { installed, popular } = getWalletOptions(win);
  assert.ok(installed.some((w) => w.id === 'ronin' && w.provider === roninProvider));
  assert.ok(popular.some((w) => w.id === 'metamask' && !w.installed));
});
