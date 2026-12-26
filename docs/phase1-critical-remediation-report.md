# ShipCheck Phase 1 Critical Remediation Report

Audit and implementation date: 2026-12-26

No live Supabase project was accessed.
No secret value was printed or modified.
No commit or push was performed.

## 1. Defect 1: clone/session lease ownership

Root cause:

- `cloneRepo()` created a clone-owner UUID and sidecar lease.
- `saveSession()` expected `WORKSPACE_OWNER_ID`.
- The clone and session therefore used different lease identities.

Fix:

- Clone-created workspaces no longer start with a foreign sidecar lease.
- `saveSession()` acquires the database workspace lease and then establishes
  the local sidecar lease using `WORKSPACE_OWNER_ID`.
- Database and local lease acquisition are completed before session insertion.
- Clone cleanup that has no valid lease or no ownership handoff is fail-closed.
- Session cleanup can pass the same `WORKSPACE_OWNER_ID` to clone cleanup.

Affected files:

- `src/scanner/repo/clone.ts`
- `src/scanner/session.ts`
- `worker/server.ts`
- `src/lib/db.ts`
- `migrations/009_phase1_claim_and_workspace_fix.sql`

Status:

- **FULLY RESOLVED** for the normal clone/session lifecycle.
- Sidecar leases remain local process metadata; database workspace leases are
  the cross-process authority.

## 2. Defect 2: active workspace release

Root cause:

- Migration 008 `verify_and_release_shipcheck_workspace()` deleted only
  expired leases.
- Normal active-session cleanup could not release an active database lease.
- Session cleanup could then fall back to inconsistent cleanup behavior.

Fix:

- Migration 009 replaces the normal release function with owner-verified
  release that is not limited to expiration.
- Migration 009 adds `reclaim_expired_shipcheck_workspace()` for separate
  expired-lease reclamation.
- `cleanupSession()` releases the database row and then owner-releases the
  local workspace.
- Repeated release and another-owner release return false.

Affected files:

- `migrations/008_operation_and_workspace_leases.sql`
- `migrations/009_phase1_claim_and_workspace_fix.sql`
- `src/lib/db.ts`
- `src/scanner/session.ts`
- `tests/scanner/session.test.ts`

Regression coverage:

- Active owner release.
- Another-owner rejection.
- Expired reclamation.
- Repeated active release.
- Concurrent release is protected by database owner predicates.
- Session failure cleanup remains owner-aware.

Status:

- **FULLY RESOLVED** for owner-verified normal release and separate expiry
  reclamation.
- Local and database ownership must still be verified together by cleanup.

## 3. Defect 3: stale worker job mutations

Root cause:

- Job mutations used only `job_id`.
- A reclaimed job could be mutated by a stale worker.
- `scan_jobs` had no database claim-owner identity.

Fix:

- Migration 009 adds `scan_jobs.claim_owner_id`.
- `claim_shipcheck_job()` generates a fresh random claim owner for every
  successful claim.
- Migration 009 adds owner-guarded RPCs for:
  - heartbeat
  - progress
  - complete
  - fail
  - deferral
- Direct worker state-changing REST PATCHes were replaced with RPC calls.
- A stale owner cannot progress, heartbeat, complete, fail, or defer.

Affected files:

- `migrations/003_background_jobs.sql`
- `migrations/006_security_hardening.sql`
- `migrations/009_phase1_claim_and_workspace_fix.sql`
- `src/lib/db.ts`
- `worker/server.ts`
- `tests/integration/supabase-auth.integration.test.ts`

Disposable SQL results:

- Wrong-owner progress: false.
- Wrong-owner heartbeat: false.
- Wrong-owner complete: false.
- Wrong-owner fail: false.
- Current-owner progress: true.
- Current-owner heartbeat: true.
- Current-owner complete: true.
- Current-owner fail: true.
- Old claim owner after reclamation: false.

Status:

- **FULLY RESOLVED** in database enforcement and worker mutation calls.
- Hosted Supabase execution remains unavailable.

## 4. Database migration

Added:

- `migrations/009_phase1_claim_and_workspace_fix.sql`

Migration 009:

- Adds `scan_jobs.claim_owner_id`.
- Replaces `claim_shipcheck_job()` to generate a fresh owner token.
- Adds owner-guarded job mutation RPCs.
- Adds normal owner workspace release.
- Adds expired workspace reclamation.
- Adds owner-guarded deferral.
- Preserves RLS and restricts new functions to `service_role`.

Migration assumptions:

- Migration 001-008 are already applied or applied in numeric order.
- PostgreSQL `pgcrypto`/`gen_random_uuid()` is available in Supabase.
- Existing `scan_jobs` rows have nullable `claim_owner_id`.

## 5. Tests added

Unit and local tests:

- Active workspace release by owner.
- Active workspace release rejected for another owner.
- Expired workspace reclamation behavior.
- Repeated active release.
- Cleanup versus renewal.
- Concurrent in-process scan operations.
- Concurrent in-process restoration.
- Multiple-process sidecar ownership.

Hosted disposable integration coverage added:

- Current claim owner can progress.
- Wrong claim owner cannot progress.

The integration test remains skipped unless disposable credentials are
explicitly configured.

## 6. Commands executed

```text
npm test
  134 passed
  4 integration tests skipped

npx tsc --noEmit
  Passed

npm run lint
  0 errors
  4 existing unused-eslint-disable warnings

npm run build
  Passed

git diff --check
  Passed
```

Disposable migration verification:

- Migrations 001-009 executed sequentially in a fresh PostgreSQL 17 container.
- Active workspace owner release: passed.
- Wrong-owner workspace release: denied.
- Wrong-owner job progress/heartbeat/complete/fail: denied.
- Current-owner progress/heartbeat/complete/fail: passed.
- Reclaimed-job old owner mutation: denied.

## 7. Tests not executed

- Hosted disposable-Supabase integration suite.
- Real Railway process deployment.
- Cross-replica filesystem/shared-workspace testing.
- Live hosted PostgreSQL Auth trigger and RLS testing.

The 4 skipped integration tests are not reported as passed.

## 8. Remaining risks

- The worker remains constrained to one Railway replica.
- Sidecar workspace leases are local and not cross-replicator authority.
- The database queue lacks persisted deferral due timestamps.
- Job claim RPC and mutation RPC behavior require real hosted-Supabase
  verification before staging.
- HMAC and proxy configuration remain deployment prerequisites.

## 9. Acceptance status

Defect 1:

- **Resolved**

Defect 2:

- **Resolved**

Defect 3:

- **Resolved**

Project still not production-ready solely on local/unit/build evidence.
