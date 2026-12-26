# ShipCheck Security Hardening Report

Audit date: 2026-12-26

Implementation scope: R3 JWT detection, repository traversal, partial-scan reporting,
enforceable scan timeout, worker consistency, filesystem path security, R6-R8 quality,
and final regression verification.

No live Supabase database or live credentials were used.

## 1. Baseline

Before implementation:

- 89 tests passed.
- 3 Supabase integration tests were skipped.
- 1 integration test file was skipped.
- TypeScript passed.
- ESLint had 4 unused-disable warnings and no errors.
- Production build passed.

Known baseline gaps addressed in this implementation:

- R3 could treat verification performed after authorization or in another scope as proof.
- Repository traversal lacked directory-count, entry-count, and depth limits.
- Unreadable directories/files were not represented accurately.
- Scan reports did not have explicit completeness or structured incomplete reasons.
- `AbortController` cancellation could not terminate synchronous parsing or rules.
- Worker completion failures could leave stale session or database state.
- The worker processed jobs serially.
- Intermediate symlink components needed stronger real-path verification.
- R6-R8 negative and adversarial coverage was limited.

## 2. Vulnerabilities fixed

### High: R3 JWT authorization false negatives

Fixed in `src/scanner/rules/r3-jwt.ts`.

The rule now:

- Tracks decode and verify statement order.
- Requires the same token expression for decode and verify.
- Requires authorization to consume a reaching definition proven by verification.
- Tracks aliases and reassignment.
- Separates nested function scopes.
- Flags decode/authorization/late-verify as unsafe.
- Flags decode of one token plus verification of another token.
- Does not treat unrelated function verification as proof.
- Detects inline decoded authorization.

Regression coverage:

- 11 R3 tests passed.

### High: Repository traversal resource exhaustion

Fixed in `src/scanner/repo/walk.ts`.

Added:

- Maximum directory count.
- Maximum filesystem entry count.
- Maximum traversal depth.
- Maximum file count.
- Per-file and aggregate-byte budgets.
- Deterministic entry ordering.
- Explicit unreadable directory/file arrays.
- Symlink recording and skipping.
- Structured truncation reasons.

Traversal regression coverage:

- Deep trees.
- Entry limits.
- File limits.
- Directory limits.
- Aggregate byte budget.
- Unsupported entries.
- Symlinks.

### High: Abort-only timeout

Fixed by `src/scanner/process.ts` and `worker/scan-process.ts`.

The public `scanDirectoryWithTimeout` API now starts a separate child process and
uses a parent-enforced `SIGKILL` deadline. It no longer relies on cooperative
`AbortController` interruption for synchronous parsing or rule execution.

The child process can only return a report on successful process completion.
Timeout and process failure return `RepoError` codes.

Regression coverage:

- A genuinely blocked synchronous test process is terminated at 40 ms.
- Normal child-process scan returns a report.

### Medium: Partial-scan reporting

Fixed in `src/types/reports.ts` and `src/scanner/scanner.ts`.

Reports now include:

- Optional backward-compatible `completeness`.
- Optional structured `incompleteReasons`.
- Oversized-file, aggregate-budget, file-count, directory-count, entry-count,
  depth, unreadable-directory, unreadable-file, parse-failure, symlink, and
  rule-failure reason codes.

The frontend:

- Labels partial reports as `Partial scan`.
- Labels rules as a partial assessment when coverage is incomplete.

### Medium: Worker consistency

Fixed in `worker/server.ts` and `src/scanner/session.ts`.

Implemented:

- Removal of stale in-memory sessions after new-scan completion failure.
- Reversion of the database rescan report and in-memory session report when
  completion fails.
- Concurrent worker job processing up to `MAX_CONCURRENT_SCANS`.
- Idempotent cleanup behavior remains SQL-backed.
- Restored session ownership checks remain in place.

### High: Intermediate symlink path escape

Fixed in `worker/server.ts` and `src/ai/patch.ts`.

Explanation and patch paths now:

- Reject absolute paths and null bytes.
- Resolve the repository root.
- Resolve the target through realpath.
- Require resolved targets to remain under the real repository root.
- Reject symbolic-link target components.
- Reject regular-file mismatches.

Regression coverage:

- Patch symlink escape test added.

### Medium: R6-R8 detection quality

Fixed in R6-R8 rule implementations and expanded tests.

- R6 recognizes parameterized SQL boundaries and indirect SQL concatenation.
- R7 adds containment/normalization tests and safe-root evidence.
- R8 handles indirect URL construction and allowlist evidence.

Known limitations remain because the implementation is not a full interprocedural
taint engine.

## 3. Files modified

Implementation files:

- `src/scanner/rules/r3-jwt.ts`
- `src/scanner/repo/walk.ts`
- `src/scanner/scanner.ts`
- `src/scanner/process.ts`
- `src/scanner/session.ts`
- `src/types/reports.ts`
- `src/ai/patch.ts`
- `src/app/scan/page.tsx`
- `src/scanner/rules/r6-sql-injection.ts`
- `src/scanner/rules/r7-path-traversal.ts`
- `src/scanner/rules/r8-ssrf.ts`
- `worker/server.ts`
- `worker/scan-process.ts`

Regression test files:

- `tests/scanner/r3.test.ts`
- `tests/scanner/walk.test.ts`
- `tests/scanner/scanner.test.ts`
- `tests/scanner/rules-v2.test.ts`
- `tests/ai/patch.test.ts`

No database migration was created or changed.

## 4. New regression tests

R3:

- Decode without verification.
- Decode, authorization, then verification.
- Different-token verification.
- Verification before authorization.
- Payload reassignment.
- Unrelated-function verification.
- Nested scope behavior.
- Inline decoded authorization.
- Alias tracking.
- Display-only payload.

Traversal:

- Maximum depth.
- Maximum entries.
- Maximum files.
- Maximum directories.
- Aggregate byte budget.
- Unsupported files.
- Symlink skips.

Timeout:

- Synchronous block termination.
- Successful isolated scan process.

Path security:

- Intermediate symlink patch rejection.

R6-R8:

- Parameterized SQL.
- Indirect SQL taint.
- Contained filesystem paths.
- Path normalization.
- URL allowlisting.
- Indirect outbound URL construction.

## 5. Test results

Before:

- 89 tests passed.
- 3 integration tests skipped.
- TypeScript passed.
- Lint passed with 4 warnings.
- Production build passed.

After:

- 113 tests passed.
- 3 Supabase integration tests skipped.
- 18 test files passed.
- 1 test file skipped.
- TypeScript passed.
- ESLint passed with 0 errors and 4 existing unused-disable warnings.
- Production build passed.

Focused scanner security tests passed 39/39.

## 6. Build and lint results

`npm run build`: passed.

`npm run lint`: passed, but 4 existing unused ESLint-disable directives remain
in auth/reset-password and login pages.

No generated secret or credential was found in source changes.

## 7. Database changes

No database migration or live database change was made.

Existing hosted-Supabase integration verification remains environment-dependent
and was not executed against hosted credentials.

## 8. Remaining known limitations

### Critical

None newly identified in the implemented code paths, subject to integration
and hosted-Supabase verification.

### High

- R6-R8 remain bounded static taint implementations, not complete interprocedural
  taint analysis.
- Hosted Supabase Auth/RLS integration remains unexecuted.
- The process timeout implementation depends on `tsx` being available in the
  runtime and a valid repository working directory.

### Medium

- The trusted-proxy and HMAC deployment configuration remains operationally
  unverified.
- Full HTTP-level authentication and shared-report integration remains untested.
- Background rescan database rollback only best-efforts after completion failure.

### Low

- Traversal unreadable-directory tests are platform-dependent and may require
  explicit permission mocking on Windows.
- Lint retains 4 existing unused-directive warnings.

## 9. Release readiness

- Local testing: READY
- Staging: NOT READY
- Production: NOT READY

Staging requires hosted disposable-Supabase credentials and execution of the
integration suite. Production additionally requires accepted proxy, HMAC, Auth,
RLS, worker, and release-configuration evidence.
