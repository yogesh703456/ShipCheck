# ShipCheck Final Release Audit

Audit date: 2026-12-25

Audit mode: independent verification and reconciliation only.

No application implementation was changed.
No migration was created during this audit.
No environment file was changed.
No live Supabase project or production Auth configuration was contacted.
No commit or deployment was performed.

## 1. Executive summary

The repository contains migrations `001_init.sql` through
`007_share_and_hmac_hardening.sql`. Migrations 001-007 execute sequentially
in a fresh disposable PostgreSQL 17 container with Supabase-compatible roles
and an `auth` schema.

The latest application code matches the migration 007 RPC signatures:

- `consume_shipcheck_auth_attempt` in the username-login route uses the seven
  migration arguments.
- `get_shipcheck_shared_report` uses token and token-hash arguments.
- `revoke_shipcheck_shared_report` uses token, token-hash, and user-id arguments.
- New shares store a token hash in both `token` and `token_hash`.
- The worker calls auth-rate-limit cleanup and job cleanup.

The following checks passed:

- 89 unit tests passed.
- TypeScript check passed.
- Production build passed.
- ESLint passed with 4 existing unused-eslint-disable warnings and no errors.
- Disposable PostgreSQL migration execution passed.
- Anonymous and authenticated direct REST-role table probes returned no
  `shared_reports` rows.
- Valid, invalid, expired, revoked, owner, and cross-user report SQL behavior
  passed.
- Concurrent username collision handling passed.
- Concurrent rate-limit enforcement passed.
- Concurrent cleanup passed and preserved an active bucket.

The following remain unavailable or unverified:

- Hosted disposable-Supabase integration tests.
- Real Supabase Auth registration, email login, username login, password reset,
  session, trigger, RLS, and confirmation behavior.
- HTTP-level share creation/retrieval/revocation.
- Real deployment proxy-header topology.
- Real HMAC secret provisioning and rotation.

Final verdict: **NOT READY FOR STAGING**.

## 2. Exact current repository state

The project root is:

`C:\Users\hp\Downloads\ShipCheck_Auth_Fixes\ShipCheck`

Relevant Git observation:

- Git reported the entire project directory as untracked relative to the parent
  repository root `C:\Users\hp`.
- No project-specific tracked diff was returned.
- This audit therefore cannot use Git diff as a baseline for identifying
  previously modified files.

Exact migration inventory:

| Migration | Size | Result |
|---|---:|---|
| `001_init.sql` | 1480 bytes | Passed |
| `002_auth_hardening.sql` | 2403 bytes | Passed |
| `003_background_jobs.sql` | 4685 bytes | Passed |
| `004_usernames.sql` | 3066 bytes | Passed |
| `005_auth_remediation.sql` | 3482 bytes | Passed |
| `006_security_hardening.sql` | 15653 bytes | Passed |
| `007_share_and_hmac_hardening.sql` | 6168 bytes | Passed |

Existing audit reports:

- `docs/security-phase-2-audit.md`

This final report is `docs/final-release-audit.md`.

## 3. Migration execution results

A disposable PostgreSQL 17 container was created with a clean database.
The setup added Supabase-compatible `anon`, `authenticated`, and `service_role`
roles plus a minimal `auth.users` table and `auth.uid()` function.

All migrations executed sequentially with `psql -v ON_ERROR_STOP=1`.
No migration 001-007 SQL error remained after execution.

Only initial migration-notice output occurred for policies/triggers absent in a
fresh database. These notices were harmless and are Supabase-style idempotency
behavior.

Constraints verified:

- `batches.user_id -> auth.users(id)` with cascade delete.
- `profiles.id -> auth.users(id)` with cascade delete.
- `profiles.username_normalized` is unique.
- `profiles.username_normalized` matches the ShipCheck format check.
- `scans.user_id -> auth.users(id)` with cascade delete.
- `shared_reports.scan_id -> scans(scan_id)` with cascade delete.
- `auth_rate_limits.key_hash` is the primary key.
- `auth_rate_limits.attempts >= 0`.

Indexes verified:

- `auth_rate_limits_reset_at_idx`.
- `shared_reports_expires_idx`.
- `shared_reports_token_hash_idx`.
- Existing scan, batch, profile, and report indexes.

## 4. RLS, RPC and SECURITY DEFINER reconciliation

RLS policies observed:

- `scans_select_own`
- `scans_insert_own`
- `scans_update_own`
- `batches_select_own`
- `batches_insert_own`
- `batches_update_own`

No public `shared_reports` SELECT policy exists after migration 006.

SECURITY DEFINER functions all use `search_path = ''`:

- `claim_shipcheck_username`
- `claim_shipcheck_job`
- `cleanup_expired_auth_rate_limits`
- `cleanup_shipcheck_jobs`
- `consume_shipcheck_auth_attempt`
- `enqueue_shipcheck_job`
- `get_shipcheck_shared_report`
- `handle_shipcheck_user_profile`
- `revoke_shipcheck_shared_report`
- `sync_shipcheck_profile_email`
- `sync_shipcheck_profile_username`

Trigger-only functions were not executable for `anon`, `authenticated`, or
`service_role`.

EXECUTE privileges:

| RPC | anon | authenticated | service_role |
|---|---|---|---|
| `claim_shipcheck_username(text)` | No | Yes | No |
| `consume_shipcheck_auth_attempt(...)` | No | No | Yes |
| `get_shipcheck_shared_report(text,text)` | No | No | Yes |
| `revoke_shipcheck_shared_report(text,text,uuid)` | No | No | Yes |
| `enqueue_shipcheck_job(...)` | No | No | Yes |
| `claim_shipcheck_job()` | No | No | Yes |
| `cleanup_shipcheck_jobs()` | No | No | Yes |

No test role had direct EXECUTE permission on trigger functions.

## 5. Application verification

### Registration

Source inspection found registration in
`src/app/login/page.tsx` through Supabase `signUp`.

Unit and integration execution:

- Not executed against hosted disposable Supabase Auth.
- Duplicate-email and duplicate-username integration assertions exist but were
  skipped because credentials are absent.

### Username login

Source inspection found username resolution through the server-only admin client,
then Supabase password login.

Database username normalization passed:

- A concurrent claim of `  Final_Race  ` stored `final_race`.
- The same normalized username could only be claimed once.
- The losing concurrent claim returned `SHIPCHECK_USERNAME_TAKEN`.

The HTTP username-login route was not executed without Supabase credentials.

### Email login

Source inspection found normal Supabase email/password login.

No hosted disposable Auth execution was available.

### Password reset

Source inspection found `resetPasswordForEmail` and `updateUser`.

No hosted disposable Auth reset-link or recovery-session execution was available.

### Username normalization

Passed at the PostgreSQL level.

The normalization trigger stores lowercase, trimmed usernames and rejects the
existing format constraint violation.

### Rate limiting

The latest route supplies:

- Current username key.
- Current IP key.
- Optional previous username key.
- Optional previous IP key.
- Username limit 5.
- IP limit 10.
- 60-second window.

Direct SQL concurrency:

- Six concurrent calls against one pair of keys produced five `true` results
  and one `false` result.
- Cleanup concurrent calls deleted one expired bucket once and preserved the
  active bucket.

Missing or short HMAC secrets throw explicitly in application code.

### Share report creation

Source inspection found authenticated ownership verification followed by a random
24-byte base64url token and seven-day expiration.

The HTTP route was not executed.

Migration and direct SQL evidence confirmed the latest application stores
`token_hash` and also sets `token` to the hash for new rows.

### Share report retrieval

Direct SQL:

- Valid hash lookup: passed.
- Invalid lookup: passed.
- Expired lookup: passed.
- Revoked lookup: passed.

Anonymous and authenticated direct table probes returned zero rows.

### Share revocation

Direct SQL:

- Owner revocation: passed.
- Cross-user revocation: passed.
- Revoked lookup: failed as expected.

HTTP revocation was not executed.

### Cross-user authorization

Direct SQL and source inspection:

- Shares are checked against `scans.user_id`.
- Cross-user revocation is denied.
- Anonymous/authenticated direct report-table access is denied.

No hosted HTTP authorization test was executed.

### Background cleanup

Worker source inspection found:

- Database cleanup starts when `lastDatabaseCleanup` is initially zero.
- Cleanup runs again approximately every 24 hours.
- Workspace cleanup runs every 60 seconds.
- Cleanup failures remain inside the worker polling loop and retry after 5 seconds.
- Worker restart resets the timer and runs cleanup immediately.
- SQL cleanup is idempotent and only removes expired buckets.

Concurrent cleanup SQL calls passed.

## 6. Disposable integration testing status

Integration credentials were checked by variable-name presence only:

| Variable | Set |
|---|---:|
| `RUN_SUPABASE_INTEGRATION` | No |
| `SUPABASE_TEST_URL` | No |
| `SUPABASE_TEST_ANON_KEY` | No |
| `SUPABASE_TEST_SERVICE_ROLE_KEY` | No |

No secret values were printed.

The integration suite exists at
`tests/integration/supabase-auth.integration.test.ts` and requires migrations
001-007.

It was skipped, not passed:

- 17 test files passed.
- 1 test file skipped.
- 89 tests passed.
- 3 Supabase integration tests skipped.

## 7. Regression checks

| Command | Result |
|---|---|
| `npm test` | 89 passed, 3 skipped |
| `npx tsc --noEmit` | Passed |
| `npm run lint` | Passed with 0 errors and 4 existing unused-directive warnings |
| `npm run build` | Passed |

Build warnings or failures:

- Next.js build completed successfully.
- No TypeScript build failure.
- No ESLint error.

## 8. Security findings

### FINAL-1: Hosted integration verification unavailable

**Classification:** HIGH

Supabase Auth, trigger, RLS, and HTTP behavior has not been executed against a
disposable hosted project.

Exploitation scenario:

A migration or RPC could succeed in disposable PostgreSQL yet fail in Supabase due
to role, trigger, Auth, or REST behavior differences.

Required resolution:

Run the integration suite against a disposable Supabase project with migration
001-007 applied and real disposable credentials.

### FINAL-2: Deployment proxy trust remains operationally unverified

**Classification:** MEDIUM

The application explicitly selects `vercel`, `cloudflare`, `fly`, or
`forwarded`, but the deployed proxy path and header stripping behavior are not
verified.

Exploitation scenario:

If a client-controlled forwarding header is accepted instead of the platform
verified address, IP rate-limit buckets can be rotated.

Required resolution:

Verify edge and proxy configuration and set the matching
`SHIPCHECK_TRUSTED_PROXY` value. Use `forwarded` only if a trusted proxy
overwrites `X-Forwarded-For`.

### FINAL-3: HMAC and share secrets require deployment provisioning

**Classification:** MEDIUM

The code requires server-only HMAC secrets and rejects missing or short values,
but staging configuration has not been demonstrated.

Required resolution:

Provision separate high-entropy values for:

- `SHIPCHECK_RATE_LIMIT_HMAC_SECRET`
- `SHIPCHECK_SHARE_TOKEN_SECRET`

Use `SHIPCHECK_RATE_LIMIT_HMAC_SECRET_PREVIOUS` only for bounded overlap during
rate-limit-key rotation.

### FINAL-4: Legacy raw share tokens remain fallback-compatible

**Classification:** LOW

Migration 007 preserves legacy rows through raw-token fallback and backfill
behavior. New rows use hashes.

Required resolution:

Complete a staged migration verification and confirm legacy links are migrated
or intentionally revoked before removing raw-token fallback.

### FINAL-5: Phase 2 audit report contains stale statements

**Classification:** LOW / INFORMATIONAL

Differences identified:

- The Phase 2 report scope and executive section mention migrations 001-006,
  while later addenda mention migration 007.
- The Phase 2 report's migration list ends at 006 in the migration execution
  section.
- Older sections still state that missing HMAC secrets fall back to unsalted
  SHA-256, although current code rejects missing or weak secrets.
- Older sections still describe P2-1/P2-2/P2-3 as unresolved even after the
  follow-up addendum marks them fixed.
- The Phase 2 report migration and test counts do not reconcile consistently
  with migration 007 and 89 unit-test state.

Required resolution:

Treat this final report as the reconciliation authority. Update or supersede
the Phase 2 report before release-document archival.

## 9. Differences from previous audit reports

`docs/security-phase-2-audit.md` is the only previous audit report found.

Reconciled changes:

- Migration 007 is current and was not present in the original Phase 2 migration
  execution list.
- Migration 007 executed successfully in the final disposable run.
- HMAC fallback behavior is now fail-fast rather than SHA-256 fallback.
- Proxy trust is now explicit instead of accepting several headers
  independently.
- New share rows use hash values rather than retaining a raw bearer token.
- Unit-test count changed from 88 to 89 after the security-helper test update.
- Supabase integration credentials and three skipped tests remain unchanged.

No previous audit claimed hosted integration passed. The Phase 2 report still
contains stale unresolved statements and is not fully internally reconciled.

## 10. Remaining deployment requirements

Before staging:

1. Provision a disposable Supabase project.
2. Apply migrations 001-007.
3. Set disposable test credentials outside `.env.local`.
4. Run `npm test` with integration enabled.
5. Verify real registration, duplicate email/username, login, recovery, and
   session behavior.
6. Verify real anon/authenticated RLS and service-role RPC behavior.
7. Configure and verify `SHIPCHECK_TRUSTED_PROXY`.
8. Provision HMAC secrets of at least 32 characters.
9. Verify share creation, retrieval, expiration, revocation, and cross-user denial.
10. Verify worker cleanup against the disposable database.

Before production:

- Complete a staged release with real proxy and secret configuration.
- Preserve integration evidence.
- Update or supersede stale audit documentation.
- Confirm legacy share-token migration strategy.

## 11. Evidence and reproducible commands

Disposable migration setup:

```powershell
docker run --name shipcheck-final-audit `
  -e POSTGRES_PASSWORD=finalaudit `
  -e POSTGRES_DB=shipcheck_final `
  -d postgres:17-alpine
```

Sequential migrations:

```powershell
Get-ChildItem migrations -Filter '*.sql' |
  Sort-Object Name |
  ForEach-Object {
    docker exec shipcheck-final-audit psql `
      -U postgres -d shipcheck_final -v ON_ERROR_STOP=1 `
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

Integration command, to be run only with disposable credentials:

```powershell
$env:RUN_SUPABASE_INTEGRATION="1"
$env:SUPABASE_TEST_URL="https://DISPOSABLE_PROJECT.supabase.co"
$env:SUPABASE_TEST_ANON_KEY="DISPOSABLE_ANON_KEY"
$env:SUPABASE_TEST_SERVICE_ROLE_KEY="DISPOSABLE_SERVICE_ROLE_KEY"
npm test
```

Never use live project credentials.

## 12. Final production readiness verdict

This final-stage task uses the requested release-gate label.

**NOT READY FOR STAGING**

The repository passes local build, unit, migration, SQL authorization, and
concurrency checks. It does not pass the hosted-disposable-Supabase integration
gate, real proxy/secret configuration gate, or HTTP Auth/share-report regression
gate.
