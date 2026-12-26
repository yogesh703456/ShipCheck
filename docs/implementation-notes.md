# Deployment architecture update notes

This update converts long-running scan operations from synchronous Next.js API requests into Postgres-backed background jobs.

## What changed

- Added `migrations/003_background_jobs.sql` for a durable job queue, atomic job claiming, submission limits, retry leases, and job cleanup.
- Added `worker/server.ts` as the Railway worker process.
- Added `/api/jobs/:jobId` for ownership-checked job status/result polling.
- Changed scan, rescan, explain, and patch API routes to enqueue jobs instead of performing long-running work inside Vercel functions.
- Updated the scan page, finding detail panel, and security-flow explanation to wait for job results.
- Kept repository cloning and scanner execution out of the Vercel API runtime.
- Added Railway Docker deployment files and Node.js 22.18 runtime configuration.
- Changed rescan revisions to retain the original `scanId` so the same report can be rescanned and referenced consistently.
- Removed the original `.git` directory and remote configuration from this working copy.

## Important operating constraints

- Run exactly one Railway worker replica. Set `SHIPCHECK_WORKER_REPLICAS=1`.
- The worker refuses startup if `SHIPCHECK_WORKER_REPLICAS` is not exactly `1`.
- Database-backed scan-operation locks coordinate conflicting jobs, but Railway replica filesystem workspaces are not shared by this deployment configuration.
- Authenticated scan reports are persisted and the worker can restore their workspace by recloning the public repository after a restart.
- Guest workspaces are temporary and cannot be restored after a worker restart. Guest job records/results are cleaned after 24 hours.
- Worker workspaces expire after 30 minutes of inactivity.
- Patch application changes only the worker's temporary clone; it does not push or commit changes to GitHub.
- The scanner analyzes public GitHub repositories and must never execute code from a scanned repository.
- The queue applies a maximum of 20 jobs per account per hour (3 active) and 30 anonymous jobs globally per hour (5 active).

## Validation performed in this environment

- TypeScript syntax transpilation check: 112 TypeScript files parsed with zero syntax diagnostics. This is not a full TypeScript type-check.
- `package.json`, `package-lock.json`, and `railway.json` parsed successfully.
- Confirmed the archive contains no `.git`, `.env`, `.env.local`, or `node_modules` directory.
- Dependency installation could not complete because the environment could not resolve `registry.npmjs.org` (`EAI_AGAIN`).
- Full `tsc --noEmit`, ESLint, Vitest, Next.js production build, SQL migration execution, and live deployment have not been verified.

## Before production deployment

1. Install dependencies with Node.js 22.18 or newer.
2. Run `npm run lint`, `npx tsc --noEmit`, `npm test`, and `npm run build`.
3. Apply all three Supabase migrations in order.
4. Configure the server-only Supabase `service_role` JWT key in both Vercel and Railway.
5. Deploy the Vercel app and one Railway worker replica.
6. Verify scan, rescan, explain, patch, history, and share flows using a small public test repository.
7. Confirm the original team project owner has authorized independent publication and that contributor credits/license are preserved before making the new repository public.
