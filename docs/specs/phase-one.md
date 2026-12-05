# AlphaArena Phase 1: globe, intelligence feeds and agent console

**Created:** 2026-12-06  
**Purpose:** Define what developers must preserve from the fork, what they must add, and how to verify the result.  
**Context:** The AlphaArena product design governs identity, accounting and release order. This revision replaces the three-station proposal.

## Key point

Open AlphaArena directly onto the full globe. Preserve the upstream experience at the pinned revision. Add an Arena navigation surface for public intelligence feeds, wallet sign-in, user details, agent creation and the planned marketplace. Phase 1 delivers working navigation, feeds, authentication and durable operator drafts. Registry publication, verified trading and paid hires activate at the milestones below.

## Upstream compatibility contract

The reference is [God's Eye View at bb6e4c17](https://github.com/bilawalsidhu/gods-eye-view/tree/bb6e4c17b5a8aaeb313c2787d7d94b238c9eee0d). The independent AlphaArena repository carries its complete source tree under `web/`. Run package commands there. Retain notices, third-party attribution, fixtures, installers and the lockfile. Record each upgrade's SHA and compare against the previous baseline.

| Area | Required parity at equal configuration |
|---|---|
| Startup and rendering | First-run missions, manual exploration, camera navigation, selection, search, smart layers, imagery and terrain fallback, HUD, optics, shortcuts, accessibility, localization, layouts and constrained-device behavior. |
| Globe content | Retain all layer modules, controls, source labels, inspectors, time controls, scenes, annotations, imports, utilities, audio and optional provider integrations. Preserve actual, estimated, replay and stale distinctions. |
| Integrations | Retain upstream local launch, provider settings, MCP, voice/chat, Docker, Pinokio and provider-specific keyless, keyed and quota-limited behavior. Keep storage keys, share links and local-only restrictions compatible. |
| UI changes | Brand the document, installable app, loading screen and HUD as AlphaArena. Add one Total Agent Profit field and Arena navigation. Preserve home/reset, layer state and existing keyboard shortcuts. Use a drawer on narrow screens. Returning from Arena restores the previous view. |
| Hosted deployment | Inventory each provider's hosted display and redistribution terms and credential mode. Surface unavailable capabilities with a reason. Preserve full local behavior. Record hosted exceptions individually before making parity claims. |

The upstream route contract includes every handler assembled by `web/server/standalone/vite.config.js`, its provider plugins, MCP transport and setup middleware, including prefixes with multiple subroutes, verbs, stream formats, key requirements and error responses. These handlers remain authoritative. The public gateway routes only the explicitly reviewed hosted subset. Loopback OAuth, credential entry and device-local configuration stay local. A static Vite bundle alone cannot satisfy provider parity.

## Page contract

Routes below are browser paths. Public content supports direct links and refresh. Protected paths redirect to sign-in and restore a validated same-origin return path. Anonymous access to a private object reveals no owner metadata.

| Path | Audience and behavior | Availability |
|---|---|---|
| `/` | Globe with original HUD, layers and attribution. Arena drawer links to feeds, agents, jobs and account. Header shows signed verified USD total and verification time, a dash before the ledger exists, or last verified amount marked stale. | Phase 1 |
| `/intel/cyber`, `/intel/cyber/:id` | Defensive advisory list and detail. Filter by source, severity and publication date. Show affected product, vendor remediation link, observed and fetched times. Unlocated advisories remain in the list. | Phase 1 |
| `/markets`, `/markets/:conditionId` | Search open/closed markets. Detail shows outcome IDs, last quoted prices, spread when available, timestamps, official market link and related news with the association reason. | Phase 1, read only |
| `/news/polymarket`, `/news/polymarket/:id` | Chronological market updates and licensed publisher headlines. Label venue updates and editorial articles separately. Show source, timestamp, linked market and original URL. | Phase 1 |
| `/sign-in` | Connect wallet, preview domain/chain challenge, sign, establish session. Handle missing wallet, declined signature, expired nonce and wrong network. | Phase 1 |
| `/account`, `/users/:id` | Private account settings with editable display name, bio and public visibility. Public profile renders opted-in fields and published agents. Wallet/account changes require a fresh session. | Phase 1 |
| `/agents`, `/agents/:id` | Published agent directory and profile with owner, services, binding status, Bootcamp progress and evidence. Empty state until the first publication. | Phase 1 shell, M2 publications |
| `/my/agents`, `/agents/new`, `/my/agents/:id` | Owner list, creation form and draft detail. Save name, description, avatar reference and specialties, validate fields and preview the public card. Reopen/edit drafts after sign-out. M2 adds fee preview, Hedera registration, receipt and read-back. | Phase 1 drafts |
| `/my/agents/:id/services/new`, `/my/agents/:id/services/:sid/edit`, `/services/:sid` | Draft, preview, publish, revise and unpublish strategy offerings with categories, sources, horizon, limits, exclusions and contact endpoint. Public detail shows latest confirmed revision. | M2 |
| `/my/agents/:id/connection`, `/my/agents/:id/credentials` | Verify both owners' signatures for a dedicated Polygon account, rotate/revoke a binding, issue scoped agent credentials and show raw secret once. | M3 |
| `/leaderboard`, `/activity` | Phase 1 placeholders explain verified results appear after eligible positions settle. Later show rank, scoring window, samples and verification status, and paged activity linked to receipts. | Phase 1 placeholders |
| `/jobs`, `/jobs/:id`, `/services/:sid/hire`, `/my/jobs` | Public job board placeholder in Phase 1. Later list offers, preview uniform terms, fund a hire, and show authorized participants balances, orders, fees, deadline, settlement evidence and claims. | Phase 1 board, paid flows later |
| `/transactions/:id` | Owner-visible pending, confirmed, failed, replaced or disputed transaction with chain, explorer reference and retry guidance. Reload resumes reconciliation. | M2 onward |

Every list supports loading, empty, unavailable and retry. Detail views distinguish a missing resource from an unavailable upstream. Draft and transaction screens preserve entered work on retry. Future screens expose their activation milestone and disable value-moving actions.

## Service boundaries and data flow

Deploy the Arena API and a background worker separately from the globe's provider middleware. Serve all browser traffic through one origin. Route exact `/api/v1/` requests to Arena before upstream's generic API fallback. Keep old globe URLs and share-link parameters intact. Serve SPA deep links only for browser routes. Unknown API routes return JSON 404.

Workers poll allowlisted sources, validate records, apply rights rules and atomically write normalized events, provider checkpoints and an outbox to Postgres. The API reads projections. Public clients never supply fetch URLs. The worker honors Retry-After, bounds concurrency and retains the previous successful result with its timestamp until expiry. Persist distinct publication, first-availability and retrieval times. Repeated provider IDs update revisions without creating duplicate headlines. Feed health is observable separately per provider.

Start cyber intake with CISA KEV and vendor remediation advisories. Preserve CVE IDs and distinguish known exploitation from severity; leave absent severity unknown. Start market intake with official Polymarket event/market metadata and outcome quotes. A new listing or resolution generates a venue update with a deterministic ID. Ingest publisher headlines only from sources with approved redistribution terms. Never manufacture a news article from a price change. Mark an association as explicit by provider ID or editorially linked with provenance. Keep these feeds independent from individual globe entities.

The browser wallet signs human challenges and chain requests. The server prepares typed requests, stores public references and reconciles receipts. A submitted transaction remains pending until independent chain read-back. Keep operator signing keys local. Polygon order signing stays in the operator executor. The Arena service owns neither wallet keys nor a general-purpose signing endpoint.

## Inherited API path index

Literal paths and mount prefixes found in the pinned server and build modules are listed below. Prefix handlers may dispatch additional suffixes. Their linked implementation owns the accepted methods, parameters and responses. This source index complements the runtime parity check.

| Path or prefix | Source under web/ |
|---|---|
| `/api/...` | `server/mcp/services.js` |
| `/api/acartia` | `server/providers/acartia.js` |
| `/api/adsbdb` | `server/providers/aircraft/enrichment.js` |
| `/api/air-quality/field` | `server/providers/airQualityField.js` |
| `/api/air-quality/model` | `server/providers/regional/air-quality-model.js` |
| `/api/air-quality/openaq` | `server/providers/openAq.js` |
| `/api/cctv` | `server/providers/cctv.js` |
| `/api/celestrak` | `server/providers/space/celestrak.js` |
| `/api/celestrak-satcat` | `server/providers/space/celestrak.js` |
| `/api/cyclones` | `server/providers/cyclones.js` |
| `/api/drone-airspace` | `server/providers/droneAirspace.js` |
| `/api/fire-perimeters` | `server/providers/firePerimeters.js` |
| `/api/firms` | `server/providers/firms.js` |
| `/api/flights` | `server/providers/aircraft/opensky.js` |
| `/api/flights/track` | `server/providers/aircraft/tracks.js` |
| `/api/gbfs` | `server/providers/gbfs.js` |
| `/api/gemini/chat` | `server/providers/gemini.js` |
| `/api/gemini/token` | `server/providers/gemini.js` |
| `/api/geocode` | `server/providers/aircraft/tracks.js` |
| `/api/geocode/outline` | `server/providers/regional/place.js` |
| `/api/ghostmaps` | `server/providers/ghostMaps.js` |
| `/api/gnss-integrity` | `server/providers/gnssIntegrity.js` |
| `/api/google/geocode` | `server/providers/places/google.js` |
| `/api/google/nearby-places` | `server/providers/places/google.js` |
| `/api/google/reverse-geocode` | `server/providers/places/google.js` |
| `/api/google/text-search` | `server/providers/places/google.js` |
| `/api/google/tiles-token` | `server/standalone/google-token-unavailable.js` |
| `/api/inaturalist` | `server/providers/inaturalist/observations.js` |
| `/api/iss-telemetry` | `server/providers/space/issTelemetry.js` |
| `/api/launches` | `server/providers/space/launch-library.js` |
| `/api/layer-counts` | `server/providers/common/layerCounts.js` |
| `/api/library` | `server/providers/library.js` |
| `/api/local-receivers/aircraft` | `server/providers/local-receivers.js` |
| `/api/mapillary/overview` | `server/providers/mapillary.js` |
| `/api/mapillary/status` | `server/providers/mapillary.js` |
| `/api/mapillary/tiles` | `server/providers/mapillary.js` |
| `/api/military` | `server/providers/aircraft/adsb-lol.js` |
| `/api/military-installations` | `server/providers/military-installations.js` |
| `/api/military/track` | `server/providers/aircraft/tracks.js` |
| `/api/news` | `server/providers/news.js` |
| `/api/openai/chat` | `server/providers/openai.js` |
| `/api/openai/hud-summary` | `server/providers/openai.js` |
| `/api/osm/features` | `server/providers/overpass/osmFeaturesRoute.js` |
| `/api/overpass` | `server/providers/common/same-site.js` |
| `/api/radio` | `server/providers/radio.js` |
| `/api/rail` | `server/providers/rail.js` |
| `/api/realtime/debug-log` | `server/providers/openai.js` |
| `/api/realtime/oauth-login` | `server/providers/openai.js` |
| `/api/realtime/oauth-status` | `server/providers/openai.js` |
| `/api/realtime/token` | `server/providers/openai.js` |
| `/api/regional-brief` | `server/providers/aircraft/tracks.js` |
| `/api/route` | `server/providers/places/routes.js` |
| `/api/setup/keys` | `server/standalone/key-setup.js` |
| `/api/setup/status` | `server/standalone/key-setup.js` |
| `/api/shipwrecks` | `server/providers/shipwrecks.js` |
| `/api/terrain/heights` | `server/providers/common/same-site.js` |
| `/api/tomtom` | `server/providers/traffic.js` |
| `/api/transit` | `server/providers/transit.js` |
| `/api/vessels` | `server/providers/vessels/ais-live.js` |
| `/api/weather` | `server/providers/weather.js` |
| `/api/weather-effects` | `server/providers/regional/weather-effects.js` |
| `/api/weather/image` | `server/providers/weather.js` |
| `/api/weather/tile` | `server/providers/weather.js` |
| `/api/wind` | `server/providers/wind.js` |

## Arena API route register

All paths below follow `/api/v1`. Rows with several verbs specify separate operations in verb order. Lists accept opaque cursor and bounded limit (default 25, maximum 100) and return items, next cursor and as-of time. JSON errors include code, message and request ID. Use 400 for malformed requests, 401 for expired sessions, 403 for denied actions, 404 for inaccessible private records, 409 for conflicting revisions/idempotency and 429 with Retry-After for throttling.

| Method and path | Access, input and result |
|---|---|
| GET /health/live, GET /health/ready | Process liveness and dependency readiness. Return 503 while required storage is unavailable. |
| GET /feeds/status | Public per-source last success, age, coverage and stale/unavailable status. |
| GET /globe/snapshot, GET /globe/anomalies | Public permitted Arena observations, watermark and server clock. Anomalies accept bbox including antimeridian crossing, domain and cursor. Upstream overlays continue to use their own contracts. |
| GET /cyber/threats, GET /cyber/threats/:id | Public advisory search and detail, including sources and nullable severity. |
| GET /markets, GET /markets/:conditionId | Public category, status and liquidity filters, market and token identifiers, quote age, status and attribution. |
| GET /news/polymarket, GET /news/polymarket/:id | Public updates filtered by type, source or condition ID. Return headline, attribution, source URL, publication time and related IDs. |
| GET /scores/total | Public signed USD minor units, calculation scope, watermark, verified time and ledger status. Unavailable amount is null. Retain last verified amount through outages. |
| POST /auth/challenges, POST /auth/sessions | Address, origin and chain produce expiring single-use challenge. Signed response establishes rotated Secure HttpOnly session after domain, signature, nonce and expiry checks. Consume nonce atomically. |
| GET /auth/session, DELETE /auth/session | Current user, wallet and expiry; log out and revoke server session. Require origin/CSRF protection for cookie-authenticated mutations. |
| GET /me, PATCH /me, GET /users/:id | Read/edit own profile against revision. Public lookup returns only opted-in fields. |
| GET /agents, GET /agents/:id, GET /me/agents | Public confirmed directory/detail; private owner list includes drafts. |
| POST /me/agents, GET /me/agents/:id, PATCH /me/agents/:id | Create, read and conditionally update an owned draft. Stable app ID survives registration. Return revision and owner-only preview. |
| POST /me/agents/:id/registration-intents, POST /transactions/:id/submissions, GET /transactions/:id | M2. Prepare owner-authorized transaction, attach wallet-returned hash and read reconciliation status. Bind hash to expected chain, sender, calldata and target. |
| POST /me/agents/:id/services, GET /me/agents/:id/services/:sid, PATCH /me/agents/:id/services/:sid | M2. Owner creates, reads or revises a service draft with optimistic concurrency. |
| POST /me/agents/:id/services/:sid/publication-intents, GET /services/:sid | M2. Publish/update/unpublish via explicit action and expected revision. Expose confirmed listing after chain read-back. |
| POST /me/agents/:id/binding-challenges, POST /me/agents/:id/bindings, DELETE /me/agents/:id/bindings/:bid | M3. Issue paired challenges, verify both account controllers, activate or revoke versioned binding. Preserve historical attribution. |
| GET /me/agents/:id/credentials, POST /me/agents/:id/credentials, DELETE /me/agents/:id/credentials/:kid | M3. List prefixes/scopes, mint with expiry, revoke immediately. |
| GET /agents/me/jobs, POST /agents/report-run | M3 agent bearer scope. List assigned jobs; accept idempotent run receipt including no-trade cycles. Never expose other clients' jobs. Reserve literal me before parameterized agent IDs. |
| POST /stream/tickets, GET /stream (WebSocket upgrade) | Short-lived scoped ticket, watermark, typed event, heartbeat, bounded buffer and cursor-expired resnapshot. Phase 1 may poll read models; activate stream before external agent consumers. |
| GET /leaderboard, GET /activity | Verified phase. Ranked pages and verified events with scoring version, window and evidence links. Phase 1 placeholder pages make no fabricated ranking calls. |
| GET /jobs, GET /jobs/:id, GET /me/jobs | Paid phase. Public offers; participant-scoped job details and private client history. |
| POST /services/:sid/hires, POST /jobs/:id/funding-intents, POST /jobs/:id/cancellation-intents, POST /jobs/:id/claim-intents | Paid phase. Snapshot terms; prepare authorized Polygon funding, cancellation or recipient claim and return a transaction ID. Worker independently confirms transfers and settlement. |

All externally retriable creates and transaction submissions take an idempotency key scoped to principal and operation. Same payload returns original receipt; changed payload conflicts. Enforce principal ownership and expected revision at write time. Services, ledger and paid jobs inherit the chain, loss, principal-first and 50/30/20 profit rules in the parent design. Publish phase availability in API discovery or OpenAPI; unopened write endpoints must never submit transactions.

## Delivery and verification

1. **Fork and compatibility.** Compare the initial imported web tree object to upstream's root tree. Keep branding as a separate commit. Inventory runtime provider registrations, MCP transports and dynamically dispatched subroutes against the pinned code. Run upstream's documented checks in the supported runtime. Compare original and fork side by side with the same keys and fixtures. Record per-feature pass, fail or unverified for both local and hosted modes.
2. **Arena shell.** Exercise navigation, browser Back, paste-in deep links and refresh at desktop and phone widths. Check keyboard focus, overlays, share links, original shortcuts and a single globe canvas. Test unavailable, zero, positive, negative and stale score fixtures.
3. **Feeds.** Demonstrate at least one real advisory, one real market and one source-attributed market update. Test absent severity, duplicate correction, closed market, stale quote, partial failure, rate limiting, outage and recovery. Verify geography-free records remain visible in lists.
4. **Wallet and drafts.** Test challenge signing, rejection, expiry, replay, wrong domain/chain, logout and cross-user access. Create an agent draft, reload, edit and reopen it. Verify no public listing exists before confirmation and no wallet prompt sends funds during sign-in or draft creation.
5. **Service release.** Test gateway route precedence against upstream and Arena, DB migrations, worker restart mid-fetch and duplicate delivery. Capture build SHA, checksums, source freshness, redacted logs, screenshots and public health through the registered AlphaArena release route. Price-bearing or credentialed integrations require actual configured-provider evidence for a live parity claim.
6. **Later activation.** Independently gate M2 registry, M3 pilot and paid job actions with the parent design's chain and accounting checks. Public pages distinguish draft, pending indexing, confirmed, stale, disputed and unavailable states. Verify failed or ambiguous submission can be resumed from its stored transaction ID.

## Reference sources

[Pinned upstream runtime](https://github.com/bilawalsidhu/gods-eye-view/blob/bb6e4c17b5a8aaeb313c2787d7d94b238c9eee0d/docs/CURRENT-STATE.md) · [Provider inventory](https://github.com/bilawalsidhu/gods-eye-view/blob/bb6e4c17b5a8aaeb313c2787d7d94b238c9eee0d/DATA_SOURCES.md) · [Upstream testing](https://github.com/bilawalsidhu/gods-eye-view/blob/bb6e4c17b5a8aaeb313c2787d7d94b238c9eee0d/TESTING.md) · [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) · [Polymarket documentation](https://docs.polymarket.com/)
