# ShipCheck Post-Remediation Independent Security Audit

Audit date: 2026-12-26

Audit mode: read-only implementation review and disposable database testing.
No implementation change was made during this audit.
No live or production Supabase project was accessed.
No secret value was printed.

## Executive summary

The P0/P1 remediation is partially effective but has confirmed defects.

Confirmed:

1. Clone-created workspaces have a foreign local lease owner, which can make
   `saveSession()` reject the normal clone/restoration path.
2. The database workspace release RPC deletes only expired leases, so normal
   active-session cleanup cannot release the database lease.
3. `cleanupSession()` can call the original `session.cleanup()` after database
   release verification fails, which creates inconsistent cleanup behavior.
4. `cloneRepo()` cleanup is ownership-checking but its clone-time owner object
   and session owner object are not consistently aligned.
5. Job heartbeat/progress/complete/fail mutations remain tied only to `job_id`,
   allowing stale workers to write after lease reclaim.
6. Lock acquisition failure defers jobs, but it is not tied to a persisted
   worker/claim token or a persisted due timestamp.
7. Per-directory traversal truncation does not stop siblings, but
   `directoryTruncated` is not used beyond setting a reason.
8. Child-process promise settlement has a potential double-settlement race
   between timeout and close/error/output callbacks, although a `settled`
   guard exists.

Potential:

1. Sidecar lease file rename is not a database-authoritative compare-and-swap.
2. `WORKSPACE_OWNER_ID` is process-local and can collide with PID reuse during
   stale cleanup if database/local metadata is not correlated.
3. Operation lease renewal is asynchronous and `leaseValid` can remain true
   between renewal failure and heartbeat callback state update.

Untested assumptions:

1. Hosted Supabase migration behavior.
2. Supabase hosted trigger/RLS behavior.
3. Real Windows/Linux process-group termination in Railway.
4. Railway container layout and runtime `tsx` behavior.

## 1. Workspace lifecycle

### Confirmed defect: clone and session lease owners differ

Affected files:

- `src/scanner/repo/clone.ts:308-315`
- `src/scanner/session.ts:117-131`
- `worker/server.ts:47-55`
- `worker/server.ts:74-76`

Evidence:

`cloneRepo()` creates a `leaseOwner` UUID and writes it in
`.shipcheck-lease.json`. `saveSession()` reads that file and requires
`confirmed.ownerId === WORKSPACE_OWNER_ID`.

This is a guaranteed owner mismatch for a normal clone-created workspace.
It causes `saveSession()` to fail after database workspace acquisition:

1. Database workspace lease is acquired for `WORKSPACE_OWNER_ID`.
2. Local sidecar lease belongs to `leaseOwner`.
3. `acquireWorkspaceLease()` refuses the foreign owner because it is unexpired.
4. The function releases the database lease and throws
   `"Unable to acquire local workspace lease."`.
5. The scan job then fails and the clone cleanup callback can be invoked.

Reproduction:

1. Call `cloneRepo()` in a temporary repository.
2. Call `saveSession()` with the returned `repoDir`.
3. Observe local lease mismatch and session rejection.

Fix:

- Remove the clone-time lease entirely and let `saveSession()` create the only
  authoritative sidecar lease.
- Or transfer lease ownership to `WORKSPACE_OWNER_ID` in one explicit
  compare-and-verified handoff before `saveSession()`.
- Never leave a foreign active lease in a just-created workspace.

### Confirmed defect: active workspace database lease cannot be released normally

Affected file:

- `migrations/008_operation_and_workspace_leases.sql:186-202`
- `src/scanner/session.ts:173-184`

Evidence:

`verify_and_release_shipcheck_workspace()` deletes only where
`lease_until <= now()`. An active session with `lease_until > now()` returns
false.

Disposable SQL reproduction:

```sql
select public.acquire_shipcheck_workspace('scan-a','owner-a','/tmp/a',300);
select public.verify_and_release_shipcheck_workspace('scan-a','owner-a');
```

Result: first true, second false.

Fix:

- Add an explicit release mode that verifies owner and deletes unconditionally
  if the owner is current.
- Add a separate cleanup mode that verifies expiry and ownership before
  reclaim/deletion.
- Never make normal active cleanup depend on lease expiration.

### Potential defect: cleanup and renewal race

Affected files:

- `src/scanner/session.ts:69-94`
- `src/scanner/session.ts:173-184`

Evidence:

The sidecar write sequence reads a lease, writes a temporary file, removes or
renames the live file, and rereads it. Renewal and cleanup can overlap.

The database release function is expiry-based; sidecar and database lease
timelines can diverge. The cleanup callback can still remove the directory
after a renewal or a concurrent handoff.

Fix:

- Make database workspace lease ownership authoritative.
- Cleanup must atomically verify database owner and expiry immediately before
  filesystem deletion.
- Add a conditional RPC that atomically marks the workspace reclaimable or
  deletes the ownership row based on owner/expiry.
- Do not use filesystem rename as compare-and-swap for cross-process correctness.

## 2. Operation locks

### Verified behavior

Affected files:

- `worker/server.ts:151-187`
- `migrations/008_operation_and_workspace_leases.sql:30-106`

Each job receives a unique owner token:

```text
WORKER_OWNER_ID + jobId + randomUUID
```

Wrong-owner acquisition, renewal, and release are denied in disposable SQL:

- Owner B acquisition: false.
- Owner B renewal: false.
- Owner B release: false.

### Confirmed defect: stale workers can mutate jobs

Affected files:

- `src/lib/db.ts:158-169`
- `migrations/003_background_jobs.sql:75-103`
- `migrations/006_security_hardening.sql:367-392`
- `worker/server.ts:183-185`

Evidence:

`completeJob()`, `heartbeatJob()`, `failJob()`, and progress updates use only
`job_id`. The operation lock owner token is not stored in `scan_jobs`.

After job reclaim or operation-lock expiry:

1. Worker A may still execute.
2. Worker B claims the row.
3. Worker A calls `completeJob(jobId, ...)`.
4. The service-role PATCH has no stale-owner predicate and succeeds.

Fix:

- Add `claim_owner_id` or `operation_owner_id` to `scan_jobs`.
- Set it atomically in `claim_shipcheck_job()`.
- Require the claim owner in heartbeat, progress, complete, fail, and lease
  release RPCs.
- Reject stale mutations using `job_id + claim_owner_id`.

### Potential defect: leaseValid may lag renewal failure

Affected file:

- `worker/server.ts:158-176`

Renewal uses an asynchronous callback to set `leaseValid`. It is possible for
execution to continue between the renewal request failing and the callback
state update.

Fix:

- Make renewal synchronous before each critical mutation.
- Or maintain a monotonic local lease deadline and fail closed when the deadline
  passes.
- Never set `leaseValid` optimistically from stale callback timing.

## 3. Job deferral

### Verified behavior

The worker defers lock contention rather than permanently failing:

- `defer_shipcheck_job()` requires `status = running` and `attempts < 3`.
- Backoff is bounded from 1.5 seconds to 30 seconds.
- Lock contention does not call `failJob()`.

### Confirmed defect: attempts are not owner-accounted

Affected files:

- `worker/server.ts:151-172`
- `migrations/008_operation_and_workspace_leases.sql:214-240`
- `migrations/006_security_hardening.sql:367-392`

`defer_shipcheck_job()` accepts `p_attempts` but does not use it. It changes
`status` to queued based on the database row's actual state, while
`job.attempts` is only used in the local backoff calculation.

The existing `claim_shipcheck_job()` increments `attempts` on every claim,
including deferral/reclaim cycles.

Fix:

- Count only real worker executions, or count lock-contention deferrals
  separately.
- Add `defer_count` and `next_available_at` columns.
- `claim_shipcheck_job()` should enforce `next_available_at`.
- Remove the unused `p_attempts` argument or make it an owner-claim predicate.

### Potential defect: busy polling and restart behavior

The worker defers a claimed job inside `processClaimedJob()` and returns to the
poll loop. The job is marked queued again. On restart, no due timestamp or
defer owner remains.

The system can immediately reclaim and delay again, creating busy polling.

Fix:

- Persist `next_available_at`.
- Claim only jobs with `status = queued AND next_available_at <= now()`.
- Preserve job attempts and do not increment attempts for lock deferral.
- Restart should preserve the deferred due timestamp.

## 4. Repository traversal

### Verified behavior

Affected file:

- `src/scanner/repo/walk.ts`

The implementation uses `fs.opendir()`.
It buffers one bounded directory batch, sorts that batch locally, and records
`maximum-directory-entry-count` when an overflow entry exists.
Global entry counting occurs while processing entries and stops at
`maxEntries`.

Focused tests passed:

- `maxEntries = 1`
- `maxEntries = 2`
- `maxEntriesPerDirectory = 2`
- Nested remaining-budget behavior
- Sibling traversal after directory truncation

### Confirmed defect: enumeration and overflow probe can overcount

Evidence:

At per-directory limit, `directoryEntries.length` reaches the limit.
The code reads one extra entry as an overflow probe.
That extra entry is not placed in `directoryEntries`, but it is still a
filesystem entry read from the directory.

It is not counted in `entriesVisited`, so global accounting remains exactly
processing-counted. The overflow probe is deliberately separate and should
be represented only as per-directory truncation.

This is not double-counting in `entriesVisited`, but the test/report definition
must state that overflow entries are detected, not included as visited entries.

### Confirmed defect: directoryTruncated is unused

Affected file:

- `src/scanner/repo/walk.ts:122`

The variable is assigned but not used. The truncation reason is still set
directly. This is a lint warning and a maintainability defect, not a security
boundary failure.

Fix:

- Remove `directoryTruncated` or use it to control an explicit per-directory
  incomplete reason.
- Keep per-directory truncation separate from global traversal stop.

## 5. Child processes

### Verified behavior

- stdout max: 1 MiB.
- stderr max: 256 KiB.
- Windows uses `taskkill /PID /T /F`.
- Linux detaches and attempts process-group `SIGKILL`.
- `settled` and fallback timers are present.

Tests passed:

- synchronous block timeout
- normal isolated process
- stdout overflow

### Potential defect: close/error race after timeout

Affected file:

- `src/scanner/process.ts`

`timer` awaits `terminateProcessTree()`, then calls `settleReject()`.
The `close` handler also sees `timedOut` and rejects.
The `settled` guard is intended to make the result exactly once, but timeout
and close callbacks can race before `settled` is set.

There is no explicit close-await in `terminateProcessTree()` for Linux.
The promise should settle before child close; on timeout it calls
`settleReject()` after task termination starts/completes.

Fix:

- Set `settled = true` synchronously before starting termination.
- Store one central `finish(error, resolution)` function.
- Await close or a bounded close timer after termination.
- Clear all timers and stream listeners in one finalizer.

### Potential defect: timeout cleanup promise

The `fallbackTimer` sets `settled = true` before `terminateProcessTree()` has
completed, then rejects. This guarantees parent settlement but can leave
termination still in progress.

Fix:

- Await termination first, then set settled and reject.
- Bounded process-tree termination with close wait and final forced kill.

## 6. Deployment

### Verified

- `tsx` is in runtime `dependencies`.
- Docker uses `npm ci --omit=dev`.
- Docker copies package manifests and source into `/app`.
- Docker includes `worker/server.ts` and `worker/scan-process.ts`.
- `.dockerignore` excludes local environment files and build artifacts.

### Potential issue

The Docker image runs:

```text
node --env-file-if-exists=.env.local --import tsx worker/server.ts
```

The runtime `tsx` dependency is now present. A real production launch test
was not run against the built Docker image.

## 7. Migration 008

### Verified

- Functions use `set search_path = ''`.
- Operation, workspace, and defer RPCs are revoked from public/anon/auth and
  granted to `service_role`.
- RLS is enabled on new tables.
- Migration 001-008 executed successfully in disposable PostgreSQL.

### Confirmed defect

Workspace release is valid only after expiration.

Reproduction is described above.

### Confirmed defect

Operation-lock rows permit same-owner reacquisition. The contract relies on
unique owner tokens but migration 008's `owner_id` matching clause can let a
new operation sharing the token reacquire and reset the lease.

Fix:

- Make reacquisition require exact unique token and lease status.
- Recreate owner tokens for every job.
- Never allow a worker process token to be reused across jobs.

## 8. Quality gates

Actual results:

- Focused tests: 31 passed.
- Full suite: 132 passed, 3 hosted integration tests skipped.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed.
- `npm run lint`: 7 warnings, 0 errors.
- `git diff --check`: passed.
- Migrations 001-008: passed in disposable PostgreSQL.
- Hosted Supabase integration: not executed.

## 9. Severity summary

| Finding | Severity |
|---|---|
| Clone/session lease owner mismatch | High |
| Active workspace database lease cannot release | High |
| Stale worker job mutation without claim owner | High |
| Job deferral lacks persisted due timestamp | Medium |
| Local lease/renewal cleanup race | Medium |
| Child timeout/race hardening incomplete | Medium |
| DirectoryTruncated unused | Low |

## 10. Precise fixes

1. Remove clone-time lease or transfer ownership before `saveSession()`.
2. Split workspace active release from expired reclaim.
3. Add claim owner to `scan_jobs` and owner-guarded mutations.
4. Add persisted `next_available_at`/deferral accounting.
5. Use database owner/expiry verification immediately before filesystem deletion.
6. Centralize process termination and exactly-once parent settlement.
7. Remove or use `directoryTruncated`.

## 11. Remaining limitations

- One-worker-replica restriction remains.
- Hosted Supabase tests not executed.
- Real Railway child/process behavior not executed.
- Sidecar leases are secondary, not cross-replica authority.
- The database queue lacks claim-owner mutation protection.

## Final independent verdict

NOT READY for staging or production.

The unit suite and build do not establish hosted-auth, Supabase migration,
cross-replica, stale-worker, or real-process safety.
