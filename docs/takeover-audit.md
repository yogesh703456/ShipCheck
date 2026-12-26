# ShipCheck — Takeover Audit

Audit date: 2026-12-26
Project path: `C:\Users\hp\Downloads\ShipCheck_Auth_Fixes\ShipCheck`
Git branch: `main` (up to date with `origin/main`, dirty working tree)

## 1. Git Status & Uncommitted Work

The repository has **36 modified tracked files** and **21 untracked files/directories** (all changes from the prior agent remain uncommitted in the working tree):

- Modified: `Dockerfile`, `README.md`, `docs/deployment.md`, `docs/implementation-notes.md`, `package.json`, `package-lock.json`, `src/ai/{client,patch,validator}.ts`, `src/app/api/{auth/username-login,batches,explain,patch,reports/share,rescan,scan}/route.ts`, `src/app/scan/page.tsx`, `src/lib/{auth,db}.ts`, `src/scanner/{process?,scanner,session}.ts`, `src/scanner/repo/{clone,walk}.ts`, `src/scanner/rules/{r3-jwt,r6-sql-injection,r7-path-traversal,r8-ssrf}.ts`, `src/types/reports.ts`, `tests/...`, `worker/server.ts`.
- Untracked: `SHIPCHECK_PRODUCTION_READINESS_REPORT.md`, 8 report files in `docs/`, `migrations/008`–`011`, `src/scanner/process.ts`, `worker/scan-process.ts`, new tests (`tests/ai/client.test.ts`, `tests/integration/atomic-report.integration.test.ts`, `tests/lib/`, `tests/scanner/{clone-size,session,walk}.test.ts`).

Diff summary: `36 files changed, 2233 insertions(+), 785 deletions(-)`.
Note: `phase0-baseline-audit.md` does not exist at repo root; it is located at [docs/phase0-baseline-audit.md](phase0-baseline-audit.md).

## 2. Independent Verification of Local Quality Gates

| Check | Reported | Independently Observed | Status |
|---|---|---|---|
| `git diff --check` | Passed | Exit 0 (LF/CRLF warnings only) | CONFIRMED |
| `npm test` | 145 passed, 7 skipped | 22 passed / 2 skipped files; **145 passed, 7 skipped (152 total)** | CONFIRMED |
| `npx tsc --noEmit` | Passed | Exit 0, no errors | CONFIRMED |
| `npm run lint` | 0 errors, 4 warnings | Exit 0; 0 errors, 4 unused `eslint-disable` warnings (`src/app/auth/reset-password/page.tsx:22,24,27`, `src/app/login/page.tsx:40`) | CONFIRMED |
| `npm run build` | Passed (Next.js 16.5.3) | Exit 0, compiled & generated 23/23 static pages on Next.js 16.5.3 (Turbopack) | CONFIRMED |
| `npm audit --omit=dev` | 0 vulnerabilities | Exit 0, `found 0 vulnerabilities` | CONFIRMED |
| `simple-git` removed | Removed | Not present in `package.json` or `package-lock.json` | CONFIRMED |
| Package versions | Next 16.5.3, Zod 4.6.7, Sharp 0.35.6 | `next: "16.5.3"`, `zod: "4.6.7"`, `sharp: "0.35.6"`, `eslint-config-next: "16.5.3"`, `vitest: "^4.1.11"`, `engines.node: ">=22.18.0"` | CONFIRMED |

## 3. Confirmed Completed Work (Code Inspection)

- **Migrations 001–011 present in numeric order** under `migrations/`:
  - `001_init.sql` through `007_share_and_hmac_hardening.sql` (base schema, RLS, job queue, profiles/usernames, rate limits, share hashing).
  - `008_operation_and_workspace_leases.sql` (`scan_operation_locks`, `shipcheck_workspace_leases`, lease RPCs).
  - `009_phase1_claim_and_workspace_fix.sql` (`claim_owner_id`, owner-guarded job RPCs, `reclaim_expired_shipcheck_workspace`).
  - `010_atomic_report_persistence.sql` (drops ownerless `defer_shipcheck_job(uuid, integer)`, adds `complete_scan_report` and `complete_rescan_report`).
  - `011_batch_owner_rpc.sql` (`persist_shipcheck_batch` with owner guard, `service_role` only).
- **Direct worker scan/rescan REST mutations removed**: [src/lib/db.ts](../src/lib/db.ts) uses `rpc/complete_scan_report`, `rpc/complete_rescan_report`, and `rpc/persist_shipcheck_batch`.
- **Single-worker restriction enforced**: [worker/server.ts](../worker/server.ts) rejects startup unless `SHIPCHECK_WORKER_REPLICAS` is unset (defaults to `1`) or integer `1`.
- **Deterministic scanner rules R1–R8**: [src/scanner/rules/index.ts](../src/scanner/rules/index.ts) registers all 8 rules (`r1`–`r8`). AI layer ([src/ai/client.ts](../src/ai/client.ts)) is strictly excluded from vulnerability detection.
- **Scanner bounds & isolation**: [src/scanner/repo/walk.ts](../src/scanner/repo/walk.ts) uses `fs.opendir()` with per-directory, entry, depth, file count, and byte limits; [src/scanner/repo/clone.ts](../src/scanner/repo/clone.ts) uses bounded `dirSize()`; [src/scanner/process.ts](../src/scanner/process.ts) enforces stdout (1 MiB), stderr (256 KiB), and process-tree timeout termination.
- **AI hardening**: [src/ai/client.ts](../src/ai/client.ts) enforces 30s `AbortController` timeout and 128 KiB streaming response cap; [src/ai/validator.ts](../src/ai/validator.ts) enforces 128 KiB raw cap and Zod field-length limits.
- **API route guards**: `requireSameOrigin` and `requireRequestBodyLimit` are applied to mutation routes (`username-login`, `batches`, `explain`, `patch`, `reports/share`, `rescan`, `scan`). `getJob` and `getScan` filter by `user_id` (or `user_id=is.null` for guest jobs).
- **Deployment files**: `Dockerfile` (`node:22.18-bookworm-slim`, installs `git` + `ca-certificates`, `npm ci --omit=dev`, `CMD ["npm", "run", "worker:start"]`), `railway.json` (`DOCKERFILE` builder, `ON_FAILURE` restart policy, max 10 retries). `.dockerignore` excludes `.env`, `.env.*` (except `.env.example`), `.git`, `node_modules`, `.next`, `.shipcheck-cache`.

## 4. Environment & Infrastructure Findings

- **Hosted credentials absent** in current process: `RUN_SUPABASE_INTEGRATION`, `SUPABASE_TEST_URL`, `SUPABASE_TEST_ANON_KEY`, `SUPABASE_TEST_SERVICE_ROLE_KEY`, `RAILWAY_TOKEN`, `RAILWAY_PROJECT_ID`, `SHIPCHECK_WORKER_REPLICAS` are all unset.
- **CLIs**: `node`, `npm`, and `docker` (`29.8.2`) are available; `psql`, `supabase`, and `railway` CLIs are missing.
- **Local Supabase Docker stack IS running**: `supabase_*_ShipCheck` containers (`postgres:17.12.0.012` on `:54322`, `gotrue:v2.200.0`, `postgrest:v16.8`, `kong:2.8.1` on `:54321`, `mailpit:v1.31.3` on `:54324`, `studio` on `:54323`).
  - **Local DB state**: `supabase_db_ShipCheck` currently has migrations **001–007** applied (6 tables, 14 functions). Migrations **008–011 are NOT yet applied** to this local instance.
  - Row counts: `auth.users=1`, `profiles=0`, `scans=4`, `batches=1`, `shared_reports=0`, `scan_jobs=4`, `auth_rate_limits=0`.
- **`.env.local` check (values not printed)**:
  - Points strictly to `http://127.0.0.1:54321` (local Supabase) and `http://localhost:3000`.
  - **Missing required secrets**: `SHIPCHECK_RATE_LIMIT_HMAC_SECRET` and `SHIPCHECK_SHARE_TOKEN_SECRET` are absent from `.env.local` (`npm run check:env` would fail; username-login and share APIs will throw without them).
  - `ANTHROPIC_API_KEY` is empty (deterministic fallback mode).

## 5. Defects, Gaps & Regressions Identified in Code Inspection

### Security / Correctness (to verify / reproduce in Phase B–D)

1. **Stale-worker heartbeat / job-mutation freshness gap (P1 candidate)** — [migrations/009_phase1_claim_and_workspace_fix.sql](../migrations/009_phase1_claim_and_workspace_fix.sql):
   - `heartbeat_shipcheck_job`, `progress_shipcheck_job`, `complete_shipcheck_job`, `fail_shipcheck_job`, and `defer_shipcheck_job` do NOT check `heartbeat_at >= pg_catalog.now() - interval '5 minutes'`. If a worker's heartbeat expires (>5 min) before another worker reclaims the row, the stale worker can revive its heartbeat or mutate/complete an expired explain/patch job. (`complete_scan_report` and `complete_rescan_report` in migration `010` DO enforce the 5-minute check.)
2. **Non-raising post-write check in migration 010 (P2 defense-in-depth)** — [migrations/010_atomic_report_persistence.sql](../migrations/010_atomic_report_persistence.sql#L108-L110):
   - Both `complete_scan_report` and `complete_rescan_report` write to `public.scans` before updating `public.scan_jobs`, and `return false` (rather than `raise exception`) if the `scan_jobs` update affects 0 rows. Because `SELECT ... FOR UPDATE` locks `v_job`, this branch is unreachable under normal locking, but returning `false` after modifying `public.scans` would not roll back the `scans` write if it ever fired.
3. **Stale-retry expiry NULL-heartbeat edge case (P2)** — [migrations/009_phase1_claim_and_workspace_fix.sql](../migrations/009_phase1_claim_and_workspace_fix.sql#L27):
   - The dead-job sweep uses `heartbeat_at < now() - interval '5 minutes'`, whereas reclaim on line 37 uses `coalesce(heartbeat_at, locked_at, updated_at)`.
4. **Direct `authenticated` INSERT/UPDATE RLS policies on `scans` and `batches` (P2 architectural check)** — [migrations/002_auth_hardening.sql](../migrations/002_auth_hardening.sql#L25-L45):
   - Authenticated users have `scans_insert_own`, `scans_update_own`, `batches_insert_own`, `batches_update_own` policies. Combined with the public anon key and their own JWT, a user could directly write rows to their own `scans`/`batches` via PostgREST, bypassing `complete_scan_report` / `persist_shipcheck_batch`. (Cross-user access is still blocked by `user_id = auth.uid()`.)
5. **Leaked temp workspace if `saveSession` fails after atomic scan completion (P2)** — [worker/server.ts](../worker/server.ts#L88):
   - `.catch(() => {})` swallows `saveSession` errors without removing `cloned.dir`. If `acquireWorkspaceLease` did not write `.shipcheck-lease.json`, `cleanupStaleWorkspaces()` skips the directory forever.
6. **Worker graceful shutdown does not await in-flight jobs (P2)** — [worker/server.ts](../worker/server.ts#L218-L247):
   - On `SIGTERM`/`SIGINT`, `startWorker()` exits the polling loop and logs `"ShipCheck background worker stopped."` without awaiting `activeJobs`.
7. **`requireRequestBodyLimit` relies only on `Content-Length` (P2)** — [src/lib/auth.ts](../src/lib/auth.ts#L50-L61):
   - Chunked requests without a `Content-Length` header bypass the pre-parse size check.
8. **`batches` route maps cross-owner error to HTTP 503 (P3)** — [src/app/api/batches/route.ts](../src/app/api/batches/route.ts#L16):
   - `persistBatch` throws `"Batch belongs to another user."`, which the route catches and returns as `503` instead of `403`/`409`. Also `items` uses `z.array(z.unknown()).max(300)`.
9. **Deterministic AI fallback omits rule-specific guidance for R6–R8 (P3)** — [src/ai/validator.ts](../src/ai/validator.ts#L41-L47):
   - `remediationByRule` covers R1–R5 only; R6–R8 fall through to the generic message.

### Documentation Drift

- [README.md](../README.md#L199-L200) still references migrations `001`–`003` (line 32 correctly references `011`).
- [docs/deployment.md](../docs/deployment.md#L102) says "Run the three migrations in Supabase" (lines 40–50 correctly list `001`–`011`).
- [docs/auth-integration-testing.md](auth-integration-testing.md#L3) says migrations `001`–`005`.
- [tests/integration/supabase-auth.integration.test.ts](../tests/integration/supabase-auth.integration.test.ts#L6) comment says migrations `001`–`007`, though the file calls `progress_shipcheck_job` (`009`) and `complete_scan_report` (`010`).

### Integration Test Observations

The 7 skipped integration tests are:
- 5 tests in `tests/integration/supabase-auth.integration.test.ts` (registration/duplicate email/duplicate username/email login, profile RLS + atomic rate limit, password recovery request, stale/current job mutation owners, atomic report completion).
- 2 tests in `tests/integration/atomic-report.integration.test.ts` (wrong owner + duplicate completion, expired claim owner).

Neither file cleans up inserted `scan_jobs` / `scans` rows in `afterAll`, and neither covers username login HTTP route, password reset completion, session persistence, cross-user scan/batch/share RLS, share revocation, `complete_rescan_report`, or `anon`/`authenticated` RPC privilege denial.

## 6. Unverified Claims & Immediate Blockers

1. **Hosted cloud Supabase** (migrations 001–011, Auth/SMTP recovery, hosted RLS, PostgREST RPC privileges): **UNVERIFIED** — no hosted staging credentials in environment.
2. **Hosted Railway worker** (private networking, real Railway restart/reclaim, platform volume behavior, monitoring): **UNVERIFIED** — no Railway credentials/project in environment.
3. **Production Linux container execution** (Dockerfile build, worker startup, Linux `process.kill(-pid, 'SIGKILL')`, SIGTERM behavior): **PENDING** — can be verified locally with Docker in Phase C.
4. **Local Supabase stack verification** (real GoTrue + PostgREST + Kong + Mailpit + Postgres 17.12): **PENDING** — requires applying migrations `008`–`011` and running all 7 integration tests + expanded probes in Phase B.
5. **Single-worker restriction**: Must remain `SHIPCHECK_WORKER_REPLICAS=1`.
