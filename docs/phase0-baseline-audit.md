# ShipCheck Phase 0 Baseline Audit

Audit date: 2026-12-26

## Architecture

ShipCheck is a Next.js/TypeScript application split between Vercel-facing APIs,
Supabase Auth/PostgreSQL, and a Railway background worker. The worker clones
public GitHub repositories, runs deterministic AST rules, persists reports, and
executes AI explanation/patch jobs. The LLM is not part of rule detection.

## Baseline verification

- `npm test`: 135 passed, 5 integration tests skipped.
- `npx tsc --noEmit`: passed.
- `npm run lint`: 0 errors, 4 existing unused-directive warnings.
- `npm run build`: passed.
- `git diff --check`: passed.
- Migration 001-010 was previously executed in disposable PostgreSQL.
- Hosted disposable-Supabase integration tests were not executed.

## Working functionality

- Eight deterministic scanner rule implementations exist.
- Authentication supports email and username login.
- Supabase RLS is enabled for private scans, batches, and shared-report policy.
- The worker has bounded scan/process, traversal, and workspace cleanup helpers.
- Migration 010 adds owner-verified atomic report completion RPCs.
- AI output is JSON schema validated and fallback guidance is deterministic.
- Share reports use service-role server retrieval rather than public table enumeration.

## P0 findings

1. **Stale report writes**
   - `persistScan()` and `updateScan()` are still direct REST mutation helpers in
     the database module.
   - Worker scan/rescan paths must use migration 010 atomic RPCs and check false
     completion results.
   - Evidence: `src/lib/db.ts:31-55`, `worker/server.ts:75-103`.

2. **Hosted database behavior remains unverified**
   - Five integration tests are skipped; no hosted RLS/Auth/RPC behavior is
     proven by unit tests or local PostgreSQL.

## P1 findings

1. **Deferral lifecycle**
   - Migration 008 ownerless deferral overload remains pending removal.
   - No persistent due timestamp prevents busy reclaim loops.

2. **Report and worker atomicity**
   - RPC heartbeat can lag in-process `leaseValid` state.
   - Direct report persistence and job completion were not fully reconciled in
     existing worker branches.

3. **Workspace lifecycle**
   - Database/local lease consistency needs hosted and crash stress testing.
   - Session cleanup can retain stale workspaces if database release fails.

4. **API abuse controls**
   - Generic API routes lack comprehensive application-level rate limiting.

5. **AI provider limits**
   - Provider calls need explicit timeouts and response-byte limits.

## P2/P3 findings

- `rulesExecuted` should represent actually executed rules, not candidate rules.
- Batch item payloads use `z.array(z.unknown())` with weak schema validation.
- README migration wording may omit migration 009/010.
- Four ESLint warnings remain.
- Audit documentation includes overlapping phase reports and stale counts.

## Deployment blockers

- One-worker Railway replica is the explicit current constraint.
- Migration 010 and migration 009 must be applied in numeric order.
- Hosted Supabase credentials and migration execution are required.
- Railway shared-workspace/multi-replica support is not implemented.
- Hosted worker reclaim/report persistence stress tests are missing.

## Next implementation phases

1. P0 atomic report and stale-worker mutation remediation.
2. Authentication and cross-workspace isolation tests.
3. Scanner correctness and resource-limit hardening.
4. API/AI rate-limit and resilience hardening.
5. Production release verification with hosted disposable Supabase.
