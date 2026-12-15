# Nominatim public-service gate: PostgreSQL migration specification

Status: **implemented and verified on real PostgreSQL** (`nominatimPostgresState.js` + `nominatimGate.js` + `nominatimPostgresReal.test.mjs`). Enable via `GEV_NOMINATIM_POSTGRES_NAMESPACE` and `DATABASE_URL` after provisioning with `scripts/arena-provision-nominatim-postgres.mjs`.

## Verified source

`server/providers/regional/nominatimGate.js`, `server/providers/regional/place.js`, `src/tooling/nominatimGuardLifecycle.test.mjs`, `src/tooling/nominatimLockOwnership.test.mjs`, `src/tooling/nominatimOutlineRoute.test.mjs`, `src/tooling/nominatimSearchRoute.test.mjs`, and `server/arena/projections.js`.

## Current contract

Search and voice outlines share a public-instance request budget, UTC daily count, persisted backoff and 1,100 ms minimum spacing of actual fetch invocations. The in-process queue is bounded and each request can expire before starting. A SQLite `BEGIN IMMEDIATE` currently provides process-owned exclusion; JSON state is atomically replaced. Durable per-dispatch markers prevent a crash after fetch invocation from silently reopening admission with an old timestamp, and immutable pause markers publish refusals while another dispatch owns the lock. Pending dispatches are only reclaimed after ten minutes and force a fresh spacing interval. A missing or untrusted durable state refuses public requests; operator-selected non-public services are outside this public limiter. `status()` exposes health and counters, without exposing query data.

The gate currently provides synchronous `count`, `pausedUntil`, `pauseUntil`, `dispatch` and `status` methods. A PostgreSQL driver returns promises. A correct port must change all callers and tests explicitly; a synchronous adapter that blocks the Node event loop or hides asynchronous errors is not acceptable.

## PostgreSQL target

Use a single explicitly configured, stable installation namespace shared by all processes sending public Nominatim traffic. Provision a single row per namespace containing UTC day and count, `paused_until_ms`, `next_start_ms`, and a dispatch lease/marker with unique token and start time. Use `bigint` for epoch milliseconds and map values to checked safe JavaScript integers. Add migrations with well-defined ownership and restrictive database permissions; verify an existing schema instead of silently resetting it. A namespace must not be inferred from a pod-local filesystem path. Deployments with multiple regions or separate databases cannot promise a shared public quota without a shared coordinator.

All reads and writes that decide admission must be asynchronous and fail closed when PostgreSQL cannot be reached. `requestJson`, its pause checks, persistence and diagnostics need an asynchronous contract or an explicitly documented cached diagnostic view. Do not accept public requests from stale memory after a failed database operation. Preserve non-public endpoint behavior and avoid logging search content.

## Dispatch and crash behavior

1. Acquire a PostgreSQL **session-level advisory lock** for the installation on a reserved connection, with a bounded wait. Use a collision-safe key assignment and keep that exact connection until explicit unlock or release. Session ownership is released by PostgreSQL on process/connection death; do not use a transaction-scoped lock if a commit occurs before invocation.
2. Under the lock, read durable state; merge any outstanding refusal and check pending dispatch, queue deadline, backoff, UTC daily cap, and next eligible start. Do not roll back or decrease a count or pause after a transient error or clock change.
3. Before invoking `fetch`, commit an incremented daily count, the reservation timestamp and a unique unfinished-dispatch marker. A crash before or during the actual call must leave the marker durable. Never increment the budget if eligibility failed. On a durable-state failure do not invoke the transport.
4. While retaining the session lock, recheck any independently persisted refusal immediately before `fetch`. Invoke the transport without awaiting the response. Record a fresh post-invocation spacing deadline and clear the marker only after that write commits. Release the advisory lock in `finally`. If the post-invocation write fails, observe any transport rejection and leave the marker; the caller treats admission as unavailable and aborts its transport.
5. An unfinished marker prevents dispatch until its conservative reclaim timeout. Reclaim it under the same lock only after ten minutes, and set the next allowed start at least 1,100 ms after the reclaim time. This can sacrifice availability but cannot silently shorten spacing after a crash. Provide a safe operator recovery procedure for corrupted markers and clock skew.
6. Persist upstream `Retry-After` and refusal pauses monotonically (`GREATEST`), even while another process holds the dispatch advisory lock. Use a separate committed update so a concurrent refusal is not erased by a dispatcher. If a pause cannot be made durable, fail closed and surface an operational error; database reconnection must not silently erase the failure. An admission check must re-read the authoritative pause state immediately before invocation.

This algorithm is a design target, not verified executable code. Database failure between remote response and pause persistence, network partitions, PostgreSQL failover durability and clocks across hosts require explicit tests and an operator-selected durability/failure policy before deployment. Do not claim global pacing merely because one installation has a shared database.

## State transfer and rollout

Stop all public Nominatim traffic on every process before migration. Take a consistent snapshot of the JSON state plus all pause and unfinished-dispatch markers. Validate the state; merge the newest UTC day/count and the maximum persisted pause/deadline and marker state into the new namespace. An unreadable state or malformed marker must halt migration rather than reset the budget. Provision and validate PostgreSQL, then start all instances with the same namespace and no mixed old/new coordinators. The old `.lock.sqlite` is a lock, not data to copy. Keep the old state for rollback but do not run the old and new implementations simultaneously against the public instance. Rollback after new traffic requires reconciling the new higher counters and pause deadlines before re-enabling the old store.

## Acceptance tests

- Two independent Node processes against one PostgreSQL instance issue real recorded fetch starts at least 1,100 ms apart and enforce one shared daily cap, including a UTC day transition.
- Abort, queue expiry, lock timeout and disabled/self-hosted service preserve the current behavior without consuming an extra reservation.
- Pause and `Retry-After` updates from one process are observed by another, including a pause that arrives while the advisory lock is held. A later or concurrent update never shortens a prior pause.
- Kill a process before reservation commit, after reservation commit, after fetch invocation and before marker clearance. Assert no extra fetch on database failure, conservative marker recovery and fresh spacing after reclaim.
- PostgreSQL outage, reconnect, failover and duplicate process startup do not reset the shared counter or admit using stale local state. Test behavior while a connection holding the advisory lock is lost.
- Import of valid legacy state and pause/dispatch markers preserves the strongest limits; invalid or missing required state blocks a paid/public rollout. Test no accidental production use of a local per-process fallback.
- Run existing search, outline, lifecycle and ownership suites adapted to the async interface, plus real-PostgreSQL multi-process tests. Mock-only tests cannot establish database lock behavior.

## Experimental integration

The gate selects PostgreSQL when `GEV_NOMINATIM_POSTGRES_NAMESPACE` is set and requires `DATABASE_URL`; without the namespace it retains the existing SQLite coordinator. With all old writers stopped, an operator can seed a new namespace from the existing state file using `node scripts/arena-provision-nominatim-postgres.mjs --writers-stopped /path/to/state.json`. All processes must use the same database and namespace. This path remains experimental until real PostgreSQL multi-process, crash, pause persistence and outage tests pass. Provisioning does not switch the service or delete the original state.
