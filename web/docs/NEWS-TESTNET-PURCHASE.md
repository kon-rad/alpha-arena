# World News testnet purchase specification

## Verified implementation paths

- `app/AVATAR-MARKETPLACE-PLAN.md` — licensed overlays and payment recovery requirements.
- `app/web/docs/ARENA-UI-DESIGN-SYSTEM.md` — marketplace and account UI conventions.
- `app/web/server/providers/arena/personas.js` — World News candidate assigned to Dr. Vance (`atlas`) and the demo testnet recipient EVM address.
- `app/web/server/providers/arena/account.js` — wallet sessions and SQLite account store.
- `app/web/server/providers/arena/callBilling.js` — Hedera x402 offers, transfer validation, durable pending payments and mirror reconciliation for calls.
- `app/web/src/arena/callCheckout.js`, `app/web/src/arena/hederaTransfer.js` — WalletConnect signing and native HTS transaction codec.
- `app/web/src/ui/views/panels/ArenaDataMarket.vue` and `ArenaAccount.vue` — marketplace and account surfaces.
- `app/web/server/providers/news.js`, `app/web/server/providers/news/keyed.js` — current news routes, provider key and cache.

## Assumptions and compatibility

The provided recipient is an EVM address, while native HTS transfer verification requires a Hedera account ID. Resolve it through the testnet mirror and verify its EVM address and token association before offering payment. The buyer must sign in using the EVM address of the same Hedera account used for the WalletConnect signature. A WalletConnect project ID, compatible wallet, facilitator and funded test token account are required. Payment configuration must reject mainnet for this demo.

World News is currently served by a general news route and is not entitlement-gated. Adding a button alone would not prevent access. Preserve other news sources; introduce a separately gated demo endpoint or explicitly gate only World News content. The provider key remains on the server. World News API's published terms prohibit resale of data and require written permission for caching; use fictional content for a paid-access demonstration until the intended usage is authorized. A testnet designation does not itself establish those rights.

## Data and flow

Create `news_demo_payments` with payment ID, wallet owner, source ID, idempotency key, network, payer account, recipient account, asset, amount, quote/resource, transaction ID, state, signed-proof digest, validity, timestamps and settlement reference. Unique `(owner, source, request_id)` prevents duplicate offers; unique `(network, transaction_id)` prevents reuse. One outstanding pending payment per owner and source must block another charge. Persist a pending claim before facilitator settlement.

Create `news_demo_entitlements` keyed by `(owner, source)` with `expires_at`, last payment ID and update time. In one database transaction, transition a verified payment from pending to settled and extend access exactly once. Do not extend for an offered, failed, pending, mismatched or replayed transfer. Set a short, clearly displayed demo period and price through testnet-only configuration.

1. Buyer signs in and opens the Dr. Vance demo listing. The server checks entitlement, configured recipient, testnet asset and facilitator support.
2. A request ID yields a fixed x402 v2 native Hedera offer. The UI validates network, amount, recipient, account and resource before asking a Hedera wallet to sign.
3. The server validates the signed transfer, claims the pending payment durably, invokes facilitator verify/settle, and reconciles the transaction against the testnet mirror. Validate result, transaction ID, memo, asset, buyer, recipient and exact amount.
4. Only verified settlement grants timed access atomically. Show pending/recovery and transaction reference; retry the same payment without creating another charge. Reload and account switching must preserve the owner boundary.
5. A wallet-authenticated endpoint reads its entitlement and serves authorized demo data only while it is active. The marketplace and account show expiry. When authorized to use live data, the server may call the provider without returning its credential, honoring agreed retention and license terms.

## Verification

Exercise wallet and account mapping, wrong network/asset/recipient/amount, rejected signatures, simultaneous retries, facilitator timeouts, delayed mirror results, transaction reuse, restart recovery, expiry, wallet isolation and inaccessible bypass routes. Run a real testnet payment only after recipient mapping, token association, facilitator and buyer wallet are verified; record the explorer transaction and show the unlocked demo.
