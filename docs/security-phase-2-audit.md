# ShipCheck Phase 2 — Independent Security Verification and Database Integration Audit

Audit date: 2026-12-25

Scope: migrations 001-006, authentication, shared reports, rate limiting, worker cleanup,
deployment configuration, and local regression behavior.

No live Supabase database or live authentication configuration was accessed.
At the time of initial audit, no implementation files were modified.
After the user explicitly approved follow-up remediation, migration 007 and the
associated application configuration were added; they are not claimed as
integration-tested unless a hosted disposable Supabase run executes them.

## Phase 2 follow-up remediation addendum

- Added migration `007_share_and_hmac_hardening.sql`.
- `createShare` now stores a token hash instead of a raw token for new shares.
- Legacy raw-token rows remain readable once, then are backfilled with `token_hash`.
- The report and revoke RPCs now require a 64-character token hash.
- HMAC secrets are required and must be at least 32 characters.
- A previous rate-limit HMAC secret is supported for bounded dual-key continuity.
- The client-IP helper uses an explicit proxy source; Vercel is the default and
  arbitrary forwarding headers remain opt-in.

Follow-up verification status:

- P2-1 proxy trust: FIXED in application code by explicit proxy selection.
- P2-2 missing/weak HMAC secrets: FIXED by startup validation and minimum secret length.
- P2-3 HMAC rotation: FIXED by optional previous-secret dual-key limit checks.
- P2-4 raw share-token storage: FIXED for new links by storing hash in both fields.
- P2-5 hosted-Supabase integration: REMAINS UNTESTED.

## 1. Executive summary

Migration 001-006 executed successfully in a disposable PostgreSQL 17 container after
adding a Supabase-compatible `auth` schema and `anon`, `authenticated`, and
`service_role` roles.

The primary remediated controls function correctly in direct SQL tests:

- Anonymous and authenticated REST-role access to `shared_reports` returned zero rows.
- Invalid, expired, revoked, and cross-user revocation lookups behaved correctly.
- The service-role report lookup RPC returned a valid report.
- Concurrent username claims allowed one owner and rejected the colliding claimant.
- Concurrent rate-limit calls enforced the configured username/IP limit.
- Concurrent cleanup calls were idempotent and preserved an active bucket.
- The production build, TypeScript check, and unit tests passed.

The implementation is still **NOT READY FOR PRODUCTION** because:

1. Disposable Supabase integration tests were not run with a real disposable Supabase project.
2. Platform forwarding-header trust is not deployment-verified and can be exploitable.
3. Missing HMAC secrets silently reduce protection to unsalted SHA-256.
4. Secret rotation can reset rate-limit continuity.
5. Migrations 001-006 require real-Supabase verification of trigger and `auth` behavior.

## 2. Every tested security control

| Control | Result |
|---|---|
| Migration ordering and syntax | Passed with disposable Supabase-compatible roles |
| Migration 007 follow-up syntax | Passed after correcting the primary-key constraint approach |
| Table dependencies | Passed |
| Shared-report RLS | Passed direct anon/authenticated probes |
| Shared-report expiration | Passed |
| Shared-report revocation | Passed |
| Cross-user revocation | Passed |
| Service-role report lookup | Passed |
| Atomic username/IP limit | Passed direct concurrency probes |
| Username normalization | Passed |
| Concurrent username claims | Passed |
| Username uniqueness | Passed |
| Cleanup index | Present |
| Expired cleanup | Passed |
| Active bucket preservation | Passed |
| Cleanup concurrency | Passed |
| Worker 24-hour scheduling | Passed source inspection |
| Worker failure recovery | Passed source inspection |
| Server-only secret bundle | Passed browser-static bundle search |

## 3. Migration execution results

The first plain-PostgreSQL attempt stopped at migration 002 because `authenticated`
did not exist. That is a test-harness difference, not a ShipCheck migration failure.
The disposable database was recreated with Supabase-compatible roles.

All migrations then completed with `ON_ERROR_STOP=1`:

```text
001_init.sql
002_auth_hardening.sql
003_background_jobs.sql
004_usernames.sql
005_auth_remediation.sql
006_security_hardening.sql
```

PostgreSQL confirmed these constraints:

- `scans.user_id` references `auth.users(id)` with `ON DELETE CASCADE`.
- `profiles.id` references `auth.users(id)` with `ON DELETE CASCADE`.
- `profiles.username_normalized` is unique.
- `profiles.username_normalized` has the ShipCheck username format check.
- `shared_reports.scan_id` references `scans(scan_id)` with `ON DELETE CASCADE`.

Migrations 001-006 were not run against Supabase hosted PostgreSQL.

## 4. Authentication test results

Direct database evidence:

- Supplied usernames were lowercased and trimmed.
- `Alpha_User` and `beta_user` stored normalized values equal to their display values.
- Two simultaneous claims for `race_claim` produced one success and one
  `SHIPCHECK_USERNAME_TAKEN` rejection.
- Profile RLS remains enabled, with no public profile policy in migration 006.

Not executed because a real disposable Supabase Auth project was unavailable:

- Supabase registration.
- Email login.
- Username login through Next.js.
- Incorrect passwords.
- Nonexistent accounts.
- Account enumeration behavior.
- Password recovery.
- Session persistence.
- HMAC fallback/rotation through the HTTP route.

## 5. Shared report authorization results

Direct disposable PostgreSQL probes:

| Probe | Result |
|---|---|
| Anonymous REST-role `SELECT` | 0 rows |
| Authenticated REST-role `SELECT` | 0 rows |
| Valid token RPC lookup | Report returned |
| Invalid token RPC lookup | `false` |
| Expired token RPC lookup | `false` |
| Revoked token RPC lookup | `false` |
| Cross-user revocation | `false` |
| Owner revocation | `true` |

The final migration drops `shared_reports_public_select`; no replacement public-select
policy is created. Service-role access is server-only. The report page calls `getShare`,
which uses the service-role RPC rather than direct browser REST access.

## 6. Concurrency test results

### Username claims

Two parallel claim transactions used different authenticated user IDs and the same
normalized username. One succeeded. The other returned `SHIPCHECK_USERNAME_TAKEN`.

### Rate-limit updates

Eight parallel calls used one username key and one IP key with a limit of five.
Five calls returned `true`; three returned `false`.

This demonstrates that concurrent row updates are serialized by the primary-key
row and that the total attempt count is not bypassed.

### Cleanup

Two parallel cleanup calls ran. One deleted the expired row and one returned zero;
the repeated active bucket remained present.

### Report revocation

Owner revocation changed `revoked_at`; a subsequent service-role lookup returned no
report. A cross-user revocation attempt returned false.

## 7. Worker reliability results

[worker/server.ts](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/worker/server.ts)
initializes `lastDatabaseCleanup = 0`, so database cleanup runs immediately when the
worker starts and approximately every 24 hours afterward.

If a cleanup RPC throws, the outer worker loop catches the error and retries after
five seconds. `lastDatabaseCleanup` is assigned only after both cleanup calls succeed,
so a partial failure does not suppress the next retry.

Worker restart resets the 24-hour timer and causes immediate cleanup. Multiple worker
instances can execute cleanup concurrently; both SQL operations are idempotent.

The cleanup deletes only `reset_at <= now()`, preserving active authentication buckets.

## 8. Deployment configuration findings

The following variables are server-only:

- `SUPABASE_SERVICE_ROLE_KEY`
- `SHIPCHECK_RATE_LIMIT_HMAC_SECRET`
- `SHIPCHECK_SHARE_TOKEN_SECRET`

A search of `.next/static` found no secret variable references or secret values.

Missing public Supabase configuration fails explicitly for browser/server Supabase
clients. Missing database service credentials fail database operations and worker startup.

Missing HMAC secrets do not fail closed; the implementation falls back to unsalted
SHA-256. That preserves functionality but does not provide server-secret-protected keys.

## 9. Regressions discovered

### P2-1: Platform forwarding-header trust may not be deployment-verified

**Severity:** MEDIUM

Affected code:

- [security.ts](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/src/lib/security.ts:25)
- [username-login route](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/src/app/api/auth/username-login/route.ts:16)

The implementation trusts `cf-connecting-ip`, `fly-client-ip`, and
`x-vercel-forwarded-for` whenever supplied. It does not verify that the active
deployment proxy strips or overwrites client-supplied versions.

Exploitation: an attacker who can control these headers in a misconfigured deployment
can rotate the IP value for each request and bypass the IP bucket.

Proposed remediation: accept one platform-validated IP mechanism for the actual
production topology, fail closed or use a shared fallback bucket when it is absent,
and explicitly strip all other forwarding headers at the edge/proxy.

### P2-2: Missing or weak HMAC secrets are not rejected

**Severity:** MEDIUM

Affected code:

- [security.ts](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/src/lib/security.ts:3)

The implementation accepts missing secrets and falls back to unsalted SHA-256.
It does not require a minimum secret length or reject a weak value.

Exploitation: an attacker with the known hashed values can still use offline
dictionary or rainbow-table analysis for username/IP pseudonyms.

Proposed remediation: require a high-entropy secret in production startup and
environment validation. Refuse authentication/rate-limit operations if it is missing
or too short. Document rotation restart and continuity behavior.

### P2-3: HMAC rotation resets active bucket continuity

**Severity:** MEDIUM

Affected code:

- [security.ts](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/src/lib/security.ts:3)
- [005_auth_remediation.sql](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/migrations/005_auth_remediation.sql)

Changing the rate-limit HMAC secret changes every key, while existing row keys remain
under the old secret until expiry. This is a deliberate continuity reset and can allow
a short reset window after rotation.

Proposed remediation: rotate during low-risk periods and preserve dual-key
acceptance for a bounded overlap period only if operationally practical.

### P2-4: Raw share tokens remain stored alongside hashes

**Severity:** LOW

Affected code:

- [db.ts](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/src/lib/db.ts:79)
- [006_security_hardening.sql](/C:/Users/hp/Downloads/ShipCheck_Auth_Fixes/ShipCheck/migrations/006_security_hardening.sql:18)

New rows store both `token` and `token_hash`; the fallback lookup also supports legacy
rows with no hash. This preserves existing share links but leaves bearer values exposed
to any service-role SQL capability or database backup reader.

Proposed remediation: after verifying no legacy links rely on raw lookup, migrate
existing rows to `token_hash` and remove raw token storage/access. The database
migration must preserve the existing capability model and be tested before rollout.

### P2-5: Disposable Supabase integration coverage is not complete

**Severity:** LOW

The Vitest suite still skips the Supabase integration file unless disposable credentials
are provided.

Proposed remediation: run the integration suite against a disposable hosted project
with migrations 001-006 and verify real Supabase Auth trigger, role, and RLS behavior.

## 10. Remaining vulnerabilities

- Production proxy trust topology is unverified.
- HMAC secrets are optional and weak/missing values are not rejected.
- Active rate-limit buckets reset after HMAC rotation.
- Raw share tokens are retained for backward compatibility.
- Real hosted-Supabase RPC, trigger, RLS, and Auth behavior is not yet executed.
- Concurrent report retrieval/revocation was verified via SQL lookup semantics but not
  by HTTP integration tests.

## 11. Evidence and reproducible test commands

Disposable PostgreSQL setup:

```powershell
docker run --name shipcheck-phase2-audit `
  -e POSTGRES_PASSWORD=phase2audit `
  -e POSTGRES_DB=shipcheck_audit `
  -d postgres:17-alpine
```

Migration execution:

```powershell
Get-ChildItem migrations -Filter '*.sql' |
  Sort-Object Name |
  ForEach-Object {
    docker exec shipcheck-phase2-audit psql `
      -U postgres -d shipcheck_audit -v ON_ERROR_STOP=1 `
      -f "/tmp/shipcheck-migrations/$($_.Name)"
  }
```

Regression commands:

```powershell
npm test
npx tsc --noEmit
npm run lint
npm run build
```

Supabase integration command from the repository:

```powershell
$env:RUN_SUPABASE_INTEGRATION="1"
$env:SUPABASE_TEST_URL="https://DISPOSABLE_PROJECT.supabase.co"
$env:SUPABASE_TEST_ANON_KEY="DISPOSABLE_ANON_KEY"
$env:SUPABASE_TEST_SERVICE_ROLE_KEY="DISPOSABLE_SERVICE_ROLE_KEY"
npm test
```

Do not set these variables for a live project.

Key actual results:

- 89 unit tests passed.
- 3 Supabase integration tests skipped.
- TypeScript check passed.
- ESLint passed with 4 existing unused-directive warnings.
- Production build passed.
- Migrations 001-007 passed in disposable PostgreSQL.
- Supabase integration tests did not execute.

## 12. Finding severity summary

| Finding | Severity |
|---|---|
| Proxy forwarding-header trust not deployment-verified | MEDIUM |
| Missing/weak HMAC secrets are not rejected | MEDIUM |
| HMAC rotation resets bucket continuity | MEDIUM |
| Raw share tokens retained | LOW |
| Disposable Supabase integration not completed | LOW |

## 13. Final production readiness verdict

**NOT READY FOR PRODUCTION**

Unit tests and disposable PostgreSQL migration/concurrency probes are insufficient
for a production authorization decision. The remaining proxy trust, secret
configuration, HMAC rotation, raw-token, hosted-Supabase RLS, and real Auth integration
items must be verified and accepted before production deployment.
