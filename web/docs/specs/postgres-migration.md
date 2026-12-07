# AlphaArena: SQLite to PostgreSQL migration specification

Status: implementation in progress. The running application continues to use SQLite until the full cutover gates below pass. PostgreSQL feed projections and wallet settings already exist and are not to be overwritten. This document describes repository implementation and an operator-controlled migration; it does not authorize deployment or modification of a live database.

## Evidence inspected

- `AGENTS.md`; `app/AVATAR-MARKETPLACE-PLAN.md`; `app/TECH-STACK-AND-CODEBASE-MAP.md`; `app/web/docs/POSTGRES-MIGRATION.md`.
- API and worker: `app/web/server/arena/api.js`, `projections.js`, `worker.js`, `compute.js`; `app/web/server/providers/arena.js` and `app/web/server/providers/arena/account.js`.
- Persistence consumers in `app/web/server/providers/arena/`: `callHistory.js`, `callBilling.js`, `computeBudget.js`, `computeReconcile.js`, `providerFunding.js`, `morpheusFunding.js`, `advisorResearch.js`, `datasets.js`, `personas.js`, `registry.js`, `reputation.js`, `newsEntitlements.js`, `newsOffer.js`, `agentNetwork.js`, `externalAgentCalls.js`.
- Independent rate coordinator: `app/web/server/providers/regional/nominatimGate.js`. Deployment and tests: `app/deploy/argo-prod/alphaarena.service`, `app/deploy/argo-prod/README.md`, `app/web/package.json`, `app/web/compose.yaml`, `app/web/scripts/arena-release-smoke.mjs`, and the feature tests alongside those modules.

## Objective and boundaries

Migrate all application-owned SQLite persistence and writes to PostgreSQL while preserving existing records, response shapes, access rules and observable behavior. Both API and compute CLI must share the same PostgreSQL database. The separate Nominatim coordination lock must also have an equivalent shared, crash-safe implementation; it is not account data. Offline inventory/import code and tests may still read SQLite backups. `DATABASE_URL` is required for PostgreSQL application storage and failures must not silently fall back to local files. Retain existing feed projections, JSONB wallet settings and pgvector extension requirements.

This is a breaking operational change: a working PostgreSQL service, migrations, credentials, backups and a maintenance cutover are required. Existing SQLite data does not move automatically merely because `DATABASE_URL` is set. Never execute cutover on a live installation as part of a code change.

## Assumptions and compatibility risks

- The account database contains lazily created tables and old schema versions; inventory an actual consistent backup before migration. Reject unknown tables, unrecognized columns, unsupported SQLite types or constraints rather than silently dropping data. Empty and missing optional tables need deliberate handling.
- SQLite's synchronous calls appear in async request handlers, command-line code and tests; converting the database alone does not convert its consumers. No event-loop-blocking synchronous PostgreSQL shim is acceptable.
- SQLite 64-bit integer values include timestamps, micro-unit amounts and counters. Use PostgreSQL `bigint` where appropriate and explicitly reject out-of-range JavaScript numbers. Quote case-sensitive query aliases, preserve NULL and unique/partial-index semantics, and use parameterized statements.
- Legacy `rowid` provides ordering for drafts, conversations, compute records and published characters. Preserve original ordering with explicit monotonic identity columns during import; advance identities past all imported values. `last_insert_rowid()` becomes `INSERT … RETURNING` for external-agent events.
- `BEGIN IMMEDIATE` serializes SQLite writes. Replace it with scoped PostgreSQL transactions and appropriate row/advisory locks or conditional updates. Never hold database locks over remote requests. Preserve challenge single use, idempotency keys, transaction uniqueness, funding and budget limits, settlement claims, and the atomicity of payment-to-entitlement updates across concurrent API instances.
- Account sessions, wallet ownership, private calls, payment records and API key hashes are sensitive. Never print data rows, credentials or connection strings in migration logs. No operator action should overwrite existing destination records or drop existing PostgreSQL feed/preferences tables.
- Nominatim's filesystem marker files and SQLite lock cooperate for cross-process pacing and crash recovery. A PostgreSQL replacement must preserve dispatch spacing, provider backoff and behavior during database outage or process death. A local-only or fail-open lock is insufficient.

## Data model and runtime contract

1. Define versioned PostgreSQL migrations with explicit table, column, index and constraint definitions for every SQLite account/feature table. Use a migration ledger and transaction-scoped migration lock. Existing PostgreSQL data is outside the migration's ownership unless explicitly named. Confirm schema upgrades from every supported SQLite version, including missing optional columns.
2. Introduce an async PostgreSQL store using the existing `postgres` dependency. All feature modules and callers await operations. A transaction receives one reserved connection for its lifetime and rolls back on errors. Initialization is idempotent and concurrency-safe. Do not make network calls inside an open transaction; claim work in one transaction and finalize it in another.
3. Port account sign-in/session lifecycle, wallet profiles and drafts, character publication/reputation, AI call history and compute budgets, news entitlements, data marketplace and purchase settlement, agent keys/forums/sessions, research and funding. Preserve HTTP status, serialization, ownership filters and session-cookie rules. Migrate operator CLI with the same contract.
4. Replace SQL constructs and SQLite behavior deliberately: `INSERT OR IGNORE` with a specifically targeted `ON CONFLICT`, row counts with `RETURNING` or driver metadata, explicit ordering in place of `rowid`, and schema upgrades through versioned migrations rather than per-request PRAGMA checks. Do not treat all constraint failures as duplicate records.
5. Replace the independent Nominatim lock with a deployment-configured shared lock/state mechanism preserving durable scheduling. Define explicit behavior for local, multi-process, failure and restart paths; never bypass rate policy when the coordinator is down.

## Data import and recovery

- Stop all writers, including operator commands and workers that modify the SQLite account database. Take a SQLite-consistent backup including committed WAL state, verify integrity, and retain it unchanged. Also back up PostgreSQL and existing preference/feed data.
- Import from the read-only backup to a new isolated PostgreSQL staging schema. Preserve all rows, IDs, hashes, owner relationships, explicit ordering and identity sequence high-water marks. A staging import must be transactional or restartable without duplicates, never merge blindly into existing production tables, and never leak row contents in output. Fail on unexpected schema or value conversion.
- Validate each table's row counts and deterministic content checksums, constraints, sequence values, and representative login, ownership, call, purchase and entitlement behavior. Verify all account and feature tables, including lazy-created ones. Compare pre-existing PostgreSQL preferences/feed state before and after.
- Switch the application only after all integration gates pass. Keep writes stopped between final snapshot and cutover. Verify health and end-to-end flows before reopening traffic. A rollback after PostgreSQL accepts writes requires explicit reverse reconciliation; a simple switch to old SQLite would lose those writes.

## Test and release gates

- Unit tests cover schema upgrades, type conversion, rejection of unknown schemas and invalid integers, ordered identity import, SQL aliases, missing databases and no credential leakage.
- Integration tests use a real PostgreSQL server and two or more independent connections/processes. Verify concurrent challenge reuse, duplicate payment retries and transaction IDs, simultaneous entitlement extensions, budgets and funding claims, cross-wallet isolation, API keys, provider outages, restart recovery and Nominatim shared rate limiting.
- Round-trip a realistic sanitized SQLite fixture with optional/lazy tables, historic rows, deleted-row gaps and maximum expected integer values. Compare deterministic row contents and counts, verify identities after new inserts, and repeat import safely.
- Run existing relevant Node tests, production build, release smoke checks, and import/cutover rehearsal. Update deployment configuration, local compose, backup instructions and readiness only when the runtime no longer uses SQLite.
- Review the exact patch and commit only files belonging to this migration; unrelated pre-existing working-tree changes must remain untouched.
