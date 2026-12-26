# Authentication integration testing

Run these tests only against a disposable Supabase project with migrations `001` through `012` applied. They create test users and request a recovery email.

Set `RUN_SUPABASE_INTEGRATION=1`, `SUPABASE_TEST_URL`, `SUPABASE_TEST_ANON_KEY`, and `SUPABASE_TEST_SERVICE_ROLE_KEY` outside `.env.local`, then run:

```powershell
npm.cmd test -- --no-file-parallelism tests/integration/supabase-auth.integration.test.ts tests/integration/atomic-report.integration.test.ts
```

The test project must have Email signups enabled, Confirm Email disabled, the approved password policy, and `http://localhost:3000/auth/callback` allowed as a redirect URL.

The suite verifies registration, duplicate email, duplicate username, email login, profile RLS, database rate limiting, and recovery-request acceptance. It does not prove browser cookie persistence or email delivery. Verify those manually in a deployed preview with the browser network/cookie inspector and a controlled inbox.
