# Hosted Supabase Integration Verification Report

Audit date: 2026-12-25

Status: PREPARATION COMPLETE; HOSTED EXECUTION NOT STARTED

No live production Supabase project was accessed.
No secret value was printed or recorded.
No application implementation or migration was changed.

## 1. Verification objective

Execute the missing hosted disposable-Supabase checks for migrations 001-007,
authentication, RLS, shared reports, rate limiting, cleanup, and service-role RPC
permissions.

## 2. Credential gate

The following environment variables are absent from the current session:

| Variable | Currently set |
|---|---|
| `RUN_SUPABASE_INTEGRATION` | No |
| `SUPABASE_TEST_URL` | No |
| `SUPABASE_TEST_ANON_KEY` | No |
| `SUPABASE_TEST_SERVICE_ROLE_KEY` | No |

Hosted execution is blocked until the user explicitly confirms that these
variables have been configured for a newly created disposable Supabase project.
Do not place test credentials in `.env.local`, source control, chat, or reports.

An execution attempt on 2026-12-25 confirmed that the variables are absent
from the actual agent process. The Vitest suite therefore skipped 1 file and
3 tests. This is an environment limitation, not a hosted integration pass.

A second environment check after the user confirmed configuration was also
performed. All four variables remained absent from the agent process, so no
hosted API call was made.

## 3. Disposable project preparation instructions

### 3.1 Create the project

1. Sign in to a Supabase account that is distinct from any production project.
2. Create a completely new project.
3. Name it clearly, for example `shipcheck-disposable-verification`.
4. Use a new database password and do not reuse a production database password.
5. Record the project URL and keys only in the local terminal session.
6. Before continuing, verify manually that this is a disposable project and not
   a project already used for ShipCheck production or staging.

Do not inspect or export production tables.

### 3.2 Configure Auth

For the disposable project only:

- Enable Email/password authentication.
- Disable Confirm email so registration returns a session.
- Set the minimum password policy to at least 8 characters with uppercase,
  lowercase, and number requirements.
- Set Site URL to `http://localhost:3000`.
- Add `http://localhost:3000/auth/callback` to redirect URLs.
- Set recovery redirect testing to
  `http://localhost:3000/auth/callback?next=/auth/reset-password`.
- Use the built-in mail service only for an inbox available to the tester, or
  configure disposable SMTP.

### 3.3 Apply migrations

Open the Supabase SQL Editor and execute these files, in exact order, separately
or as ordered statements:

1. `migrations/001_init.sql`
2. `migrations/002_auth_hardening.sql`
3. `migrations/003_background_jobs.sql`
4. `migrations/004_usernames.sql`
5. `migrations/005_auth_remediation.sql`
6. `migrations/006_security_hardening.sql`
7. `migrations/007_share_and_hmac_hardening.sql`

Do not execute migrations against the project after using any production URL.
Stop immediately if SQL Editor reports an error.

### 3.4 Configure local variables safely

Set variables only in the current PowerShell process:

```powershell
$env:RUN_SUPABASE_INTEGRATION = "1"
$env:SUPABASE_TEST_URL = "https://DISPOSABLE_PROJECT_REF.supabase.co"
$env:SUPABASE_TEST_ANON_KEY = "DISPOSABLE_ANON_OR_PUBLISHABLE_KEY"
$env:SUPABASE_TEST_SERVICE_ROLE_KEY = "DISPOSABLE_SERVICE_ROLE_KEY"
```

Do not paste values into this repository or a committed script.
Do not add `SUPABASE_TEST_*` variables to `.env.local`.
Do not use `NEXT_PUBLIC_SUPABASE_*` for the service-role key.

If HTTP application routes are tested later, configure these server-only values
only in a separate disposable shell or disposable local environment:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `NEXT_PUBLIC_APP_URL`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SHIPCHECK_RATE_LIMIT_HMAC_SECRET`
- `SHIPCHECK_SHARE_TOKEN_SECRET`
- `SHIPCHECK_RATE_LIMIT_HMAC_SECRET_PREVIOUS`
- `SHIPCHECK_TRUSTED_PROXY`
- `SHIPCHECK_TRUST_FORWARDED_FOR`

Never expose `SUPABASE_SERVICE_ROLE_KEY`, test service-role keys, or HMAC secrets
through `NEXT_PUBLIC_*`.

## 4. Existing integration suite requirements

The suite is
`tests/integration/supabase-auth.integration.test.ts`.

It enables only when all of these are true:

- `RUN_SUPABASE_INTEGRATION=1`
- `SUPABASE_TEST_URL` is set
- `SUPABASE_TEST_ANON_KEY` is set
- `SUPABASE_TEST_SERVICE_ROLE_KEY` is set

The suite creates random test email and username values, then deletes the
created profile user in `afterAll` when it exists.

## 5. Test inventory

### Existing suite coverage

| Test | Expected behavior |
|---|---|
| Registration | Signup succeeds and returns a session under disposable Confirm-email-disabled settings |
| Duplicate email | Second signup for the existing email is rejected or represented without active identities |
| Duplicate username | Signup for an already claimed username fails or is rejected |
| Email login | Existing email/password credentials return a session |
| Profile RLS | Anonymous profile read cannot return the test user's email |
| Atomic rate limit | Six calls enforce a limit of five while key arguments and RPC signatures remain valid |
| Partial limit | One bucket can block while the other bucket remains below its limit |
| Password recovery request | Supabase accepts a reset-password request for the test email |

### Missing coverage to execute or add

| Test | Expected behavior |
|---|---|
| Username login valid | Normalized username resolves server-side and signs in successfully |
| Username login invalid | Invalid or nonexistent username returns a generic authentication failure |
| Email login invalid | Invalid password and nonexistent email fail consistently |
| Password reset completion | Recovery link establishes a valid session and `updateUser` changes the password |
| Session behavior | Session persists after reload and refresh logic restores or rejects correctly |
| Username normalization | Mixed case and surrounding whitespace claim/store normalized lowercase username |
| Concurrent username claims | Exactly one concurrent claimant succeeds |
| RLS cross-user scans | User cannot read or update another user's scan |
| RLS cross-user reports | User cannot read another user's report or revoke another user's share |
| Anonymous `shared_reports` REST | Anonymous REST SELECT cannot enumerate or fetch reports |
| Authenticated `shared_reports` REST | Authenticated REST SELECT cannot enumerate or fetch reports |
| Valid share lookup | Service-role RPC returns only the report associated with a valid unexpired token |
| Invalid share lookup | Invalid token returns no report |
| Expired share lookup | Expired token returns no report |
| Revoked share lookup | Revoked token returns no report |
| Share revocation | Owner revocation succeeds and cross-user revocation fails |
| Token hash storage | New rows store no raw bearer token and store a 64-character hash |
| Concurrent report retrieval/revoke | Retrieval cannot return a report after successful revocation |
| Concurrent rate-limit updates | Atomic RPC prevents bypass under simultaneous requests |
| Rate-limit cleanup | Expired bucket rows are deleted and active rows are retained |
| RPC privilege | Anon/authenticated cannot execute service-role-only report and limiter RPCs |

## 6. Execution plan

Only after credentials are explicitly configured:

```powershell
npm.cmd test -- tests/integration/supabase-auth.integration.test.ts
```

Then, if the existing suite is insufficient, execute additional disposable tests
by direct HTTP or SQL as appropriate. No implementation or migration edit is
authorized by this report.

Sanitized evidence rules:

- Never print URL credentials or key values.
- Replace project references and tokens with `[REDACTED]`.
- Record only status codes, result booleans, and sanitized error codes/messages.
- Never place the service-role key in a test assertion report.

## 7. Test matrix

| Test name | Expected behavior | Actual result | Status |
|---|---|---|---|
| Disposable project configuration | Migrations execute in a newly created project | Variables absent from agent process; suite skipped | NOT TESTED |
| Supabase Auth registration | Disposable signup succeeds | Suite skipped due missing credentials | NOT TESTED |
| Duplicate email registration | Duplicate email is denied or identity-safe | Suite skipped due missing credentials | NOT TESTED |
| Duplicate username registration | Duplicate username is denied | Suite skipped due missing credentials | NOT TESTED |
| Email login valid | Valid credentials return session | Suite skipped due missing credentials | NOT TESTED |
| Username login valid | Username resolves and valid password returns session | No hosted test executed | NOT TESTED |
| Invalid login | Invalid credentials remain generic and fail | No hosted test executed | NOT TESTED |
| Password recovery request | Recovery email/request acceptance succeeds | Suite skipped due missing credentials | NOT TESTED |
| Password recovery completion | Recovery session and password update succeed | No hosted test executed | NOT TESTED |
| Session persistence | Reload/refresh preserve or correctly restore session | No hosted test executed | NOT TESTED |
| Username normalization | Mixed case/whitespace stores normalized unique value | No hosted test executed | NOT TESTED |
| Concurrent username claims | Exactly one claim succeeds | No hosted test executed | NOT TESTED |
| Profile RLS | Anonymous user cannot read email | Suite skipped due missing credentials | NOT TESTED |
| Cross-user scan RLS | Other scan cannot be read or changed | No hosted test executed | NOT TESTED |
| Cross-user report RLS | Other report/share cannot be accessed or revoked | No hosted test executed | NOT TESTED |
| Anonymous shared-report REST | No report rows can be enumerated | No hosted test executed | NOT TESTED |
| Authenticated shared-report REST | No report rows can be enumerated | No hosted test executed | NOT TESTED |
| Valid share retrieval | Exact associated report is returned | No hosted test executed | NOT TESTED |
| Invalid share retrieval | No report is returned | No hosted test executed | NOT TESTED |
| Expired share retrieval | No report is returned | No hosted test executed | NOT TESTED |
| Revoked share retrieval | No report is returned | No hosted test executed | NOT TESTED |
| Share owner revoke | Owner can revoke own share | No hosted test executed | NOT TESTED |
| Share cross-user revoke | Other user cannot revoke share | No hosted test executed | NOT TESTED |
| Token hash storage | New row uses hash and no raw bearer token | No hosted test executed | NOT TESTED |
| Atomic rate limiting | Username/IP buckets are updated transactionally | Suite skipped due missing credentials | NOT TESTED |
| Concurrent rate limiting | Limit cannot be bypassed concurrently | No hosted test executed | NOT TESTED |
| Rate-limit cleanup | Expired rows deleted; active rows retained | No hosted test executed | NOT TESTED |
| RPC privilege enforcement | Anon/authenticated cannot execute protected RPCs | No hosted test executed | NOT TESTED |
| Service-role RPC access | Authorized service-role calls succeed | No hosted test executed | NOT TESTED |

## 8. Environment limitations

No disposable Supabase credentials are currently set.
The hosted Supabase integration suite cannot execute.
No hosted result is reported as PASS.

Current repository evidence does not replace hosted verification:

- PostgreSQL migration execution was previously demonstrated only with a
  Supabase-compatible local role/schema setup.
- Supabase Auth triggers, hosted RLS behavior, REST RPC routing, and mail delivery
  were not verified.

## 9. Sanitized error output

No hosted sanitized error exists because no hosted test was executed.

Potential results to record later:

- HTTP status code.
- Supabase error code.
- Sanitized message with project refs, URLs, emails, tokens, and keys removed.
- SQL state and function name only.

Executed suite output:

```text
Test Files: 1 skipped
Tests: 3 skipped
Reason: RUN_SUPABASE_INTEGRATION and disposable credential variables absent
```

## 10. Remaining security findings

No new implementation finding is asserted until hosted execution is complete.

Known unresolved verification risks:

1. Supabase hosted migration syntax and privilege behavior remain unverified.
2. Supabase Auth trigger behavior and profile creation remain unverified.
3. Confirm-email and recovery-link behavior remain unverified.
4. HTTP username/IP limiting remains unverified.
5. Hosted REST RLS and cross-user authorization remain unverified.
6. Hosted shared-report RPC and revocation behavior remain unverified.
7. Disposable project credentials may not have been provisioned.

## 11. Reconciliation with repository documentation

`docs/auth-integration-testing.md` currently instructs migrations 001-005,
but the integration suite and current migration set require migrations 001-007.
This documentation discrepancy must be reconciled before the integration run.

The existing integration suite does not cover:

- Username login.
- Password reset completion.
- Session reload behavior.
- Concurrent username claims.
- Hosted RLS cross-user scan/report access.
- Shared report creation/retrieval/expiration/revocation.
- Cleanup execution.
- Protected RPC privileges.

## 12. Final hosted-integration verdict

**NOT READY FOR STAGING**

Reason: disposable hosted-Supabase credentials are unavailable and no hosted
integration test executed. This verdict can change only after the disposable
project is explicitly configured and the required test results are recorded.
