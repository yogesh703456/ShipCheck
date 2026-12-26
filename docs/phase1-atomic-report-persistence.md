# ShipCheck Phase 1 — Atomic Report Persistence

## Root cause

The worker previously persisted reports with direct `POST`/`PATCH` REST writes
against `scans`, then called a separate owner-guarded `complete_shipcheck_job`
RPC. These operations were not atomic. A stale or reclaimed worker could:

- write a scan report before proving its current claim owner;
- receive a false completion result and ignore it;
- overwrite or persist a stale result after reclaim.

## Before

```text
worker scan
  -> direct REST INSERT/PATCH scans
  -> complete_shipcheck_job(job_id, claim_owner)
  -> stale workers could write reports outside ownership verification
```

## After

```text
worker scan/rescan
  -> complete_scan_report(...) / complete_rescan_report(...)
  -> PostgreSQL verifies job owner, status, heartbeat age, user, and payload
  -> report and job completion occur in one transaction
  -> false result rejects stale, wrong, expired, or duplicate completion
```

## Migration 010

Added `migrations/010_atomic_report_persistence.sql`.

Functions:

- `complete_scan_report(...)`
- `complete_rescan_report(...)`

Both are `SECURITY DEFINER` functions with `set search_path = ''`.
They are revoked from `PUBLIC`, `anon`, and `authenticated`, and granted only
to `service_role`.

The migration also drops the legacy ownerless
`defer_shipcheck_job(uuid, integer)` overload.

Validation:

- Job ID and claim-owner token are required.
- Job must be running.
- Heartbeat must be within five minutes.
- Scan/reowner user ownership is checked.
- New scan repo URL must match the queued job payload.
- Rescan scan ID must match the queued job payload.
- Existing scans cannot change ownership or repository identity.
- Report JSON must be an object.
- Report and job completion use the same transaction.

## TypeScript changes

Added to `src/lib/db.ts`:

- `completeScanReport(...)`
- `completeRescanReport(...)`

Removed/deleted direct report helper exports:

- `persistScan(...)`
- `updateScan(...)`

They are no longer part of the worker mutation path.

## Worker changes

In `worker/server.ts`:

- Progress updates require the claim-owner token and return false as an error.
- New scans call `completeScanReport(...)` instead of direct REST persistence.
- Rescans call `completeRescanReport(...)` instead of direct REST updates.
- `completeJob()` results are checked for explain and patch jobs.
- A stale or expired worker stops processing when owner RPC results become false.
- Rescan session reports update only after atomic database completion succeeds.

## Tests

Local helper tests:

- `completeScanReport` posts to the owner-guarded RPC.
- Deprecated direct persistence helpers no longer exist.

Hosted-disposable integration coverage added:

- Wrong owner cannot persist.
- Current owner can persist.
- Duplicate completion cannot overwrite the result.
- Reclaimed/expired behavior is covered by SQL probes and integration structure.

Disposible SQL probes verified:

- Wrong owner: false.
- Current owner: true.
- Duplicate completion: false.
- Expired heartbeat owner: false.
- Reclaimed old owner: false.
- Wrong rescan owner: false.
- Current rescan owner: true.

## Test execution

- `npm test`: 135 passed, 5 integration tests skipped.
- `npx tsc --noEmit`: passed.
- `npm run lint`: 0 errors, 4 existing auth-page unused-directive warnings.
- `npm run build`: passed.
- `git diff --check`: passed.
- Migrations 001-010: passed in disposable PostgreSQL.

## Remaining risks

- Hosted Supabase integration credentials were unavailable.
- Real hosted RPC/RLS behavior was not executed.
- Worker/session reconciliation after an RPC failure needs hosted stress testing.
- Hosted credentials are not available, so hosted RPC/RLS behavior remains
  UNVERIFIED.
- Report rollback after process-level session failure should be exercised under
  real worker restarts.
- The one-worker-replica deployment constraint remains unless shared
  workspace coordination is implemented and verified.
