# ShipCheck deployment: Vercel + Railway worker + Supabase

ShipCheck uses a split deployment so long-running repository operations do not execute inside Vercel serverless functions.

## Architecture

- **Vercel:** Next.js UI, Supabase Auth, short API requests, job submission and job-status polling.
- **Railway worker:** Git clone, static analysis, rescans, AI explanations and patch application.
- **Supabase Postgres:** Auth, scan reports, durable background-job queue and share links.
- **Worker filesystem:** Temporary repository workspaces only. The worker removes stale workspaces using the existing TTL cleanup.

The Vercel API inserts jobs into `scan_jobs`. The Railway worker claims jobs atomically with `claim_shipcheck_job()` (`FOR UPDATE SKIP LOCKED`), processes them, and writes progress/results back to Postgres. The browser polls `/api/jobs/:jobId`; it never calls the worker directly or receives the service-role key.

## Requirements

- Node.js 22.18 or newer for local development.
- A Supabase project.
- A Vercel project for the Next.js application.
- A Railway service built from this repository's root `Dockerfile` for the worker.
- Git installed in the Railway worker image (included in the Dockerfile).

## Create your independent GitHub repository

This archive intentionally contains no `.git` directory or original remote. After extracting it, create an empty repository under your own GitHub account (do not initialize it with a README or license), then run these commands from the extracted project root:

```bash
git init -b main
git add .
git commit -m "Prepare ShipCheck for Vercel and Railway deployment"
git remote add origin https://github.com/YOUR_GITHUB_USERNAME/shipcheck-security-scanner.git
git push -u origin main
```

This is a deployment-focused working copy of an existing team project, not a claim that all original code was authored independently. The source archive did not contain a license file. Before publishing publicly, obtain the original owner's permission and agree on a license and contributor credits. The archive excludes the original `.git` history to prevent accidental pushes to the original remote; keep a record of the original repository and team contributions in your new README.

## Supabase database setup

Run the migrations in order from the Supabase SQL Editor:

1. `migrations/001_init.sql`
2. `migrations/002_auth_hardening.sql`
3. `migrations/003_background_jobs.sql`
4. `migrations/004_usernames.sql`
5. `migrations/005_auth_remediation.sql`
6. `migrations/006_security_hardening.sql`
7. `migrations/007_share_and_hmac_hardening.sql`
8. `migrations/008_operation_and_workspace_leases.sql`
9. `migrations/009_phase1_claim_and_workspace_fix.sql`
10. `migrations/010_atomic_report_persistence.sql`
11. `migrations/011_batch_owner_rpc.sql`
12. `migrations/012_job_freshness_and_rls_hardening.sql`

The third migration creates the durable job queue and its atomic worker-claim function. Do not expose the `service_role` key to the browser.

Configure Supabase Auth:

- Set the Site URL to the production Vercel URL.
- Add the exact production `/auth/callback` URL to the redirect allow list.
- Add `http://localhost:3000/auth/callback` for local development.
- Keep email confirmation enabled for production and configure password/rate-limit settings.

## Vercel application

Import the repository into Vercel as a Next.js project. Use the repository root as the project root, select Node.js 22.x (22.18 or newer), and use the default Next.js build command (`npm run build`).

Set these environment variables for Preview and Production (and Development if desired):

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon key |
| `NEXT_PUBLIC_APP_URL` | Exact deployed app origin, e.g. `https://shipcheck.example.com` |
| `SUPABASE_URL` | Same Supabase project URL; server-side only |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase legacy `service_role` JWT key; server-side only |
| `SHIPCHECK_WORKER_REPLICAS` | Must be exactly `1`; multiple Railway worker replicas are not supported by the current filesystem model |
| `SHIPCHECK_RATE_LIMIT_HMAC_SECRET` | Optional high-entropy server-only secret for username/IP pseudonymization |
| `SHIPCHECK_SHARE_TOKEN_SECRET` | Required high-entropy server-only secret for share-token hashing |
| `SHIPCHECK_RATE_LIMIT_HMAC_SECRET_PREVIOUS` | Optional previous rate-limit secret for bounded rotation continuity |
| `SHIPCHECK_TRUSTED_PROXY` | `vercel` (default), `cloudflare`, `fly`, or `forwarded` |
| `SHIPCHECK_TRUST_FORWARDED_FOR` | Set to `1` only with `SHIPCHECK_TRUSTED_PROXY=forwarded` behind a proxy that overwrites and guarantees `X-Forwarded-For` |

The job queue enforces a limit of 20 jobs per account per hour (maximum 3 active) and a global anonymous limit of 30 jobs per hour (maximum 5 active). Completed and failed guest jobs are retained for 24 hours; authenticated jobs are retained for 30 days, then cleaned by the worker. The Vercel app does not need a Railway URL or worker secret. Both services coordinate through the protected Supabase job table.

## Railway worker

Create a Railway service from the same GitHub repository. Railway should build the root `Dockerfile`; `railway.json` selects it and starts `npm run worker:start`.

Set these Railway Variables:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase legacy `service_role` JWT key |
| `AI_PROVIDER` | `anthropic` or `openai` (optional) |
| `ANTHROPIC_API_KEY` | Optional, if using Anthropic |
| `OPENAI_API_KEY` | Optional, if using OpenAI |

Do not add the public Supabase key to the worker unless a future feature requires it. The worker needs outbound access to Supabase and GitHub. It does not need a public domain or inbound HTTP port.

## Local development

1. Copy `.env.example` to `.env.local` and set the Supabase values.
2. Run migrations `001` through `012` in Supabase in numeric order.
3. Install dependencies with `npm ci` using Node 22.18+.
4. Start the Next.js app in one terminal: `npm run dev`.
5. Start the worker in another terminal: `npm run worker:start`.

## Deployment verification

1. Confirm the Vercel app can sign up/sign in and complete `/auth/callback`.
2. Confirm the Railway worker logs `ShipCheck background worker started.`
3. Submit a small public GitHub repository scan.
4. Confirm the browser receives a job ID, sees progress, and receives the final report.
5. Verify the scan appears in account history for authenticated users.
6. Test rescan, finding explanation, patch application, and report sharing.
7. Restart the Railway worker and confirm a previously saved authenticated report can restore its workspace for rescan/explanation.

## Operational and security notes

- Scan jobs and results are stored in Postgres; cloned repository contents are not stored in the database.
- Worker workspaces are temporary and are removed after a 30-minute idle TTL cleanup. A guest scan workspace cannot be restored after a worker restart; authenticated scans can be restored by recloning the public repository.
- Patch application modifies only the worker's temporary clone. It does not commit to or modify the source GitHub repository.
- The scanner reads and parses repository files; it must never execute code from scanned repositories.
- The worker uses a single polling loop and the existing scan concurrency guard. Scale worker replicas only after adding distributed workspace/session coordination and validating job concurrency.
- Configure Supabase backups and monitor Railway worker logs and Supabase job-table growth before public launch.
