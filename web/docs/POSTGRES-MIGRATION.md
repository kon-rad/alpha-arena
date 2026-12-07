# SQLite to PostgreSQL migration: inventory and cutover work

Status: **not migrated**. The application and operator CLI still use SQLite. The read-only inventory tool added here does not copy rows or switch the database. The existing PostgreSQL feed projections and wallet preferences remain separate from SQLite. Do not point production at a partially migrated schema.

## Files inspected

- Runtime entry and storage: `server/arena/api.js`, `server/arena/projections.js`, `server/arena/worker.js`, `server/arena/compute.js`, `server/providers/arena.js`, `server/providers/arena/account.js`.
- SQLite owners: `server/providers/arena/callHistory.js`, `callBilling.js`, `computeBudget.js`, `computeReconcile.js`, `providerFunding.js`, `morpheusFunding.js`, `advisorResearch.js`, `datasets.js`, `personas.js`, `registry.js`, `reputation.js`, `newsEntitlements.js`, `newsOffer.js`, `agentNetwork.js`, and `externalAgentCalls.js` in the same directory.
- Other use: `server/providers/regional/nominatimGate.js` uses a separate SQLite file for cross-process geocoder rate coordination; it is not account data and needs an independent distributed-lock replacement.
- Deployment and tests: `../../deploy/argo-prod/alphaarena.service`, `../../deploy/argo-prod/README.md`, `package.json`, `scripts/arena-release-smoke.mjs`, and SQLite-backed tests next to the modules above.

## Inventory a copy before cutover

With Node 24, run `node scripts/arena-sqlite-inventory.mjs /path/to/account.sqlite` against a consistent, securely held SQLite backup. The tool opens the file read-only and inspects it in a read transaction; output includes schema definitions, indexes, column defaults, constraints and counts, but no row values. It does not modify the source or create a PostgreSQL database. Schema defaults can still contain sensitive literals; handle the output as private operational metadata. Include every database file and SQLite WAL state when taking a consistent backup. This also captures feature tables that are created lazily and vary by deployment.

## Assumptions and migration hazards

- More than 175 synchronous prepared statements span modules. PostgreSQL's driver is asynchronous, so replacing the constructor or mechanically changing SQL is insufficient: callers, initialization, operator tools and tests must become asynchronous.
- SQLite `INTEGER` values include millisecond timestamps, monetary micro-units and sequence numbers. PostgreSQL `integer` is only 32-bit; use `bigint` where needed and define safe JavaScript conversion. Preserve `NULL`, blobs, timestamps, primary/unique constraints, partial indexes and defaults.
- SQLite `rowid` orders call turns, compute records, drafts and published characters; `last_insert_rowid()` supplies an external-agent event ID. Preserve existing order explicitly in PostgreSQL and advance sequences above imported values. Do not treat text timestamps as an equivalent ordering without proving it.
- `BEGIN IMMEDIATE` serializes writers. Wallet challenge consumption, payment claims, entitlements, funding and compute budgets need PostgreSQL transactions, locks or atomic conditional writes; preserve exactly-once and idempotency behavior across concurrent requests and multiple API processes.
- SQLite `INSERT OR IGNORE`, `PRAGMA table_info`, schema initialization and column aliases differ from PostgreSQL. Audit query and result semantics, including lowercased unquoted aliases, conflict handling and `changes` counts.
- PostgreSQL preferences already require pgvector; feed tables already exist in PostgreSQL. An account migration must not drop, overwrite or duplicate these tables. Existing session hashes, owner IDs and receipts must be preserved; never log them in migration output. A missing `DATABASE_URL`, unavailable database or failed migration must fail closed for authentication and paid actions.
- `nominatimGate.js` uses its lock database for interprocess coordination, not user records. Replace that coordination with an equivalent safe shared PostgreSQL or other explicit lock design; simply deleting the file risks violating the upstream request limit.

## Required completion and cutover

1. Add versioned PostgreSQL migrations for all account, call, payment, dataset, character, agent, research and funding tables, with constraints and explicit ordering columns. Preserve existing PostgreSQL tables and upgrade paths.
2. Port each store and caller to asynchronous PostgreSQL operations and atomic transactions, including the operator CLI and Nominatim coordination. Update the production service to require PostgreSQL only once all paths work; update local deployment and release smoke tests as well.
3. Build a restartable, offline data importer using a consistent SQLite backup and isolated PostgreSQL staging schema. Verify table counts, values, owner relationships, indexes, ordering, session state, purchase state and sequence high-water marks; test on a realistic sanitized copy. Do not expose or print row contents.
4. Run feature and concurrency tests against a real PostgreSQL instance: simultaneous sign-ins, payments, retries, calls, datasets, wallet ownership, rate limiting, outage/restart and operator workflows. SQLite-only tests do not establish PostgreSQL correctness.
5. At an approved maintenance window, stop all writers, take and verify a final backup, import and validate, atomically switch the application, then verify health and end-to-end behavior. Keep the source backup and define rollback before switching. A rollback after new PostgreSQL writes requires reverse reconciliation; switching back to stale SQLite loses those writes.
