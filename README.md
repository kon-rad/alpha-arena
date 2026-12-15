# AlphaArena

Choose a character on the globe, open a call and explore the current view together. Read the [avatar marketplace build plan](AVATAR-MARKETPLACE-PLAN.md) and the [argo-prod release runbook](deploy/argo-prod/README.md).

## Run the MVP

Use Node 24.14+ (24.x) or 26.x in `web/`. Run `npm ci`, copy the relevant settings from `.env.example` into `.env.local`, then run `npm run dev`. Select Analysts in the top bar or visit `/leaderboard`, open a character, sign the wallet login challenge and start a call. Select ARENA_CALL_BILLING=free for local previews. Your private transcript is available under Account. The app reads the current globe viewport on each turn. Hand control uses the camera preview and a versioned Google-hosted hand landmark model. Multimodal frame sharing has a separate switch.

Use `ARENA_LLM_BASE_URL` (including the provider API prefix) and `ARENA_LLM_MODEL` for chat/completions. A local example is `http://127.0.0.1:1234/v1`. Choose the model ID actually loaded on that server. Configure `ARENA_STT_*` for audio/transcriptions and `ARENA_TTS_*` for audio/speech independently, or use supported browser speech services. Each remote endpoint needs HTTPS and may have its own API key. Set `ARENA_LLM_VISION=1` only for a provider that accepts JPEG image input. Provider configuration lives on the backend.

- **Analysts** displays platform and confirmed creator characters, completed conversations, earnings and registry feedback. Public platform seed profiles use a placeholder wallet. A paid call requires a separately verified character-specific split contract with real beneficiaries.
- **Markets and News** retain open/closed search, outcome prices, venue updates and publisher-sourced associations. **Advisories** includes CISA, Electron and GitHub advisories with their distinct source dates.
- **Data marketplace** accepts licensed GeoJSON point snapshots, renders free or purchased overlays and supports x402 checkout with a configured facilitator, network and exact-transfer USD asset. For an ambiguous settlement, paste the existing transaction hash into the purchase recovery form. Configure an HTTPS chain RPC supporting finalized blocks for receipt recovery.
- **Account** stores wallet-private drafts, call history and opt-in memory. Configure the server-side registry deployment manifest before publishing a user-created character. Seed characters carry no wallet capable of receiving payments.

## Local storage and configuration

Vite serves `/api/v1/` in development. The standalone process uses the same handler and can run with SQLite alone. Set `ARENA_ACCOUNT_DB` for a private persistent path and `ARENA_ORIGIN` to the exact public HTTPS origin. Preserve the Host header. Back up the entire SQLite database using SQLite's backup facility or a consistent stopped-service snapshot including WAL files. Provider credentials belong outside browser assets. Historical trading P&L data is a separate read model from call revenue.

## Separate API and ingestion worker

The standalone API and worker share a PostgreSQL database for feed projections. From `web/`, set `DATABASE_URL` to a writable PostgreSQL database, then run these commands in separate terminals with the same environment.

```sh
npm run arena:worker
npm run arena:api
ARENA_API_TARGET=http://127.0.0.1:4180 npm run dev
```

Both service entry points initialize the feed tables. The worker upserts normalized records and their provider checkpoint in one transaction. The API reads those projections for the default feeds. Market search, individual market details and order books query Polymarket on demand. The API process owns the private SQLite volume. `ARENA_PORT` sets the internal API port.

`/api/v1/health/live`, `/api/v1/health/ready` and `/api/v1/feeds/status` expose service and source health. The geographic snapshot reuses the globe’s USGS M2.5+ earthquake source. The anomalies endpoint accepts a domain, bounding box (including antimeridian crossings), cursor and limit. Existing globe layers continue using their provider endpoints.

## Revenue and reputation

A settlement operator can publish gross character revenue with `ARENA_REVENUE_SIGNING_KEY_FILE=/secure/ledger-signing-key.pem node scripts/publish-arena-revenue.mjs snapshot.json signed.json` from web. Each input includes a Hedera chain ID, block number and hash, as-of time and per-character `id`, `grossUsdMicros` and `settledSeconds`. The API checks the Ed25519 signature using `ARENA_REVENUE_PUBLIC_KEY` and reads the file in `ARENA_REVENUE_FILE`. A signed import needs a trusted ledger reconciliation upstream. The directory distinguishes a signed zero, an unavailable value and an old snapshot.

For ERC-8004 reviews configure the deployment's matching `reputationRegistry` and `reputationCodeHash` alongside the identity fields in `ARENA_REGISTRY_MANIFEST`. The caller can review a registered character from a completed call in private history. Submission requires a wallet transaction. Public scores reflect verified feedback recorded through this app.

For optional remote avatar video, implement the [WebRTC bridge contract](web/AVATAR-BRIDGE.md) and set its server credentials. The included animated avatar runs without a bridge. The complete usage-voucher vault and its tests live under [contracts](contracts/src/CallMeterVault.sol). Set `ARENA_CALL_BILLING=x402` for explicitly purchased HTS USDC call intervals. Each initial purchase or extension presents its exact price, duration, network and recipient before the Hedera wallet signs. The aggregate and pending transactions appear in private call history. The per-second escrow contract has a distinct funding flow.

For a paid launch, pin the official registry deployments, prepare or deploy an associated split receiver and export its verified settings using the [Hedera contract runbook](contracts/README.md). Configure the [inference payment proxy](web/PROVIDER-COMPUTE.md) and a WalletConnect project ID. The operator can inspect provider balances and reconcile charges without exposing provider credentials to the browser.

For native Hedera checkout the wallet session must control the numeric payer account whose EVM alias was used to sign into AlphaArena. Start the call to obtain its quote, approve the quoted duration, then paste the displayed WalletConnect pairing URI into a HIP-820 Hedera wallet. Verify the recipient and price in the wallet. Confirmed time starts when the server reconciles the transfer. Each extension requires another explicit approval. Closing the window stops media. Pending receipts can be checked from the private transcript, including after hangup. Each prepaid interval is charged in full.

Hedera receipts and provider credits are separate balances. The compute reserve needs the provider's supported funding rail, including an already funded Base wallet for Venice USDC. Provider-reported costs appear beside the private transcript. [Hedera exact payment scheme](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_hedera.md) · [HIP-820 wallet signing](https://hips.hedera.com/hip/hip-820)
