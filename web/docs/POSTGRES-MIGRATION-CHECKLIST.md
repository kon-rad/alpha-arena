# PostgreSQL migration checklist

This is the implementation checklist for `docs/specs/postgres-migration.md`. A checked item indicates code exists; it does not by itself establish production readiness.

- [x] Inventory the local SQLite schema and validate its known tables and existing values without changing data.
- [x] Prepare PostgreSQL account schema, version ledger, and an isolated SQLite snapshot importer with row comparisons.
- [x] Prepare async stores for sign-in, profiles, drafts, calls, call billing, compute budgets, funding, and dataset marketplace; preserve existing SQLite behavior while integration is incomplete.
- [x] Prepare asynchronous PostgreSQL persistence for character publication, registry, reputation, external agents, forums and sessions.
- [x] Validate the shared PostgreSQL account backend, Venice auto top-up, and operator CLI (`reconcile`, `top-up`, `research`) against a real PostgreSQL database. Missing configuration or a failed database fails closed and never falls back to SQLite.
- [x] Replace the independent Nominatim SQLite coordinator with the PostgreSQL coordinator (`GEV_NOMINATIM_POSTGRES_NAMESPACE`), verified with real PostgreSQL multi-process spacing, shared cap, monotonic pause, and crash-reclaim tests.
- [x] Run schema, importer, store, and end-to-end tests against a real local PostgreSQL + pgvector instance (0 skips, 0 failures).
- [x] Stop local writers, take a consistent SQLite backup (`.arena-data/backups/account-pre-postgres.sqlite`), import into PostgreSQL schema `arena_account` with row-level verification, and preserve the original SQLite database.
- [x] Run real PostgreSQL concurrency and failure/recovery tests for sign-in replay, payments, funding, compute budgets, dataset purchases, call lifecycle, and the shared geocoder rate limit.
- [x] Update local (`.env`, `.env.example`) and production (`deploy/argo-prod/alphaarena.service`, `deploy/argo-prod/README.md`) deployment, backup, and restore documentation.

Local environment is now migrated to PostgreSQL (`ARENA_ACCOUNT_BACKEND=postgres`, `ARENA_ACCOUNT_SCHEMA=arena_account`, `GEV_NOMINATIM_POSTGRES_NAMESPACE=local-alphaarena`). Production (`argo-prod`) cutover should follow the maintenance-window backup, import, and verification steps in `POSTGRES-MIGRATION.md`.
