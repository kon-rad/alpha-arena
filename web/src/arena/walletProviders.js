/**
 * Multi-wallet discovery (EIP-6963 + Ronin legacy + EIP-1193) and active
 * provider selection so installed extensions like Zerion never hijack
 * MetaMask, Ronin Wallet, Rainbow, or other user-selected wallets.
 */

export const FEATURED_WALLETS = Object.freeze([
  Object.freeze({
    id: 'metamask',
    name: 'MetaMask',
    rdns: ['io.metamask', 'io.metamask.flask', 'io.metamask.mmi'],
    matchName: /metamask/i,
    downloadUrl: 'https://metamask.io/download/',
    accent: '#f6851b',
    badge: 'MM',
    detectLegacy: (win) => {
      const list = Array.isArray(win?.ethereum?.providers)
        ? win.ethereum.providers
        : win?.ethereum
          ? [win.ethereum]
          : [];
      return list.find(
        (p) =>
          p?.isMetaMask &&
          !p.isZerion &&
          !p.isRabby &&
          !p.isRainbow &&
          !p.isCoinbaseWallet &&
          !p.isRonin,
      ) || null;
    },
  }),
  Object.freeze({
    id: 'ronin',
    name: 'Ronin Wallet',
    rdns: ['com.roninchain.wallet'],
    matchName: /ronin/i,
    downloadUrl: 'https://wallet.roninchain.com/',
    accent: '#1273ea',
    badge: 'RN',
    detectLegacy: (win) => {
      if (win?.ronin?.provider) return win.ronin.provider;
      const list = Array.isArray(win?.ethereum?.providers)
        ? win.ethereum.providers
        : win?.ethereum
          ? [win.ethereum]
          : [];
      return list.find((p) => p?.isRonin) || null;
    },
  }),
  Object.freeze({
    id: 'rainbow',
    name: 'Rainbow',
    rdns: ['me.rainbow'],
    matchName: /rainbow/i,
    downloadUrl: 'https://rainbow.me/download',
    accent: '#3b82f6',
    badge: 'RB',
    detectLegacy: (win) => {
      const list = Array.isArray(win?.ethereum?.providers)
        ? win.ethereum.providers
        : win?.ethereum
          ? [win.ethereum]
          : [];
      return list.find((p) => p?.isRainbow) || null;
    },
  }),
  Object.freeze({
    id: 'coinbase',
    name: 'Coinbase Wallet',
    rdns: ['com.coinbase.wallet'],
    matchName: /coinbase/i,
    downloadUrl: 'https://www.coinbase.com/wallet/downloads',
    accent: '#0052ff',
    badge: 'CB',
    detectLegacy: (win) => {
      const list = Array.isArray(win?.ethereum?.providers)
        ? win.ethereum.providers
        : win?.ethereum
          ? [win.ethereum]
          : [];
      return list.find((p) => p?.isCoinbaseWallet) || null;
    },
  }),
  Object.freeze({
    id: 'zerion',
    name: 'Zerion',
    rdns: ['io.zerion.wallet'],
    matchName: /zerion/i,
    downloadUrl: 'https://zerion.io/download',
    accent: '#2962ef',
    badge: 'ZR',
    detectLegacy: (win) => {
      const list = Array.isArray(win?.ethereum?.providers)
        ? win.ethereum.providers
        : win?.ethereum
          ? [win.ethereum]
          : [];
      return list.find((p) => p?.isZerion) || null;
    },
  }),
]);

const STORAGE_KEY = 'arena.wallet.rdns';

const announced = new Map();
const listeners = new Set();
let listening = false;
let activeProvider = null;
let activeWalletInfo = null;

function notify() {
  const snapshot = getWalletOptions();
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {}
  }
}

export function startWalletDiscovery(win = typeof window !== 'undefined' ? window : null) {
  if (!win || listening) return;
  listening = true;
  win.addEventListener('eip6963:announceProvider', (event) => {
    const detail = event?.detail;
    if (!detail?.provider || !detail?.info) return;
    const key = detail.info.rdns || detail.info.uuid || detail.info.name;
    if (!key) return;
    announced.set(key, {
      info: {
        uuid: detail.info.uuid || key,
        name: detail.info.name || 'Browser Wallet',
        icon: typeof detail.info.icon === 'string' ? detail.info.icon : '',
        rdns: detail.info.rdns || key,
      },
      provider: detail.provider,
    });
    notify();
  });
  win.dispatchEvent(new Event('eip6963:requestProvider'));
}

export function requestWalletDiscovery(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return;
  startWalletDiscovery(win);
  win.dispatchEvent(new Event('eip6963:requestProvider'));
}

function matchFeatured(entry) {
  const rdns = (entry.info?.rdns || '').toLowerCase();
  const name = entry.info?.name || '';
  return FEATURED_WALLETS.find(
    (w) => w.rdns.includes(rdns) || w.matchName.test(name),
  );
}

/**
 * Returns a deduplicated list of wallet options:
 * - Installed wallets (EIP-6963 + legacy Ronin / MetaMask / etc.), ordered with
 *   MetaMask and Ronin first when installed.
 * - Uninstalled featured wallets with install URLs.
 */
export function getWalletOptions(win = typeof window !== 'undefined' ? window : null) {
  const installed = [];
  const usedProviders = new Set();
  const matchedFeaturedIds = new Set();

  // 1. EIP-6963 announced providers
  for (const entry of announced.values()) {
    const featured = matchFeatured(entry);
    if (featured) matchedFeaturedIds.add(featured.id);
    usedProviders.add(entry.provider);
    installed.push({
      id: featured ? featured.id : entry.info.rdns || entry.info.uuid,
      rdns: entry.info.rdns || '',
      name: featured ? featured.name : entry.info.name,
      icon: entry.info.icon || '',
      badge: featured ? featured.badge : (entry.info.name || 'W').slice(0, 2).toUpperCase(),
      accent: featured ? featured.accent : '#31d3df',
      downloadUrl: featured?.downloadUrl || '',
      installed: true,
      featured: Boolean(featured),
      provider: entry.provider,
    });
  }

  // 2. Legacy injected providers for featured wallets (e.g. window.ronin.provider)
  for (const featured of FEATURED_WALLETS) {
    if (matchedFeaturedIds.has(featured.id)) continue;
    const legacy = featured.detectLegacy(win);
    if (legacy && !usedProviders.has(legacy)) {
      matchedFeaturedIds.add(featured.id);
      usedProviders.add(legacy);
      installed.push({
        id: featured.id,
        rdns: featured.rdns[0],
        name: featured.name,
        icon: '',
        badge: featured.badge,
        accent: featured.accent,
        downloadUrl: featured.downloadUrl,
        installed: true,
        featured: true,
        provider: legacy,
      });
    }
  }

  // 3. Fallback generic window.ethereum if no provider claimed it
  if (win?.ethereum && !usedProviders.has(win.ethereum)) {
    usedProviders.add(win.ethereum);
    installed.push({
      id: 'injected',
      rdns: 'injected',
      name: 'Browser Wallet',
      icon: '',
      badge: 'EW',
      accent: '#31d3df',
      downloadUrl: '',
      installed: true,
      featured: false,
      provider: win.ethereum,
    });
  }

  // Order installed wallets: MetaMask & Ronin first, then other featured, then other EIP-6963
  const priority = new Map(FEATURED_WALLETS.map((w, i) => [w.id, i]));
  installed.sort((a, b) => {
    const pa = priority.has(a.id) ? priority.get(a.id) : 100;
    const pb = priority.has(b.id) ? priority.get(b.id) : 100;
    if (pa !== pb) return pa - pb;
    return a.name.localeCompare(b.name);
  });

  // 4. Remaining featured wallets not installed (with download links)
  const popular = FEATURED_WALLETS.filter((w) => !matchedFeaturedIds.has(w.id)).map((w) => ({
    id: w.id,
    rdns: w.rdns[0],
    name: w.name,
    icon: '',
    badge: w.badge,
    accent: w.accent,
    downloadUrl: w.downloadUrl,
    installed: false,
    featured: true,
    provider: null,
  }));

  return { installed, popular, all: [...installed, ...popular] };
}

export function subscribeWalletOptions(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setActiveWalletProvider(provider, info = null) {
  activeProvider = provider || null;
  activeWalletInfo = info ? { id: info.id, name: info.name, rdns: info.rdns || '', icon: info.icon || '' } : null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (activeWalletInfo?.rdns) sessionStorage.setItem(STORAGE_KEY, activeWalletInfo.rdns);
      else sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {}
}

export function getActiveWalletInfo() {
  return activeWalletInfo;
}

/**
 * Returns the user-selected EIP-1193 provider. If the page was reloaded,
 * restores the previously selected wallet by rdns from EIP-6963 / legacy
 * discovery before falling back to window.ethereum.
 */
export function getActiveWalletProvider(win = typeof window !== 'undefined' ? window : null) {
  if (activeProvider) return activeProvider;
  startWalletDiscovery(win);
  try {
    const savedRdns = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(STORAGE_KEY) : null;
    if (savedRdns) {
      const match = getWalletOptions(win).installed.find(
        (w) => w.rdns === savedRdns || w.id === savedRdns,
      );
      if (match?.provider) {
        activeProvider = match.provider;
        activeWalletInfo = { id: match.id, name: match.name, rdns: match.rdns, icon: match.icon };
        return activeProvider;
      }
    }
  } catch {}
  return win?.ethereum || null;
}

/** Test helper to reset module-level discovery state between test cases. */
export function resetWalletDiscoveryForTests() {
  announced.clear();
  listeners.clear();
  listening = false;
  activeProvider = null;
  activeWalletInfo = null;
}
