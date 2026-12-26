# ShipCheck Critical Concurrency and Workspace Lease Remediation

Audit date: 2026-12-26

No live Supabase data, production configuration, credentials, commit, or push
was used.

## P0 workspace cleanup

Root cause:

- `saveSession()` registered a session before lease acquisition completed.
- Expiration paths called the cloned workspace cleanup callback directly.
- `cloneRepo()` used an unconditional recursive removal.
- The sidecar lease was advisory and not rechecked by every cleanup path.

Fix:

- `saveSession()` is now asynchronous.
- Database workspace lease acquisition precedes session registration.
- Local workspace lease acquisition is also completed before registration.
- Failed database or local acquisition releases partial database ownership and
  rejects session activation.
- Session expiration and pruning call `cleanupSession()`.
- Cleanup first verifies database and local lease ownership/expiration.
- Uncertain, malformed, mismatched, or unexpired workspace leases are not deleted.
- Clone cleanup reads and verifies the local lease and process PID before removal.
- Migration 008 adds database-backed workspace leases.

Remaining limitation:

The database workspace lease function can only delete/release a workspace lease
after expiry. Local filesystem deletion remains process-local and is therefore
not a substitute for shared-storage coordination.

## P0 database operation ownership

Root cause:

- `WORKER_OWNER_ID` was shared for every job in a worker process.
- Migration 008 allowed any matching owner to acquire or release a lock.
- Renewal and release did not prove a unique operation identity.

Fix:

- Every claimed operation receives a unique
  `WORKER_OWNER_ID + jobId + randomUUID` owner token.
- Database scan lock acquisition is ordered before local scan locking.
- Every renewal and release uses the unique operation token.
- Renewal failure sets `leaseValid` false.
- Job completion/reports are guarded by `assertLeaseOwned()` immediately before
  persistence and completion.
- Wrong-owner renewal and release return false.
- Migration 008 workspace and operation lease RPCs are service-role-only.

Concurrent test evidence:

- Owner A acquired one scan lock.
- Owner B acquisition failed.
- Owner B renewal/release failed.
- Owner A renewal/release passed.

## P1 lock contention

Root cause:

- Lock contention called `failJob()`, permanently losing the queued claim.
- Temporary contention had no bounded deferral.

Fix:

- Temporary lock contention calls `defer_shipcheck_job()`.
- The RPC restores a running job to queued only for jobs below the existing
  maximum retry count.
- The worker sleeps with bounded exponential backoff: 1.5 seconds through
  30-second maximum.
- Permanent or invalid jobs are not deferred indefinitely.
- The database `attempts` and existing claim/heartbeat semantics remain intact.

Remaining limitation:

No separate due/available timestamp was added. Backoff is process-local and
briefly claims/defer loops may repeat in the polling loop.

## P1 walk entry accounting

Root cause:

- `entriesVisited` incremented during enumeration and processing.

Fix:

- Enumeration now buffers entries only.
- `entriesVisited` increments once per entry while processing.
- A directory exceeding `maxEntriesPerDirectory` records
  `maximum-directory-entry-count`.
- A per-directory truncation does not stop sibling directory traversal.
- Global `maxEntries` exhaustion stops repository traversal and records
  `maximum-entry-count`.
- Nested directories consume the remaining global entry budget.

## P1 child process output and timeout

Fix:

- Explicit stdout limit: 1 MiB.
- Explicit stderr limit: 256 KiB.
- Output overflow terminates the process tree and rejects with
  `SCAN_OUTPUT_LIMIT`.
- Timeout termination awaits Windows `taskkill /T /F` or Linux process-group
  `SIGKILL` before settling.
- A fallback timer rejects with `SCAN_TIMEOUT_CLEANUP` if delayed shutdown
  cannot settle.
- `settled` guards close/error/timeout/out-of-band output paths to settle once.

## Exact modified files

- `src/scanner/session.ts`
- `src/scanner/process.ts`
- `src/scanner/repo/walk.ts`
- `src/scanner/repo/clone.ts`
- `worker/server.ts`
- `src/lib/db.ts`
- `migrations/008_operation_and_workspace_leases.sql`

## New regression tests

- `tests/scanner/walk.test.ts`
  - `maxEntries = 1`
  - `maxEntries = 2`
  - `maxEntriesPerDirectory = 2`
  - sibling directory after directory truncation
  - nested directory remaining global budget
- `tests/scanner/session.test.ts`
  - concurrent in-process operations
  - concurrent restoration
  - cleanup versus renewal
  - expired and missing lease cleanup
  - separate process ownership
- `tests/scanner/scanner.test.ts`
  - oversized child stdout rejection
  - synchronous timeout child termination
- Existing process timeout tests remain.

## Actual command outputs

- `npm test`: 132 passed, 3 hosted Supabase integration tests skipped.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed.
- `git diff --check`: passed.
- Migrations 001-008: passed in disposable PostgreSQL.
- Operation lock owner B acquisition: denied.
- Workspace owner B acquisition/renewal/release: denied.
- Owner A operation and workspace renewal behavior: passed.

## Remaining limitations

- Hosted disposable-Supabase integration credentials were not available.
- The worker remains constrained to one Railway replica.
- Database workspace leases do not replace missing shared storage.
- Local sidecar leases are secondary diagnostics, not cross-replica authority.
- Deferral backoff is process-local and no persisted due timestamp exists.
- Slow child cleanup can be bounded by fallback but normal stream closure is
  still reported in the close handler.

## Deployment and migration requirements

- Apply migration 008 only to a disposable/staging database before migration
  verification in production.
- Set `SHIPCHECK_WORKER_REPLICAS=1`.
- Keep one Railway worker replica unless shared workspace storage and
  cross-replica workspace coordination are implemented and verified.
- Runtime dependencies must include `tsx`.
- The Docker image must include `worker/scan-process.ts` and scanner source.
