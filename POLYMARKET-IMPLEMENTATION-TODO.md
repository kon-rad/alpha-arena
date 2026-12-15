# Polymarket implementation checklist

Use this checklist as the implementation plan alongside [the integration strategy](POLYMARKET-INTEGRATION-PLAN.md). A checked item means implemented and verified to the extent described; a build is not a production release.

## Files verified before planning

`AGENTS.md`, `app/AVATAR-MARKETPLACE-PLAN.md`, `app/POLYMARKET-INTEGRATION-PLAN.md`, `app/web/docs/ARENA-UI-DESIGN-SYSTEM.md`, `app/web/server/providers/arena/markets.js`, `app/web/server/providers/arena.js`, `app/web/server/providers/arena/markets.test.mjs`, `app/web/server/providers/arena/arena.test.mjs`, `app/web/src/ui/views/panels/ArenaBrowser.vue`, `app/web/src/ui/views/panels/ArenaDesk.vue`, `app/web/src/ui/arenaNavigation.test.mjs`, `app/web/server/providers/arena/account.js`, `app/web/src/arena/callCheckout.js`, `app/web/src/arena/dataPurchase.js`, `app/web/server/providers/arena/analystRuntime.js`, `app/web/server/providers/arena/advisorResearch.js`, `app/web/package.json`.

## Assumptions and breaking changes

- The existing `/markets` window is the production-facing market view; preserve existing condition-ID links, ticker consumers, globe navigation and owner isolation.
- Wallet login is identity only. Trading requires a compatible Polymarket account, current venue eligibility, funding, approvals and an explicit order signature. Never assume a Hedera login has funded a Polygon trading wallet.
- Market closing, order expiration and resolution are different events. Missing or stale values must not be displayed as current or inferred as zero. Verify protocol-specific outcome IDs before they are used for quotes or orders.
- The current first slice normalizes position IDs without a complete protocol adapter, retrieves at most 500 tags, flattens event markets, and disallows keyword search combined with category/date filters. Do not treat it as a completed catalog or execution-ready integration.
- The first advisor release drafts an order for the user's review and signature. Autonomous delegated trading remains a separately gated feature; current advisor runtime has no trading tools and must not claim execution.

## 1. Stabilize existing market work

- [x] Add initial metadata for tags, images and end dates, category/date filter controls, and a tag endpoint.
- [x] Cover basic normalization and filter validation with provider tests; run the existing market API tests and production build.
- [x] Fix the navigation test fixture's missing Pinia and verify existing keyword/status navigation, Back/Forward and globe persistence.
- [ ] Test category/date filter URLs and their navigation and pagination behavior.
- [ ] Check actual Gamma responses, image hosts, tag pagination, status values, end-date boundary semantics and V2/CTF identifier and order-book routing. Correct assumptions with fixtures and integration tests.
- [ ] Show tag-fetch failures and image fallbacks; verify allowed image hosts and content security policy. Do not silently present an incomplete category list as complete.

## 2. Complete discovery and reading view

- [ ] Model event, market, outcome and protocol version separately; retain event grouping and stable IDs, legacy condition-ID routes, outcome mapping, source timestamps, rules and explicit unknown states.
- [ ] Implement complete combined keyword/category/date filtering and stable pagination using verified upstream support or a bounded indexed catalog. Define sorting, missing-date behavior, freshness and pagination semantics; never filter only a single page and claim complete results.
- [ ] Render event-grouped cards, upstream tags, images, indicative outcome prices, status and end date. Show detail rules, quote time, executable bid/ask where available, liquidity, resolution and source link.
- [ ] Handle upstream timeouts, pagination changes, schema drift, stale data, rate limits and reconnect/resnapshot. Add accessible loading, empty, stale and retry states.
- [ ] Verify mobile, keyboard, localization and reduced-motion behavior against `app/web/docs/ARENA-UI-DESIGN-SYSTEM.md`; test multi-market events and boundary dates.

## 3. Trading account and order flow

- [ ] Verify and pin the current Polymarket SDK, supported wallet types, signer integration, credentials, CORS, asset versions, contracts and venue eligibility; use a narrow authenticated relay only where required.
- [ ] Link or create a supported Polymarket account with proof that the signed-in owner controls it. Display trading wallet, network, balances, inventory and funding/approval status. Do not collect the owner's private key.
- [ ] Build a user-signed setup and approval flow with exact spender and amounts; distinguish wallet transactions from signed orders and settlement.
- [ ] Build a buy/sell ticket for market and limit orders with amount, price, slippage, fees, order type and expiry. Fetch fresh tradability, book, tick size, minimums, allowances and balance; validate precise decimal arithmetic and show worst-case cost or proceeds.
- [ ] Require explicit wallet authorization for each exact order; invalidate review after material changes, wallet/chain changes or quote expiry. Respect venue and jurisdiction eligibility at execution.
- [ ] Submit via the verified SDK/API; persist owner-scoped intent and venue identifiers. Reconcile timeouts before retrying, and expose open, partial, filled, rejected, cancelled, expired, unknown and settlement states.
- [ ] Provide cancellation, order history, positions and resolution/redemption guidance. Test owner isolation, concurrent sessions, replay, rate limiting, insufficient funds, partial fills, outages and restarts.

## 4. Advisor integration

- [ ] Add bounded, typed tools for market search, details and fresh quotes; optionally expose the signed-in user's orders and positions with consent. Treat all venue content as untrusted.
- [ ] Add an owner-bound `propose_trade` draft, validate its market, outcome, side, amount, price and expiry, and open the same manual ticket for user review and signature.
- [ ] Feed observed venue execution and settlement status back as structured results. The advisor cannot sign, submit or claim a trade occurred without the corresponding verified result.
- [ ] Test prompt injection, cross-owner access, changed drafts, unavailable data and duplicate requests. Keep shared background research separate from user trading authority.

## 5. Release and optional delegation

- [ ] Put trading behind a separate disabled-by-default feature flag and operational kill switch; instrument freshness, rejects, unknown orders, reconciliation and upstream failures.
- [ ] Review venue terms and regional eligibility, data/image usage, secrets, SDK supply chain and integration security; document configuration and recovery.
- [ ] Exercise eligible wallet setup, a controlled approved-environment or small live trade, cancellation, settlement and recovery before enabling production; deploy and externally smoke-test the reading view and trading independently.
- [ ] Only if delegated execution is desired, implement a separate Deposit Wallet session-key design with enforceable limits, secure key storage, expiry, revocation, a kill switch and security review. If limits cannot survive signer compromise, retain per-order approval.
