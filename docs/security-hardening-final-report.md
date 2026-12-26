# ShipCheck Security Hardening — Final Phase Report

Audit date: 2026-12-26

This report covers the bounded traversal, clone-size, workspace lease,
cross-process coordination, completeness, and production process follow-up
implemented after the earlier security-hardening phases.

No live Supabase project, live credentials, production data, commit, or push
was used.

## 1. Design decisions

### Railway replicas

Railway configuration has no shared-volume declaration. The repository's
deployment notes already require a single worker replica, and the worker now
enforces `SHIPCHECK_WORKER_REPLICAS=1`.

Database migration 008 adds cross-replica scan-operation leases so conflicting
jobs cannot run concurrently even if worker replicas are later enabled. The
current filesystem workspace model remains single-replica: separate Railway
replicas do not share ephemeral workspace directories.

Multiple replicas must not be enabled until a shared workspace/storage strategy
and cross-replica restore/cleanup design exist.

### Bounded directory enumeration

Repository walking and repository-size calculation now use `fs.opendir()`.
Node.js does not expose native readdir pagination. Each directory is read in
batches, bounded by `maxEntriesPerDirectory`, and only that batch is sorted
before processing.

Sorting is deterministic within each collected directory batch. It is not a
global repository ordering guarantee. An extra entry is read as an overflow
probe; if present, the directory-entry limit reason is recorded and traversal
stops.

### Workspace leases

Workspace leases use:

- A random workspace owner ID per worker process.
- The process PID for diagnostics.
- Acquisition, renewal, and expiration timestamps.
- A scan ID.
- A sidecar `.shipcheck-lease.json` for local lease visibility.

The database-backed `scan_operation_locks` table is authoritative for
cross-replica operation serialization. Sidecar leases are local stale-workspace
metadata and are not claimed as cross-replica filesystem coordination.

Deletion is fail-closed:

- Missing, malformed, or mismatched lease metadata prevents deletion.
- An unexpired lease prevents deletion.
- Expired ownership must be established before deletion.
- Renewal cannot extend a lease after the database or sidecar lease expires.

### Scan completeness

`filesSkipped` now means the number of supported/candidate source files excluded
from read, parse, and rule analysis. It counts:

- Oversized files.
- Aggregate-byte-budget exclusions.
- Stat/read failures.
- Parse failures.

Unreadable directories and traversal/depth/directory-entry limits are not file
counts and are represented through `incompleteReasons`.

Incomplete clone-size validation never returns a successful repository-size
result. It throws `REPO_SIZE_VALIDATION_INCOMPLETE` or a repository-size
truncation code.

### Production scanner process

The Docker worker installs runtime dependencies with `npm ci --omit=dev`.
`tsx` was moved from dev dependencies to runtime dependencies.

The child process entry is:

```text
WORKDIR /app
/app/worker/scan-process.ts
/app/src/scanner/*
node --import tsx /app/worker/scan-process.ts <rootDir> <repoUrl>
```

On Linux, the child is detached and its process group is killed on timeout.
On Windows, `taskkill /PID /T /F` terminates the process tree.

The parent also has a bounded fallback timeout independent of child stream close.
If shutdown cannot settle, it rejects with `SCAN_TIMEOUT_CLEANUP`.

## 2. Exact modified files

Modified:

- `Dockerfile`
- `docs/deployment.md`
- `docs/implementation-notes.md`
- `package.json`
- `package-lock.json`
- `src/lib/db.ts`
- `src/scanner/repo/clone.ts`
- `src/scanner/repo/walk.ts`
- `src/scanner/scanner.ts`
- `src/scanner/session.ts`
- `src/types/reports.ts`
- `worker/server.ts`
- Earlier security-hardening files from the previous implementation phase.

New:

- `migrations/008_operation_and_workspace_leases.sql`
- `src/scanner/process.ts`
- `worker/scan-process.ts`
- `tests/scanner/clone-size.test.ts`
- `tests/scanner/session.test.ts`
- `tests/scanner/walk.test.ts`
- `docs/security-hardening-final-report.md`

## 3. Migration 008

Migration 008 creates `public.scan_operation_locks` and service-role RPCs:

- `acquire_scan_operation_lock(text,text,integer)`
- `renew_scan_operation_lock(text,text,integer)`
- `release_scan_operation_lock(text,text)`

Disposable PostgreSQL execution of migrations 001-008 passed.

Database probe results:

- Concurrent second-owner acquisition: denied.
- Wrong-owner renewal: denied.
- Wrong-owner release: denied.
- Owner renewal: passed.
- Owner release: passed.

## 4. Tests added

Directory enumeration:

- Per-directory entry overflow truncation.
- Entry count and directory count limits.
- Maximum depth.
- Unsupported file handling.
- Symlink handling.

Repository size:

- Small complete repository.
- Deep repository marked incomplete.
- High-entry directory marked incomplete.
- Unreadable directory behavior.

Workspace leases:

- Acquire and renew.
- Cleanup denied before expiration.
- Cleanup allowed only after expiration.
- Missing lease metadata is never deleted.
- Cleanup racing renewal remains protected.
- Concurrent in-process scan operations serialize.
- Concurrent session restoration serializes.
- Multi-process ownership prevents a second process from acquiring the same
  unexpired workspace lease.

Production process:

- Synchronous block termination.
- Successful isolated child-process report launch.

Completeness:

- Oversized and parse-failed files contribute to `filesSkipped`.
- Structured incomplete reasons distinguish the categories.

## 5. Test results

- `npm test`: 127 passed, 3 hosted Supabase integration tests skipped.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed.
- `git diff --check`: passed.
- Disposable migrations 001-008: passed.
- Database lock owner acquisition/renewal/release: passed.

## 6. Remaining limitations

- Hosted Supabase integration credentials remain unavailable.
- The worker is constrained to exactly one Railway replica.
- Sidecar workspace leases are local metadata, not shared cross-replica leases.
- Database leases coordinate scan operations but do not share cloned workspace
  files across replicas.
- A crashed worker can leave a sidecar workspace until lease expiration.
- Cleanup uses fail-closed lease metadata and will not reclaim uncertain workspaces.
- Windows symlink creation may require elevated/developer permissions.
- The process implementation depends on `tsx` as a runtime dependency.
- The process fallback timeout is bounded, but stream closure can still delay
  normal close handling until the fallback timer rejects.

## 7. Deployment requirements

Set in Railway:

```text
SHIPCHECK_WORKER_REPLICAS=1
```

Apply migration 008 before deploying workers.

The Docker runtime must include:

- Node.js 22.18 or newer.
- Git.
- `tsx` runtime dependency.
- `/app/worker/scan-process.ts`.
- `/app/src/scanner/**`.

Use exactly one worker replica without a shared volume. Do not scale replicas
until database-backed scan locks and a shared or replicated workspace lifecycle
are implemented and tested.

## 8. Release status

This implementation improves bounded traversal, stale-workspace safety, and
cross-job coordination, but hosted integration, real Railway process behavior,
and real proxy/deployment verification remain outside the passing local evidence.

Not declared production-ready.
