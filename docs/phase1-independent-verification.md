# ShipCheck Independent Phase 1 Verification

Audit date: 2026-12-26

This verification was read-only. No implementation file, migration, Supabase
project, production configuration, secret, commit, or deployment was changed.

## Executive summary

Overall verdict: **FAIL**

Phase 1 materially improves claim-owner mutation enforcement and separates
normal workspace release from expired reclamation, but three high-confidence
defects remain:

1. Stale workers can persist or update scan reports outside job-owner-guarded RPCs.
2. Migration 008 leaves an ownerless `defer_shipcheck_job(uuid, integer)` overload
   callable through `service_role`.
3. Migration 009 normal workspace release and stale-worker job mutations need
   stronger atomic integration with report persistence and completion.

## Confirmed findings

### IV-1: Stale workers bypass job ownership through report persistence

Severity: **HIGH**

Affected files:

- `src/lib/db.ts:31-55`
- `worker/server.ts:75`
- `worker/server.ts:103-110`
- `migrations/009_phase1_claim_and_workspace_fix.sql:110-133`

Evidence:

`persistScan()` and `updateScan()` use direct `POST`/`PATCH` REST operations
against the `scans` table. These operations carry `scan_id` and `user_id`, but
carry no job claim-owner token.

`worker/server.ts` calls `persistScan()` before `completeJob()` and
`updateScan()` before `completeJob()`.

`completeJob()` invokes `complete_shipcheck_job()` and returns a boolean, but the
worker ignores the returned value.

Reproduction:

1. Worker A claims job J and receives owner A.
2. Worker A loses its operation heartbeat and is reclaimed by Worker B.
3. Worker B gets owner B.
4. Worker A still persists or updates `scans`.
5. Worker A calls `completeJob(J, ownerA, ...)`, which returns false.
6. Worker A ignores false and leaves the stale report in the database.

Impact:

A stale worker can overwrite a new scan revision or persist an obsolete report
after the current job owner changed.

Required remediation:

- Make report persistence and job completion one owner-guarded database
  transaction or RPC.
- Move `persistScan()` and `updateScan()` behind owner-verified RPC functions.
- Check `completeJob()` return values and fail/rollback on false.
- Remove direct stale-worker report REST writes.

### IV-2: Ownerless deferral overload remains callable

Severity: **HIGH**

Affected files:

- `migrations/008_operation_and_workspace_leases.sql:214-238`
- `migrations/009_phase1_claim_and_workspace_fix.sql:160-177`
- `migrations/009_phase1_claim_and_workspace_fix.sql:225-234`

Evidence:

Migration 008 defines:

```sql
defer_shipcheck_job(p_job_id uuid, p_attempts integer)
```

Migration 009 defines a new overloaded function:

```sql
defer_shipcheck_job(p_job_id uuid, p_claim_owner_id text)
```

Migration 009 does not drop the 008 integer overload.

Disposable PostgreSQL inspection showed both overloads exist.
The integer overload is granted to `service_role`, and its implementation has no
claim-owner predicate.

A service-role caller can change a running job to queued without proving the
claim owner.

Required remediation:

- Add an additive migration that drops
  `defer_shipcheck_job(uuid, integer)`.
- Ensure no ownerless deferral overload exists.
- Keep only the text-owner overload.
- Update any stale migration/snippet definitions consistently.

### IV-3: Migration 009 workspace release replacement is owner-safe, but cleanup has a fail-open fallback concern

Severity: **MEDIUM**

Affected files:

- `migrations/009_phase1_claim_and_workspace_fix.sql:184-217`
- `src/scanner/session.ts:175-184`

Evidence:

The normal release RPC deletes only matching `scan_id` and `owner_id`.
The expired reclamation RPC separately requires expiration.
Wrong-owner normal release returns false.

`cleanupSession()` stops if the database release RPC returns false and does not
attempt local deletion. This is fail-closed for data deletion, but it can leave
a local workspace indefinitely.

Required remediation:

- Separate "release database lease", "release local workspace", and "expired
  reclaim" operations with explicit outcomes.
- If database release succeeds, perform owner-verified local cleanup.
- If database release fails, retain the local workspace and schedule retry or
  explicit stale recovery.
- Do not present failure as successful cleanup.

## Original defect classifications

### Defect 1: clone/session lease ownership

Classification: **PARTIALLY RESOLVED**

Verified:

- `cloneRepo()` no longer creates a foreign sidecar lease.
- `saveSession()` acquires database and local leases using `WORKSPACE_OWNER_ID`.
- Database/local acquisition failure is fail-closed.

Not verified or incomplete:

- There is no explicit local test that clones, creates a session, and then
  verifies the same owner in both database and sidecar state.
- Session-registration failure cleanup does not have a focused regression test.
- Clone cleanup tests do not prove owner handoff across database/local layers.

### Defect 2: active workspace lease release

Classification: **VERIFIED RESOLVED**

Verified:

- Normal release verifies `scan_id` and owner.
- Expired reclamation verifies owner and expiration separately.
- Wrong-owner release and repeated release return false.
- Disposable SQL probes passed for active owner release and expired reclamation.

Remaining test gap:

- Concurrent database release/reclamation was not execution-tested.

### Defect 3: stale worker job mutations

Classification: **PARTIALLY RESOLVED**

Verified:

- Every new text-owner mutation RPC requires `claim_owner_id`.
- Wrong-owner progress/heartbeat/complete/fail/defer paths reject mismatches.
- A new UUID is generated by `claim_shipcheck_job()` on each claim.

Not resolved:

- Direct `persistScan()` and `updateScan()` mutations bypass claim-owner RPCs.
- `completeJob()` boolean is ignored.
- Stale report writes can occur before completion RPC validation.
- The ownerless deferral overload remains callable.

## Migration permission audit

### Migration 009 self-contained grants

Migration 009 explicitly:

- Creates tables and functions.
- Uses `set search_path = ''`.
- Revokes function access from `PUBLIC`, `anon`, and `authenticated`.
- Grants only `service_role` where appropriate.

Therefore manual GRANTs are not necessary for migration 009's new functions.

The previous disposable SQL transcript was not evidence of migration omission
for normal job/workspace RPCs.

### Migration 009 remaining permission issue

The ownerless deferral overload was inherited from migration 008 and retained.
Migration 009 revokes/grants only the text-owner overload.

The integer overload remains:

- Owned by `postgres`.
- `SECURITY DEFINER`.
- `search_path = ''`.
- Granted to `service_role`.
- Callable without a claim owner.

This is a confirmed permission and state-mutation bypass.

## Claim-owner mutation audit

Verified owner-guarded:

- Heartbeat RPC.
- Progress RPC.
- Complete RPC.
- Fail RPC.
- Text-owner deferral RPC.

Not owner-guarded:

- `persistScan()` direct REST write.
- `updateScan()` direct REST write.
- Ownerless integer deferral overload.

The worker does not verify `completeJob()`'s boolean return.

## Test integrity

### Passing test scope

`npm test`:

- 20 test files passed.
- 134 tests passed.
- 4 integration tests skipped.

The new integration test covers only wrong/current progress owner behavior.

### Missing cases

- Successful clone/session registration with a matching owner.
- Session registration failure cleanup.
- Concurrent claim-owner reclamation with stale report persistence.
- Wrong/current heartbeat.
- Wrong/current complete.
- Wrong/current fail.
- Wrong/current deferral.
- Ownerless integer deferral overload denial.
- Active workspace database release by owner.
- Concurrent release/reclamation.
- Direct `persistScan()` and `updateScan()` stale-write denial.

The integration suite has only 4 test cases and remains hosted-disposable-only.

## Migration integrity

### Fresh database

Migrations 001-009 executed successfully in disposable PostgreSQL.

### Existing database

Migration 009 is additive:

- Adds `claim_owner_id`.
- Replaces existing claim RPC.
- Replaces/overloads workspace and deferral RPCs.

Existing database compatibility is plausible, but hosted execution was not
available.

### Idempotency

- `claim_owner_id` uses `add column if not exists`.
- Indexes use `if not exists`.
- RPCs use replace semantics.
- One ownerless deferral overload is not removed.

### Transaction safety

Migration 009 file operations are not wrapped in a single explicit transaction
by the migration itself. Supabase SQL Editor execution generally treats a
script as one batch, but a transaction boundary was not declared.

### Rollback

No down migration exists.
Reverting `claim_owner_id` requires dropping owner-guarded RPCs and restoring
the 008 or 006 claim implementation. This is not safely reversible with a
simple automatic rollback.

## Quality gates

Executed:

- `npm test`: 134 passed, 4 skipped.
- `npx tsc --noEmit`: passed.
- `npm run lint`: 0 errors, 4 existing warnings.
- `npm run build`: passed.
- `git diff --check`: passed.
- Migrations 001-009: passed disposable PostgreSQL.

Not executed:

- Hosted disposable-Supabase integration suite.
- Real Railway multi-process or process-crash tests.
- Concurrent SQL claim/reclaim stress test across hosted sessions.

## Remaining limitations

- Stale worker report writes remain.
- One ownerless deferral overload remains.
- One-Railway-worker restriction remains.
- Sidecar leases are local and not cross-replica authority.
- Session release and local cleanup are not a single atomic operation.

## Required remediation

1. Add a migration that drops `defer_shipcheck_job(uuid, integer)`.
2. Replace direct `persistScan()`/`updateScan()` with owner-guarded report RPCs.
3. Atomically verify and complete scan jobs/report persistence.
4. Check all mutation RPC boolean results and stop stale workers.
5. Add stale reclamation and concurrent report-write SQL tests.
6. Add clone/saveSession/registration-failure cleanup tests.

## Final verdict

**FAIL**

The unit suite passes, but Phase 1 does not satisfy stale-worker report
integrity or ownerless-deferral elimination.
