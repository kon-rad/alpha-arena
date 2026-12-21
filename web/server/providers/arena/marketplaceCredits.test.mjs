import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarketplaceCreditsStore } from './marketplaceCredits.js';
import { USDC_MICROS } from './marketplaceCatalog.js';

test('listProducts exposes 8 category packs + all-access with Risk & Weather as cleared pilot pack', () => {
  const store = createMarketplaceCreditsStore();
  try {
    const { products, vault } = store.listProducts();
    assert.equal(products.length, 9);
    assert.equal(vault.chainId, 84532);
    assert.equal(vault.treasuryFeeBps, 2000);
    assert.equal(vault.publisherShareBps, 8000);

    const pilot = products.find((p) => p.id === 'risk-weather');
    assert.ok(pilot);
    assert.equal(pilot.purchasable, true);
    assert.equal(pilot.priceMicros, String(19 * USDC_MICROS));
    assert.equal(pilot.components.length, 4);

    const preview = products.find((p) => p.id === 'mobility');
    assert.ok(preview);
    assert.equal(preview.purchasable, false);
    assert.equal(preview.status, 'preview');
  } finally {
    store.close();
  }
});

test('topup quote + confirmTopup posts balanced double-entry ledger and blocks cross-account replay', () => {
  let clock = 1_766_000_000_000;
  const store = createMarketplaceCreditsStore({ now: () => clock });
  try {
    const quote = store.createTopupQuote('wallet_alice', {
      amountMicros: 25 * USDC_MICROS,
      idempotencyKey: 'quote-alice-001',
    });
    assert.equal(quote.amountMicros, String(25 * USDC_MICROS));
    assert.equal(quote.chainId, 84532);

    // Idempotent quote retry returns same quote
    const quoteRetry = store.createTopupQuote('wallet_alice', {
      amountMicros: 25 * USDC_MICROS,
      idempotencyKey: 'quote-alice-001',
    });
    assert.equal(quoteRetry.id, quote.id);

    // Confirm topup
    const confirmed = store.confirmTopup('wallet_alice', {
      quoteId: quote.id,
      txHash: '0xabc123',
      transferId: '0xabc123:0',
      amountMicros: 25 * USDC_MICROS,
    });
    assert.equal(confirmed.duplicate, false);
    assert.equal(confirmed.availableMicros, String(25 * USDC_MICROS));
    assert.equal(store.verifyLedgerBalanced(), true);

    // Replay by same owner is idempotent and does not double-credit
    const replay = store.confirmTopup('wallet_alice', {
      quoteId: quote.id,
      txHash: '0xabc123',
      transferId: '0xabc123:0',
      amountMicros: 25 * USDC_MICROS,
    });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.availableMicros, String(25 * USDC_MICROS));

    // Replay by another wallet is rejected with 409
    assert.throws(
      () =>
        store.confirmTopup('wallet_bob', {
          txHash: '0xabc123',
          transferId: '0xabc123:0',
          amountMicros: 25 * USDC_MICROS,
        }),
      /already claimed/,
    );
  } finally {
    store.close();
  }
});

test('pilot pack purchase enforces balance, extends 30d on renewal, isolates wallets, and authorizes resources', () => {
  let clock = 1_766_000_000_000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const store = createMarketplaceCreditsStore({ now: () => clock });
  try {
    // Free resource is always allowed
    assert.equal(
      store.authorizeResource(null, 'builtin:usgs-earthquakes').allowed,
      true,
    );
    // Pilot resource requires sign-in when anonymous
    assert.equal(
      store.authorizeResource(null, 'builtin:wfigs-wildfires').reason,
      'sign_in_required',
    );
    // Pilot resource requires pack when signed in without entitlement
    assert.equal(
      store.authorizeResource('wallet_alice', 'builtin:wfigs-wildfires').reason,
      'pack_required',
    );
    // Unapproved pack cannot be purchased
    assert.throws(
      () =>
        store.purchasePack('wallet_alice', {
          productId: 'mobility',
          idempotencyKey: 'buy-mobility-001',
        }),
      /not yet cleared/,
    );
    // Insufficient balance fails atomically with 402
    assert.throws(
      () =>
        store.purchasePack('wallet_alice', {
          productId: 'risk-weather',
          idempotencyKey: 'buy-rw-001',
        }),
      /Insufficient USDC credits/,
    );

    // Fund 40 USDC
    store.confirmTopup('wallet_alice', {
      txHash: '0xdef456',
      transferId: '0xdef456:0',
      amountMicros: 40 * USDC_MICROS,
    });

    // Purchase Risk & Weather ($19)
    const p1 = store.purchasePack('wallet_alice', {
      productId: 'risk-weather',
      idempotencyKey: 'buy-rw-001',
    });
    assert.equal(p1.availableMicros, String(21 * USDC_MICROS));
    assert.equal(store.verifyLedgerBalanced(), true);

    // Authorized for Alice, still denied for Bob
    assert.equal(
      store.authorizeResource('wallet_alice', 'builtin:wfigs-wildfires').allowed,
      true,
    );
    assert.equal(
      store.authorizeResource('wallet_bob', 'builtin:wfigs-wildfires').allowed,
      false,
    );

    // Renewal 10 days later extends max(current_expiry, now) + 30d (total 60d from t0)
    clock += 10 * DAY_MS;
    const p2 = store.purchasePack('wallet_alice', {
      productId: 'risk-weather',
      idempotencyKey: 'buy-rw-002',
    });
    assert.equal(p2.availableMicros, String(2 * USDC_MICROS));
    assert.equal(
      Date.parse(p2.expiresAt) - Date.parse(p1.startsAt),
      60 * DAY_MS,
    );

    // After 61 days, entitlement expires cleanly
    clock += 51 * DAY_MS;
    assert.equal(
      store.authorizeResource('wallet_alice', 'builtin:wfigs-wildfires').reason,
      'expired',
    );
    assert.equal(store.verifyLedgerBalanced(), true);
  } finally {
    store.close();
  }
});
