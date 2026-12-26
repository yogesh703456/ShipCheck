# ShipCheck — Hosted Staging Verification Report

Verification date: 2026-12-26
Project path: `C:\Users\hp\Downloads\ShipCheck_Auth_Fixes\ShipCheck`
Related audit: [takeover-audit.md](takeover-audit.md)

## 1. Environments Used (and Not Available)

| Environment | Available | Notes |
|---|---|---|
| Fresh disposable `postgres:17-alpine` (Docker) | Yes | Clean migrations `001`–`012` with minimal `auth`/role stubs |
| Local Supabase Docker stack (`supabase_*_ShipCheck`) | Yes | Real `postgres:17.12.0.012`, `gotrue:v2.200.0`, `postgrest:v16.8`, `kong:2.8.1`, `mailpit:v1.31.3` on `127.0.0.1:54321`–`54324` |
| Local production Docker worker (`shipcheck-worker:staging`) | Yes | Built from root `Dockerfile` (`node:22.18-bookworm-slim`, `git 2.39.5`, `npm ci --omit=dev`) |
| Local production Next.js server (`next start`) | Yes | Next.js `16.5.3` on `http://localhost:3000` with ephemeral test-only HMAC secrets |
| **Hosted cloud Supabase** (`https://*.supabase.co`) | **No** | `RUN_SUPABASE_INTEGRATION`, `SUPABASE_TEST_*` absent from process |
| **Hosted Railway platform** | **No** | `RAILWAY_TOKEN`, `RAILWAY_PROJECT_ID` absent from process |
| **Live AI provider API key** | **No** | `ANTHROPIC_API_KEY` empty in `.env.local` |

No production credentials were accessed or printed. No secrets were written to disk or committed.

---

## 2. Phase B — Database, Auth, RLS & RPC Verification

| Check | Environment | Procedure | Actual Result | Status | Remaining Risk |
|---|---|---|---|---|---|
| Fresh migrations `001`–`012` | `postgres:17-alpine` | Applied all 12 SQL files in numeric order with `ON_ERROR_STOP=1` | Exit 0 on all 12 migrations (`FRESH 001-012 PASSED`) | PASS (local) | Hosted Supabase SQL Editor/CLI not run |
| Upgrade migrations `008`–`012` | Local Supabase Postgres 17.12 | Applied `008`–`011`, then `012` + `NOTIFY pgrst, 'reload schema'` | All 5 applied cleanly; existing dev rows preserved | PASS (local) | Hosted upgrade not run |
| RPC execution privileges | Local Supabase Postgres 17.12 | Queried `has_function_privilege` across all 29 `public` functions | `anon=f`, `auth=f`, `service_role=t` for all 28 server RPCs/triggers; `claim_shipcheck_username` is `anon=f, auth=t, service_role=t` | PASS (local) | Re-verify on hosted project |
| Ownerless `defer_shipcheck_job(uuid, integer)` removed | Local Supabase PostgREST | `admin.rpc("defer_shipcheck_job", { p_job_id, p_attempts: 1 })` | Rejected with `PGRST202` | PASS (local) | None |
| Protected RPCs blocked via HTTP (`anon` & `authenticated`) | Local Supabase PostgREST | Called 11 protected RPCs with anon key and User A JWT | `11/11` blocked for `anon`, `11/11` blocked for `authenticated` | PASS (local) | Re-verify on hosted project |
| Signup, username normalization, duplicate rejection | Local Supabase GoTrue | Signed up `  UPPER_NAME  `, duplicate normalized username, invalid login | Session issued; normalized stored; duplicate rejected; invalid login HTTP 400 | PASS (local) | Local GoTrue has `GOTRUE_PASSWORD_MIN_LENGTH=6` (weaker than documented 8+ complexity) |
| Concurrent `claim_shipcheck_username` race | Local Supabase PostgREST | Two users raced same username via `Promise.all` | `winners=1`, loser received `23505` | PASS (local) | None |
| Session refresh | Local Supabase GoTrue | `clientA.auth.refreshSession()` | Valid refreshed access token returned | PASS (local) | Hosted browser cookie reload not run |
| Password recovery email delivery & completion | Local Supabase GoTrue + Mailpit | `resetPasswordForEmail` → read email in Mailpit → `verifyOtp(recovery)` → `updateUser` → login checks | Email delivered, old password rejected, new password accepted | PASS (local) | Real SMTP/hosted redirect allow-list not verified (`GOTRUE_URI_ALLOW_LIST` locally only has `https://127.0.0.1:3000`) |
| Two-user RLS isolation (`scans`, `batches`) | Local Supabase PostgREST | User B SELECT/UPDATE on User A's rows; `anon` SELECT | 0 rows returned/updated for User B and `anon` | PASS (local) | Re-verify on hosted project |
| Direct PostgREST INSERT into own `scans`/`batches` | Local Supabase PostgREST | User A attempted direct INSERT into `public.scans` | **Initially FAIL (ALLOWED)** via `scans_insert_own`. After migration `012`: **error `42501`** | PASS (after fix) | None |
| Batch owner RPC (`persist_shipcheck_batch`) | Local Supabase PostgREST | A create, B update same ID, A update same ID | `A1=true, B=false, A2=true`; row unchanged by B | PASS (local) | None |
| Atomic `complete_scan_report` & duplicate rejection | Local Supabase PostgREST | Wrong owner, wrong user, valid owner, duplicate completion | `wOwner=false, wUser=false, ok=true, dup=false`; report unchanged | PASS (local) | None |
| Atomic `complete_rescan_report` | Local Supabase PostgREST | Wrong owner, wrong user, valid owner | `wrong=false, wrongUser=false, ok=true`; report updated | PASS (local) | None |
| Expired (unreclaimed) worker rejected by `heartbeat_shipcheck_job` | Local Supabase PostgREST | Backdated `heartbeat_at` 10 min, called `heartbeat_shipcheck_job` | **Initially FAIL (`returned=true`)**. After migration `012`: **`returned=false`** | PASS (after fix) | None |
| Reclaimed worker rejects all old-owner mutations | Local Supabase PostgREST | Expired heartbeat → reclaimed (`attempts=2`) → old owner called hb/progress/complete/fail | `oldHb=false, oldProg=false, oldDone=false, oldFail=false, newDone=true` | PASS (local) | None |
| Internal tables inaccessible (`profiles`, `scan_jobs`, `auth_rate_limits`, `scan_operation_locks`, `shipcheck_workspace_leases`) | Local Supabase PostgREST | `anon` & `authenticated` SELECT | 0 rows on all 5 tables | PASS (local) | Re-verify on hosted project |
| Shared reports RLS, hashed lookup, cross-user revoke denial, owner revoke | Local Supabase PostgREST | Direct SELECT, RPC lookup valid/invalid, B revoke, A revoke, post-revoke lookup | `anon=0, auth=0, valid=true, inv=null, revB=false, revA=true, after=null` | PASS (local) | None |
| Scan operation lock exclusivity & owner release | Local Supabase PostgREST | Acquire owner-1, acquire owner-2, release owner-2, release owner-1 | `lk1=true, lk2=false, relW=false, relOk=true` | PASS (local) | None |
| All 7 skipped integration tests (`supabase-auth` + `atomic-report`) | Local Supabase stack | `RUN_SUPABASE_INTEGRATION=1 ... npm test -- --no-file-parallelism ...` | **Initially 5/7** (cross-file queue race). After test cleanup + `--no-file-parallelism`: **7/7 PASS** (`2.49s`) | PASS (local) | Hosted execution pending credentials |
| **Hosted cloud Supabase** (migrations, Auth, SMTP, RLS, RPC) | Hosted Supabase | Not executed | Credentials absent | **UNVERIFIED** | Required before production release |

---

## 3. Phase C — Worker Container & Runtime Verification

| Check | Environment | Procedure | Actual Result | Status | Remaining Risk |
|---|---|---|---|---|---|
| Production Docker image build | Local Docker (`29.8.2`) | `docker build -t shipcheck-worker:staging ShipCheck` | Built cleanly (`node:22.18-bookworm-slim`, `git 2.39.5`, `npm ci --omit=dev`) | PASS | Railway builder cache/runtime not tested |
| `.env.local` excluded from image | Local Docker | `test ! -f /app/.env.local` | `ENV_LOCAL_EXCLUDED=PASS` | PASS | Ensure no secrets passed via build args |
| Single-worker replica guard | Local Docker | Started container with `SHIPCHECK_WORKER_REPLICAS=2` | Exited code `1` with single-replica error | PASS | Keep `SHIPCHECK_WORKER_REPLICAS=1` |
| Linux isolated scan & process-tree termination | Local Docker | Ran `scanDirectoryInProcess` on `demo/vulnerable-auth` (normal, 400ms timeout vs 10s sync block, 2 MiB stdout) | `LINUX_SCAN_OK=true (4 findings)`, `SCAN_TIMEOUT` killed cleanly, `SCAN_OUTPUT_LIMIT` killed cleanly | PASS | Re-verify under Railway container cgroup limits |
| Worker startup against Supabase | Local Docker → `host.docker.internal:54321` | `docker run -d ... shipcheck-worker:staging` | Logged `ShipCheck background worker started.` | PASS (local) | Railway private network untested |
| Crash (`SIGKILL`) and restart | Local Docker | `docker kill` then `docker start` | Restarted cleanly and reconnected | PASS (local) | Real Railway `ON_FAILURE` restart policy untested |
| `SIGTERM` graceful shutdown | Local Docker | `docker kill --signal=SIGTERM` after startup | `Running=false ExitCode=0`, logged `ShipCheck background worker stopped.` (fixed by changing `Dockerfile` `CMD` and `railway.json` `startCommand` to direct `node` exec) | PASS | None |
| Temp workspace cleanup | Local Docker | Scheduled `cleanupStaleWorkspaces()` on startup and 60s timer alongside `pruneExpired()` | Expired cross-owner workspaces are reclaimed automatically | PASS (local) | Keep `SHIPCHECK_WORKER_REPLICAS=1` |
| **Hosted Railway platform** (networking, restarts, alerts, volumes) | Hosted Railway | Not executed | Credentials/project absent | **UNVERIFIED** | Required before production release |

---

## 4. Phase D — End-to-End Application Verification

Executed against production `next start` (`http://localhost:3000`), local Supabase stack, and the live Dockerized Linux worker using `https://github.com/octocat/Hello-World` (note: `octocat/Hello-World` has 0 JS files, so `filesScanned=0, findings=0`).

| # | Flow | Actual Result | Status |
|---|---|---|---|
| 0 | `GET /api/health` | HTTP `200`, `database: "connected"` | PASS |
| 1 | User registration (A & B) | Both created via GoTrue with normalized usernames | PASS |
| 2 | Username login API + cookie session (`/api/me`) + invalid password | Invalid `401`, A `200`, B `200`, `/api/me` `200` | PASS |
| 3 | Repository submission (`POST /api/scan`) | HTTP `202`, `jobId` returned | PASS |
| 4–5 | Scan execution & report schema (Docker worker → atomic RPC) | `status: "complete"`, `rulesExpected: 8`, `filesScanned: 0` | PASS |
| 6 | Report retrieval (`GET /api/history`) | User A sees scan, User B does not | PASS |
| 7 | Rescan (`POST /api/rescan` → Docker worker) | `status: "complete"`, `sameScanId: true`, comparison present | PASS |
| 8–9 | AI explanation & remediation (`POST /api/explain`) | Skipped in live E2E (`0 findings` in `octocat/Hello-World`); no live LLM key configured | **UNVERIFIED (live)** |
| 10 | Report sharing: create, view, cross-user revoke deny, owner revoke | **Initially FAIL (`503 SyntaxError: Unexpected end of JSON input`)**. After `src/lib/db.ts` fix: `create=200, view=200, revB=false, revA=true, afterStatus=404` | PASS (after fix) |
| 11 | Unauthorized & cross-origin rejection | Unauth `401`, bad origin `403`, cross-user job poll `404`, cross-user rescan `404` | PASS |
| 12 | Cross-user isolation (`batches` & `history`) | `A_post=200`, `B_post=403` (fixed from `503`), `B_get=404`, `A_get=200`, history isolated | PASS |

**Important deployment note observed during E2E:** When `next start` ran with `NEXT_PUBLIC_APP_URL=http://localhost:3000`, requests sent with `Origin: http://127.0.0.1:3000` were blocked with HTTP `403` (`Cross-origin request blocked.`). This confirms CSRF origin protection works, and highlights that `NEXT_PUBLIC_APP_URL` must match the exact deployed origin at **build time**.

---

## 5. Phase E — Defects Found & Remediated

| Severity | Defect | Root Cause | Minimal Fix | Regression Coverage |
|---|---|---|---|---|
| **P1** | Share creation failed with HTTP `503` on every real PostgREST call | `request()` in [src/lib/db.ts](../src/lib/db.ts) called `response.json()` on PostgREST's empty `201 Created` body | Read `response.text()`, return `undefined` when empty, else `JSON.parse(text)` | Added test in [tests/lib/db-atomic.test.ts](../tests/lib/db-atomic.test.ts) + E2E `12/12 PASS` |
| **P1** | Expired (unreclaimed) worker could revive its own lease via `heartbeat_shipcheck_job` (and mutate via `progress`/`complete`/`fail`/`defer`) | Missing `heartbeat_at >= pg_catalog.now() - interval '5 minutes'` predicate in migration `009` | Added [migrations/012_job_freshness_and_rls_hardening.sql](../migrations/012_job_freshness_and_rls_hardening.sql) enforcing 5-min freshness on all 5 RPCs + `coalesce` dead-job expiry + raising exception on impossible post-write conflict in `complete_scan_report`/`complete_rescan_report` | Re-verified `29/29 PASS` + updated [tests/integration/atomic-report.integration.test.ts](../tests/integration/atomic-report.integration.test.ts) |
| **P2** | Authenticated users could directly INSERT/UPDATE own `scans`/`batches` via PostgREST, bypassing atomic RPCs | Legacy policies from `002_auth_hardening.sql` remained active; zero client code uses them | Dropped `scans_insert_own`, `scans_update_own`, `batches_insert_own`, `batches_update_own` in migration `012` (kept `SELECT` own policies) | Verified PostgREST INSERT rejected with `42501` |
| **P2** | Integration tests raced on shared `scan_jobs` queue and leaked test rows | Parallel execution + missing `afterAll` cleanup in both integration test files | Added `afterAll` cleanup and `.sequential` in both files; documented `--no-file-parallelism` | `7/7 PASS` against local Supabase stack |
| **P2** | Worker leaked `cloned.dir` if `saveSession` failed post-completion; shutdown didn't await `activeJobs` | Swallowed `.catch(() => {})` in [worker/server.ts](../worker/server.ts); loop exited before awaiting `activeJobs` | Cleanup `cloned.dir` on `saveSession` error; await `Promise.allSettled([...activeJobs])` on shutdown | Unit suite `146 passed`, `tsc` & `build` pass |
| **P3** | Cross-owner batch write returned HTTP `503` instead of `403` | Generic catch block in [src/app/api/batches/route.ts](../src/app/api/batches/route.ts) | Return `403` when error matches `another user` | Verified `B_post=403` in Phase D E2E |
| **P3** | Stale migration docs (`001`–`003`, `001`–`005`, `001`–`007`) | Docs not updated after migrations `008`–`012` | Updated `README.md`, `docs/deployment.md`, `docs/auth-integration-testing.md`, integration test header | Reviewed |
| **P2** | Chunked requests without `Content-Length` bypassed body limit check | `requireRequestBodyLimit()` only inspected header | Added streaming `readBoundedJson()` in [src/lib/auth.ts](../src/lib/auth.ts) and wired into all 7 mutation routes | Unit test (`413` on chunked oversized body) |
| **P2** | `SIGTERM` stopped at `npm` PID 1; stale workspaces not swept on timer | `CMD ["npm", "run", "worker:start"]`; `cleanupStaleWorkspaces()` unscheduled | Direct `node` exec in `Dockerfile` & `railway.json`; scheduled `cleanupStaleWorkspaces()` at startup & 60s timer in [worker/server.ts](../worker/server.ts) | Docker `SIGTERM` verified `ExitCode=0` |
| **P3** | R6–R8 missing rule-specific AI fallback guidance; 4 unused lint warnings; weak `check-env.mjs` | Incomplete fallback map; leftover `eslint-disable`; missing secret-length check | Added R6–R8 guidance in [src/ai/validator.ts](../src/ai/validator.ts); removed 4 unused directives; added secret/URL/replica checks in [scripts/check-env.mjs](../scripts/check-env.mjs) | `lint` 0 errors/0 warnings, unit tests, `check-env.mjs` |

---

## 6. Post-Fix Regression Gates

- `npm test`: **22 passed | 2 skipped (24 files); 149 passed | 7 skipped (156 tests)** (integration skipped without `RUN_SUPABASE_INTEGRATION=1`).
- Integration tests against local Supabase stack: **2 passed (2 files); 7 passed (7 tests)** in `2.49s`.
- Local Supabase comprehensive probe suite: **29/29 passed**.
- Phase D production E2E (`next start` + Dockerized worker + local Supabase): **12/12 passed**.
- Fresh migrations `001`–`012` on `postgres:17-alpine`: **passed**.
- `npx tsc --noEmit`: **passed** (0 errors).
- `npm run lint`: **passed** (0 errors, **0 warnings**).
- `npm run build`: **passed** (Next.js `16.5.3`, 23/23 static pages).
- `npm audit --omit=dev`: **0 vulnerabilities**.
- `scripts/check-env.mjs`: exits `1` when missing/weak, `0` when valid.
- Docker `SIGTERM` graceful shutdown: **`ExitCode=0`**, logged `ShipCheck background worker stopped.`.
- `git diff --check`: **passed** (LF/CRLF warnings only).
- Local DB cleanliness confirmed post-test: `scan_jobs=4, scans=4, batches=1, shared_reports=0, profiles=0`.

---

## 7. Remaining Work for Hosted Staging & Production

1. Provision a **disposable hosted Supabase staging project** and apply migrations **`001`–`012`** in numeric order.
2. Configure hosted Auth: minimum password length >= 8 with complexity, exact staging `Site URL`, exact `/auth/callback` redirect allow-list, and SMTP/inbox for password recovery verification.
3. Run outside `.env.local`:
   ```powershell
   $env:RUN_SUPABASE_INTEGRATION = "1"
   $env:SUPABASE_TEST_URL = "https://<STAGING_PROJECT>.supabase.co"
   $env:SUPABASE_TEST_ANON_KEY = "<STAGING_ANON_KEY>"
   $env:SUPABASE_TEST_SERVICE_ROLE_KEY = "<STAGING_SERVICE_ROLE_KEY>"
   npm.cmd test -- --no-file-parallelism tests/integration/supabase-auth.integration.test.ts tests/integration/atomic-report.integration.test.ts
   ```
4. Deploy the worker to **Railway staging** with `SHIPCHECK_WORKER_REPLICAS=1`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and optionally `AI_PROVIDER` + API key. Verify logs, heartbeat/reclaim, restart recovery, and outbound GitHub access.
5. Deploy the Next.js staging app with `NEXT_PUBLIC_APP_URL` set **before build** to the exact staging origin, plus `SHIPCHECK_RATE_LIMIT_HMAC_SECRET` and `SHIPCHECK_SHARE_TOKEN_SECRET` (each >= 32 random chars).
6. Run E2E against a small public repo containing intentional JS/TS findings so **live AI explanation + remediation + patch** are verified end-to-end.
7. Optionally schedule `cleanupStaleWorkspaces()` in `worker/server.ts`, switch `Dockerfile` `CMD` to direct `node` exec for clean `SIGTERM` propagation, add R6–R8 guidance to `src/ai/validator.ts`, and remove the 4 unused `eslint-disable` comments.

---

## 8. Final Verdict

**CONDITIONALLY READY** (for hosted staging verification; **NOT YET ready for production release**)

All reproducible P1/P2 defects discovered across local Supabase, Dockerized Linux worker, and production Next.js E2E verification have been fixed, regression-tested, and verified clean. Production release cannot be declared until hosted cloud Supabase, hosted Railway worker, and live AI explanation/remediation checks pass with real staging credentials. Keep `SHIPCHECK_WORKER_REPLICAS=1`.
