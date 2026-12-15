# AlphaArena: current tech stack and codebase map

Snapshot of the checked-out source on 2026-12-07. This describes implemented code and configuration, not proof that optional services are enabled or deployed. The checkout includes ongoing, uncommitted work.

## Stack at a glance

| Area | Current implementation |
| --- | --- |
| Languages and runtime | JavaScript ES modules, Vue single-file components, CSS, HTML, Solidity; Node.js 24.14+ in the 24.x line or 26.x. TypeScript is used for tooling and type declarations. |
| Frontend | Vue 3, Pinia, vue-i18n, Vite; CesiumJS for the interactive 3D globe. |
| Backend | Custom Node.js HTTP handlers and middleware using built-in `node:http`; no Express, NestJS, Fastify, or other general-purpose backend framework is declared. Vite hosts middleware in development; a standalone API uses the same Arena handler. |
| Account database | SQLite through Node's built-in `node:sqlite`, with WAL enabled. This is the primary private account/application store. |
| Feed database | Optional PostgreSQL using the `postgres` JavaScript driver; a separate worker writes normalized feed records and projections. Wallet preferences also use PostgreSQL and currently initialize the `vector` extension. |
| Authentication | Wallet ownership verified through an Ethereum-style signed challenge, followed by an opaque server-side session cookie. External agents can also use agent API credentials. |
| AI and media | Configurable OpenAI-compatible chat, transcription and speech endpoints; browser speech options, MediaPipe hand tracking, browser animation, and optional WebRTC avatar bridge. |
| Blockchain and payments | EVM wallet signatures, ERC-8004 identity/reputation integration, Hedera and x402 payments, Solidity contracts, Foundry. Integrations require operator configuration and verification. |
| Build, testing, operations | npm/Vite, Node test runner, Happy DOM, Vue Test Utils, Puppeteer, Prettier, Docker Compose; release bundle, nginx and systemd deployment files. Foundry tests cover contracts. |

## Architecture and data flow

```text
Browser: Vue/Pinia UI + Cesium globe + layers + wallet + media
   | HTTPS /api/v1 and provider routes
   v
Node HTTP API / Vite middleware ----> configured AI, market and data providers
   |             |
   |             +---- SQLite: accounts, sessions, calls, drafts, purchases, etc.
   +------------------ PostgreSQL (optional): feed read models and wallet preferences
                           ^
                           | normalized records and checkpoints
                      ingestion worker ----> external data feeds

Wallet <---- signed challenges / explicit transactions ----> blockchain / payment services
```

Development can serve the API in Vite, while `web/server/arena/api.js` is a separate loopback-bound Node HTTP process. Without `DATABASE_URL`, the standalone API can run with SQLite and without the shared feed projection worker. Some features still require PostgreSQL or specific external services. `web/compose.yaml` describes a development container, not a complete PostgreSQL/worker deployment.

## Storage and authentication

SQLite defaults to `web/.arena-data/account.sqlite`; `ARENA_ACCOUNT_DB` overrides the path. The database contains wallet-address users, login challenges and sessions, drafts, analyst call history and preferences, datasets, purchases, character records, and other feature tables. SQLite schemas are initialized in the corresponding feature modules. Persistent deployment needs a private volume and a consistent SQLite backup including WAL state.

PostgreSQL is configured with `DATABASE_URL`. `web/server/arena/projections.js` creates feed projection, normalized record and outbox tables. `web/server/arena/worker.js` periodically fetches feeds and transactionally updates them; the API reads the projections. `web/server/providers/arena/account.js` separately stores wallet settings in PostgreSQL and attempts `CREATE EXTENSION IF NOT EXISTS vector`, so that feature needs an installed pgvector extension and suitable database permissions. The existence of this extension does not establish that semantic search or vector memory is implemented.

For user login, the UI requests a challenge containing the wallet address, origin, chain, random nonce and expiration, then asks the injected wallet to `personal_sign` it. The server recovers the Ethereum address using secp256k1 and Keccak and compares it with the challenge address. A valid challenge is consumed once; challenges expire after five minutes. The server creates or finds the wallet-address user and stores a SHA-256 hash of a random session token. The browser receives the token as an `HttpOnly`, `SameSite=Strict` cookie, with `Secure` on HTTPS, for 24 hours. Requests are checked against the configured origin; non-local deployments require HTTPS and `ARENA_ORIGIN`. Supported challenge chains are Ethereum, Polygon and Hedera mainnet/testnet. This implementation recovers ordinary ECDSA signatures; do not assume smart-contract-wallet signature validation without additional implementation.

External agents have a separate bearer-key mechanism in `agentNetwork.js`; it is distinct from browser wallet sessions. Blockchain registration, reputation and payments require their own user-approved transactions and are not implied by signing in.

## Repository map

Paths below are relative to `app/` unless otherwise stated.

| Path | Responsibility |
| --- | --- |
| `README.md`, `AVATAR-MARKETPLACE-PLAN.md` | Running instructions, current product direction, rollout and integration status. The plan includes future work as well as implemented features. |
| `web/package.json`, `web/package-lock.json` | Node version, scripts, dependencies and package entry points. |
| `web/index.html`, `web/src/main.js`, `web/src/app/` | Browser entry point, app composition, startup and layer construction. |
| `web/src/ui/`, `web/src/styles/`, `web/style.css` | Vue views, panels, shell, interaction and visual styles. `web/docs/ARENA-UI-DESIGN-SYSTEM.md` defines UI conventions. |
| `web/src/arena/`, `web/src/ui/views/panels/` | Analyst call media, wallet checkout, gestures and AlphaArena account, character, marketplace and market panels. |
| `web/src/render/`, `web/src/maps/`, `web/src/geo/`, `web/src/view/` | Rendering contracts and Cesium integration, camera, map sources and geographic logic. |
| `web/src/layers/`, `web/src/sources/`, `web/src/data/` | Globe layers, upstream source adapters, normalization, bundled geographic data and fixtures. Includes aircraft, vessels, weather, satellites, earthquakes and other domains. |
| `web/src/voice/`, `web/src/agent/`, `web/src/tools/` | Voice interfaces, world context for agents and tool interfaces. |
| `web/src/director/`, `web/src/scenes/`, `web/src/stories/`, `web/src/share/` | Scene orchestration, playback, stories and shared views. |
| `web/src/input/`, `web/src/search/`, `web/src/time/`, `web/src/i18n/` | Input dispatch, search, clocks and localization. |
| `web/server/arena/` | Standalone API, feed ingestion worker, PostgreSQL projection store and globe route wiring. |
| `web/server/providers/arena.js`, `web/server/providers/arena/` | Arena HTTP routes and feature modules: accounts, agents, analyst runtime, calls, feeds, markets, datasets, billing, registry, reputation and provider funding. |
| `web/server/providers/`, `web/server/standalone/`, `web/server/mcp/` | Provider proxies and adapters, standalone development support and MCP server. |
| `web/build/`, `web/vite.config.js` | Vite configuration, Vue integration, middleware and build helpers. |
| `web/public/`, `web/config/`, `web/docs/`, `web/scripts/`, `web/tools/` | Static assets, configuration, documentation, build/QA/operations scripts and tooling. |
| `contracts/src/`, `contracts/test/`, `contracts/bin/` | Solidity call-revenue split and separate voucher vault, tests and operator tooling. The voucher vault is not the same as the integrated discrete x402 call purchase flow. |
| `deploy/argo-prod/`, `.github/workflows/` | Release, nginx/systemd and deployment scripts; contract workflow. The runbook is a deployment target, not evidence of the live host's current state. |
| `web/Dockerfile`, `web/compose.yaml` | Containerized development environment. |

The broader workspace also contains `../AGENTS.md`, `../alphaarena-design.md`, `../phase-one-web-globe-spec.md` and `../docs/` for project instructions and design context. Generated assets, dependencies, caches and local data directories are not application source.

## Verification and boundaries

Inspected paths: `../AGENTS.md`, `README.md`, `AVATAR-MARKETPLACE-PLAN.md`, `web/package.json`, `web/server/arena/api.js`, `web/server/arena/projections.js`, `web/server/arena/worker.js`, `web/server/providers/arena/account.js`, `web/src/ui/views/panels/ArenaAccount.vue`, `web/server/providers/arena/agentNetwork.js` (authentication references and schema), `web/server/providers/arena/callHistory.js`, `web/server/providers/arena/datasets.js`, `web/server/providers/arena/personas.js` (schema references), `web/compose.yaml`, `web/Dockerfile`, `deploy/argo-prod/README.md`, `contracts/README.md`, plus directory and source-symbol inventories. This is an architectural inventory, not a line-by-line audit of every file or a live infrastructure inspection.

Operational assumptions and edges: SQLite and PostgreSQL hold different data, so enabling PostgreSQL does not migrate user accounts; a SQLite-only deployment cannot provide PostgreSQL-backed preferences. Account ownership follows the wallet address, while login chain and payment/registry chain are separate concerns. External provider credentials and network availability determine which AI and data features work. Contract source, deployment plans and optional configuration do not prove a funded or verified production integration. The runbook calls for backup, TLS, rollout and end-to-end checks; none were performed for this documentation snapshot.
