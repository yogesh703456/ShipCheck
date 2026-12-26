# ShipCheck Production Readiness Report

Audit date: 2026-12-26

## 1. Executive summary

ShipCheck has a functional Next.js application, Supabase/PostgreSQL
architecture, deterministic scanner, background worker, AI explanation layer,
and owner-guarded report completion. The repository now passes local unit,
scanner, TypeScript, lint, build, dependency audit, and disposable migration
quality gates.

Production readiness is not declared. Hosted Supabase/RLS/Auth, real Railway
worker/reclaim behavior, and multi-service infrastructure remain UNVERIFIED.

## 2. Architecture overview

- Next.js UI/API routes.
- Supabase Auth and PostgreSQL.
- Supabase service-role access only in server code.
- Railway single-worker queue with process-local workspaces.
- Child-process scanner timeout.
- Deterministic R1-R8 rules with AI explanations only.
- Public share token retrieval through service-role RPC.

## 3. Baseline and completed findings

### P0/P1 report integrity

Fixed:

- Atomic scan report and job completion RPCs.
- Atomic rescan report and job completion RPCs.
- Claim-owner-guarded heartbeat, progress, complete, fail, and deferral.
- Direct worker scan/rescan report REST writes removed.
- Ownerless deferral overload removed.
- Migration 010 passed disposable PostgreSQL execution.

### P1 workspace and batch isolation

Fixed:

- Cross-owner batch upsert prevented by migration 011 RPC.
- Batch same-owner update permitted.
- Existing owner/RLS isolation tested in disposable PostgreSQL.
- Local workspace and database lease registration share `WORKSPACE_OWNER_ID`.
- Active workspace release and expired reclamation are separated.

### P2 scanner and API hardening

Fixed:

- Repository traversal uses `fs.opendir()` and bounded per-directory batches.
- Clone-size validation is depth/directory/entry bounded.
- Child process has stdout/stderr limits and process-tree timeout.
- Request body limits added to mutation routes.
- Username-login and mutation routes use origin checks.
- AI providers have 30-second timeout and 128-KiB response limit.
- AI output has 128-KiB raw and field-length limits.

## 4. Tests executed

Actual results:

- `npm test`: 145 passed, 7 integration tests skipped.
- `npx tsc --noEmit`: passed after stale Next dev type cleanup.
- `npm run lint`: 0 errors, 4 existing unused-directive warnings.
- `npm run build`: passed on Next.js 16.5.3.
- `npm audit --omit=dev`: 0 vulnerabilities.
- `git diff --check`: passed.
- Migrations 001-011: passed in disposable PostgreSQL.

Atomic SQL probes:

- Wrong report owner: false.
- Current report owner: true.
- Duplicate completion: false.
- Expired ownership: false.
- Reclaimed ownership: false.
- Wrong rescan owner: false.
- Current rescan owner: true.
- Cross-owner batch create/update: owner B denied.
- Same-owner batch update: allowed.

## 5. Remaining risks

UNVERIFIED:

- Hosted Supabase migrations, RLS, Auth, RPC privileges and trigger behavior.
- Hosted password recovery, session persistence and username login.
- Real Railway worker reclaim/restart/report rollback behavior.
- Real Windows/Linux child-process termination in production containers.
- Real cross-replica filesystem behavior.

Known constraints:

- Railway is restricted to one worker replica.
- Sidecar leases are local; the database operation lock is the coordination
  authority for scan operations.
- Hosted credentials are not configured in this environment.
- Hosted integration tests remain skipped.

## 6. Deployment requirements

Before staging:

1. Create a disposable hosted Supabase project.
2. Apply migrations 001-011 in numeric order.
3. Configure a disposable test project for the integration suite.
4. Set server-only HMAC, Supabase, proxy, and AI secrets.
5. Set `SHIPCHECK_WORKER_REPLICAS=1`.
6. Build the Docker image and verify the worker entrypoint.
7. Run hosted integration and worker-reclaim tests.

Before production:

1. Complete hosted Auth/RLS/API/worker verification.
2. Confirm Railway private network and volume assumptions.
3. Configure monitoring, alerts and crash recovery.
4. Rotate all real credentials and verify no secret is committed.

## 7. Production readiness verdict

**NOT READY FOR PRODUCTION**

ShipCheck is locally complete and substantially hardened, but the hosted
Supabase, real Railway worker, and infrastructure evidence required for a
production authorization decision is unavailable.
