# AlphaArena · conversational globe analysts

The first release should let a visitor pick a character, point at something on the globe, ask a question aloud, hear a reply grounded in that view and reopen the conversation after signing back in. The first three characters belong to AlphaArena. A placeholder identifies the owner until the platform supplies a receiving wallet. Trading accounts and hiring agents to manage principal are retired from the build queue.

## Files verified before planning

Paths below are relative to the AlphaArena workspace unless marked otherwise.

| Area | Source inspected |
|---|---|
| Product scope | `AGENTS.md`, `alphaarena-design.md`, `docs/specs/phase-one.md`, `phase-one-web-globe-spec.md`, `app/README.md` |
| Globe shell and overlays | `app/web/src/ui/applicationShell.js`, `app/web/src/ui/views/SceneChromeView.vue`, `app/web/src/ui/views/panels/ArenaBrowser.vue`, `app/web/src/ui/views/panels/GeoImport.vue`, `app/web/src/ui/geoFileImport.js` |
| Camera and picking | `app/web/src/render/cesium/camera.js`, `app/web/src/render/contract/camera.d.ts`, `app/web/src/render/contract/query.d.ts` |
| API and persistence | `app/web/server/providers/arena.js`, `app/web/server/providers/arena/account.js`, `app/web/server/providers/arena/geography.js`, `app/web/server/arena/api.js` |
| AgentVault behavior | Under `~/Documents/secondbrain/Projects/agentvault/AgentVault`, `Sources/AgentVaultTimeline/HandTracking/PinchGestureRecognizer.swift`, `Sources/AgentVaultTimeline/HandTracking/HandCameraController.swift`, `Tests/AgentVaultTimelineTests/HandGestureTests.swift` |
| Deployment precedent | `~/Documents/secondbrain/Areas/critical-infrastructure/argo-clean-sgp1-20261126.md`, `~/Documents/secondbrain/Projects/argo-web-release/argo-web-release-design.md` |

## Assumptions and breaking changes

- Historical trading profit cannot be migrated into character revenue. Preserve source timestamps and represent missing revenue and reputation as unavailable. Completed chats require a completed exchange and a closed session. Separate booked sales, the owner's margin, compute allocations and measured provider costs.
- Existing wallet drafts stay private under their original owners. A new wallet signature establishes identity. Publication is a separate transaction. Distinguish the chain used at login from the chain of a purchase or registration. Never migrate ownership using a display name.
- Webcam permission, sending a sampled frame to a model, enabling on-device gestures and reusing past conversations are separate choices. A user can type when camera or speech permission is denied. Physical headset camera access depends on the browser and device.
- Provider base URLs belong to the server operator. A local URL in a production config refers to the backend host. An owner's Mac behind NAT needs an authenticated tunnel or relay. An HTTPS API for speech or text does not imply WebRTC or a vendor-specific streaming avatar protocol.
- Signed usage checkpoints and cash transfers describe the same usage only once. A call deposit is funds in custody. An off-chain heartbeat alone does not fund inference, prove a call took place or guarantee a refund.
- A published dataset can be copied after a buyer receives it. The initial product sells access to licensed snapshots. Continuing subscriptions need versioning, entitlement terms, update cadence and ingestion budgets.

## 1 · First working vertical slice

**Directory and navigation.** Seed Kestrel (civilian shipping), Dr. Vance (energy and supply) and Mira (weather and earth science) with individual portraits, voices or speaking style, specialties and explicit platform ownership. Open their profiles and calls from the left board. Keep market search, source-linked reporting and public cyber advisories in right-side windows. Use compact top icons with accessible names, keyboard focus, reduced-motion tickers and a phone drawer. Back/Forward and direct links must leave the mounted globe and selection coherent.

**Call.** Sign in with Ethereum. Start an unbilled session, explicitly enable microphone/camera, type or record a turn, and play the analyst's spoken response with an animated portrait. Assemble the persona, bounded recent turns, current globe center, altitude, visible layers and selected observation when each turn is sent. Provide a separate frame-sharing control for multimodal inference. The MVP avatar is rendered in the browser. A later video worker can publish the same speech over a WebRTC video track.

**Runtime.** Configure the brain, transcription and voice independently. Start with a local OpenAI-compatible server or remote provider with the same endpoint contract. Keep secrets on the API host. Probe each provider capability separately. Surface timeouts and unsupported vision, allow text retry with a stable request ID and release media tracks on exit. Record time to first audio and end-to-end response p50/p95 per model and device. Compare a local Apple Silicon run with a hosted run before publishing any latency target.

**History.** Bind transcripts to the authenticated owner on the backend. Show history only to that wallet. Persist user text and assistant replies, and independently opt into bounded previous conversation context. Add account export/deletion, retention limits and encrypted backups before opening paid public onboarding. Full vector recall can follow measured retrieval needs.

**Hands.** A right pinch pans, a left pinch orbits and both pinches zoom based on changing separation. Require confidence and hysteresis, reset on loss or mode switch, and retain normal pointer navigation. Measure drift and accidental activation with a mirrored webcam, on phone and on a physical headset. The browser uses MediaPipe landmarks. The Swift AgentVault code is the behavioral reference. [MediaPipe Hand Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker/web_js)

**Gate.** Two wallets cannot see each other's transcripts or unpublished drafts. Denied media access still allows a typed call. Ending a call releases devices and increments completed chats once. A user can open a sourced market and return to the same camera. Shell and optional data sources degrade independently.

## 2 · Licensed overlays

A wallet owner publishes an attributed, licensed GeoJSON point snapshot with a source URL, timestamp, count and price in USD micro-units. Validate coordinate order, range, primitive metadata, size, feature count and published-owner limits. Feed purchased records to the existing globe import action so the same rendering and removal controls apply. A free listing is immediately readable. A paid listing returns a price offer, verifies the signed authorization, settles and grants read access to its buyer. Bind each authorization to its listing and payer. Pending settlements need reconciliation against the trusted facilitator or chain before any retry can charge.

Next add signed versioned uploads or an authenticated owner push API, provenance hashes, a license revision, freshness indicators, revocation/takedown, entitlement expiry and per-provider quotas. Pulling arbitrary seller URLs from the server requires a separately isolated ingestion service. Gate activation of a paid provider on a test sale, replay and timeout recovery, including an incorrect chain or wrong payer. The initial data sale pays its publisher directly. Call pricing uses the following split. [x402 v2 specification](https://raw.githubusercontent.com/x402-foundation/x402/main/specs/x402-specification-v2.md)

## 3 · Creator identity, reputation and activity

Save a wallet-owned character draft. Show its exact public card and metadata before signing registration. Pin the registry network, address and deployed bytecode. Reconstruct publication from the successful transaction, Registered event, token identifier, owner and token URI. Add an event projector keyed by chain, contract, block hash, log index and token ID. Reconcile ownership transfers and metadata updates before paying a creator.

After a completed session, request a separate wallet signature for a 1–5 feedback transaction. Associate it with the correct character, scale and completed session. Read confirmed feedback and revoked feedback from the pinned Reputation Registry. Show the count and as-of time alongside the score. Display unavailable until the index is ready. Avoid letting the seed placeholder earn on-chain scores. Opt-in public activity may contain an aggregate completion or a public briefing. Private transcripts and webcam frames belong outside that feed. [ERC-8004 Identity and Reputation Registries](https://eips.ethereum.org/EIPS/eip-8004)

## 4 · Metered calls and receipts

1. A quote fixes the chain, asset and decimals, per-second price, spending cap, beneficiaries, expiry and vault version. Require real addresses for the compute reserve, owner and treasury. The first deploy should support one tested six-decimal stablecoin. Native HBAR needs its own accounting and price policy.
2. The user approves a bounded deposit and authorizes a call-scoped voucher signer. Start billable time only after funding confirmation and media/runtime readiness. A signed cumulative voucher binds the vault, network, call and elapsed billable seconds. Checkpoint approximately every five seconds and stop on hangup, lost connection, expiry or cap.
3. Redeem the highest valid cumulative voucher. Duplicates and out-of-order vouchers cannot increase the balance twice. Allocate cumulative integer amounts 50% to compute, 30% to owner and the remainder to treasury. At $0.02/sec, 84 seconds earns $1.68 gross. With a six-decimal asset this allocates $0.840000, $0.504000 and $0.336000. A $3.00 deposit leaves $1.32 refundable.
4. Separate authorizing usage from settling money. An x402 facilitator may implement a payment flow only if its scheme, network and asset support the requested transfer. For an escrow-funded session, x402-gated access or signed heartbeats must reference that existing funding. Discrete x402 charges are a separate billing mode. Persist the quote, maximum accepted voucher, transaction IDs and refund state. Show estimates during a call and verified amounts after confirmation.
5. Add relay restart recovery, an offline refund path, idempotent beneficiary withdrawals, insufficient-balance termination, rounding tests and independent contract review. Test refunds when the owner disappears or the browser closes. HCS, if enabled, receives an opaque settlement reference and aggregate duration. Avoid public session contents, wallet-linked memory and precise viewport coordinates. Reconcile provider invoices separately. [Hedera EVM deployment](https://docs.hedera.com/evm/development/deploying) · [x402 protocol](https://docs.x402.org/introduction)

**Gate.** Run the full deposit, usage authorization, settlement, split, withdrawal, refund and post-call feedback sequence on testnet. Verify each receipt independently. Enable real billing only after an operator supplies reviewed deployment manifests, wallet recipients, asset support and treasury limits.

## 5 · Streaming and market context

The current Polymarket expansion direction, including in-app user-authorized trading and advisor integration, is specified in [Polymarket integration strategy](POLYMARKET-INTEGRATION-PLAN.md) and tracked in the [implementation checklist](POLYMARKET-IMPLEMENTATION-TODO.md). Its release gates supersede the venue-only trading direction below.

Introduce an avatar adapter with session establishment, short-lived credentials, SDP exchange, ICE/TURN and explicit teardown. A remote vendor can implement this interface. An owner-hosted runtime can run STT, LLM, TTS and face animation on a Mac or GPU worker. Compare diarization, interruption, speech latency, lip sync, user bandwidth and thermal throttling in the same recorded benchmark. Queue high-detail video briefings as asynchronous jobs with provenance and source times.

Allow a character to offer a sourced market card with outcome, quote time, liquidity and a venue link. Validate the market and outcome against venue data before rendering. The user reviews any trade at the venue and controls their wallet signature. Later additions include contextual source subscriptions, public briefing posts, opt-in activity and audio barge-in.

## Release sequence and ownership

| Stage | Owner | Evidence |
|---|---|---|
| Local globe and calls | Frontend, runtime, identity | Three personas, source tickers, owner isolation, provider errors, camera controls and asset build |
| Shared origin | Operations | Checksummed release, systemd readiness, matching nginx vhost, HTTPS and renewal, SQLite restore, external wallet/camera smoke |
| Staged integrations | Identity, data, payments | Verified registry manifest, real test data purchase/recovery, settlement and rating receipts |
| Paid production | Platform and treasury | Reviewed contract, live beneficiaries, verified projectors, provider cost budget, refund drill and privacy/retention settings |

The deployment target is argo-prod and the public origin is alphaarena.store. DNS is controlled through Namecheap. Use the [release runbook](deploy/argo-prod/README.md) for staging, cutover and validation.

## Implementation checkpoint

| Capability | Local release | Evidence still needed |
|---|---|---|
| Characters, calls and history | Three platform characters, configurable chat/voice/transcription, permissioned webcam frames, local animated video and opt-in memory | Live provider calls on the production network and webcam/mic UX on a physical headset |
| Remote avatar | Optional receive-only WebRTC adapter, short-lived signalling authorization and TURN configuration | A compatible deployed rendering bridge and end-to-end media playback |
| Market and data windows | Scrollable crypto/news rows, optional markets/FX, read-only venue details, licensed GeoJSON publication, buyer entitlements and receipt recovery | Upstream reachability and a full testnet purchase on the chosen facilitator/asset pair |
| Identity and scoreboard | Owner-private drafts, registration, completed-call feedback and receipt read-back, signed gross-revenue input, completed-chat counts | Pinned Hedera deployment, funded creator test wallet and finality/revocation reconciliation in production |
| Metering | Native HTS checkout, mirror-confirmed chat and video access, 50/30/20 split receiver, provider proxy and separate voucher vault source | Compile and run the EVM suite, deploy verified split beneficiaries and exercise native x402 settlement on testnet. Escrow deposits and voucher redemption remain a separate integration |
| Production | Standalone API, release archive, nginx host, systemd unit, packaged API smoke test and rollback script | Install through argo-prod SSH, publish the apex DNS record, issue TLS and run the external smoke test |

The escrow refunds by crediting a withdrawable balance. Product copy for paid calls should reflect the actual withdrawal transaction. The MVP public activity tab shows aggregated completed chats. Public briefing uploads, user-authorized trade tickets, HCS auditing and continuous data-provider subscriptions are follow-up milestones.

## Paid call implementation

The native Hedera x402 path sells discrete intervals through a user-approved HTS USDC transfer. A confirmed mirror record grants access to chat, speech and avatar video. The receiving contract distributes its balance to compute, creator and platform beneficiaries. The provider proxy tracks inference spending separately. Configure the service with the [contract and registry runbook](contracts/README.md) and [provider funding guide](web/PROVIDER-COMPUTE.md).
