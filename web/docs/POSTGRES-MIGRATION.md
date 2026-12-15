# SQLite to PostgreSQL migration: inventory and cutover work

Status: **migrated and verified locally** (`ARENA_ACCOUNT_BACKEND=postgres`). All account, call, billing, compute budget, Venice/Morpheus funding, dataset marketplace, persona, registry, reputation, external-agent, forum, research, wallet-preferences (`pgvector`), operator CLI, and Nominatim coordination paths run on PostgreSQL and fail closed without falling back to SQLite when PostgreSQL is selected. Production cutover still requires an approved maintenance window using `scripts/arena-import-sqlite.mjs` and `scripts/arena-provision-nominatim-postgres.mjs`.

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

## Subsequent implementation progress

- Versioned PostgreSQL account schema (`001_account.sql` / `accountMigrations.js`), staged SQLite snapshot importer (`accountImport.js` / `scripts/arena-import-sqlite.mjs`), and all async PostgreSQL stores (`postgresAccountStores.js`) are wired into `server/providers/arena/account.js` as a first-class backend selected via `ARENA_ACCOUNT_BACKEND=postgres`, `DATABASE_URL`, and `ARENA_ACCOUNT_SCHEMA`. Missing or invalid configuration fails closed and never creates or reads SQLite.
- Hosted Venice automatic top-up (`postgresComputeBudget.js` + `postgresVeniceFunding.js` + `hostedCompute.js`) and all operator CLI commands (`server/arena/compute.js`: `reconcile`, `top-up venice`, `top-up morpheus`, and `research`) support PostgreSQL via `ARENA_ACCOUNT_BACKEND=postgres` (or `ARENA_COMPUTE_POSTGRES_SCHEMA`) and `DATABASE_URL`.
- Nominatim public-service coordination (`nominatimPostgresState.js` + `nominatimGate.js`) is verified against real PostgreSQL with multi-process spacing (`>= 1.1s`), shared daily caps, monotonic `GREATEST` refusal pauses, and 10-minute crash marker reclaim.
- Local SQLite account data was backed up (`.arena-data/backups/account-pre-postgres.sqlite`, preserving the original `.arena-data/account.sqlite`), imported and row-verified into local PostgreSQL (`alphaarena` / schema `arena_account`), and `.env` + `deploy/argo-prod/alphaarena.service` were updated for PostgreSQL.
- Backup and restore: use `pg_dump --format=custom` for encrypted PostgreSQL backups and verify `pg_restore` into an isolated database before production cutover. Keep the pre-cutover SQLite backup until post-cutover verification succeeds.

## Optional local PostgreSQL for a migration rehearsal

`compose.postgres.yaml` supplies a separate PostgreSQL 17 + pgvector service with a persistent named volume and a port bound to loopback. Docker must be running outside this sandbox. In a private terminal session, choose a strong alphanumeric password, then run:

```sh
cd /Users/konrad/Documents/alphaarena/app/web
read -rs 'ARENA_LOCAL_POSTGRES_PASSWORD?Local PostgreSQL password: '
export ARENA_LOCAL_POSTGRES_PASSWORD
export DATABASE_URL="postgres://alphaarena:${ARENA_LOCAL_POSTGRES_PASSWORD}@127.0.0.1:55432/alphaarena"
export ARENA_TEST_POSTGRES_URL="$DATABASE_URL"
docker compose -f compose.postgres.yaml up -d --wait
node --test server/arena/migration/accountImport.test.mjs server/arena/migration/accountMigrations.test.mjs server/providers/arena/postgresAuth.test.mjs server/providers/arena/postgresProfiles.test.mjs server/providers/arena/postgresDatasets.test.mjs server/providers/arena/postgresCallBilling.test.mjs server/providers/arena/postgresComputeBudget.test.mjs
```

The password prompt syntax above is for zsh; use a URL-safe alphanumeric password so the connection URL needs no percent encoding. Keep the password in a secure credential store: the container initializes it only when its volume is first created. Do not print the environment or paste the connection URL into a shared log. A test database is not a production destination. `docker compose ... down` stops the service; adding `--volumes` would delete its database and must not be used for data that should be retained. These steps do not import the user's account data or change the active backend. Import only a verified SQLite backup after writers are stopped, and complete the validation gates in the migration specification before switching.
