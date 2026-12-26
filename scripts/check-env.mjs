try { process.loadEnvFile('.env.local'); } catch { /* optional for CI/platform environments */ }

const required = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SHIPCHECK_RATE_LIMIT_HMAC_SECRET',
  'SHIPCHECK_SHARE_TOKEN_SECRET',
];

const missing = required.filter((name) => !process.env[name]?.trim());
if (missing.length) {
  console.error(`Missing local environment variables: ${missing.join(', ')}`);
  console.error('Copy .env.example to .env.local, fill the Supabase values, and restart the app and worker.');
  process.exit(1);
}

function parseHttpUrl(name) {
  try {
    const url = new URL(process.env[name]);
    if (!/^https?:$/.test(url.protocol)) throw new Error('URL must use http or https');
    return url;
  } catch {
    console.error(`${name} is not a valid http(s) URL.`);
    process.exit(1);
  }
}

const publicUrl = parseHttpUrl('NEXT_PUBLIC_SUPABASE_URL');
const serverUrl = parseHttpUrl('SUPABASE_URL');
if (publicUrl.origin !== serverUrl.origin) {
  console.error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_URL must point to the same Supabase project.');
  process.exit(1);
}

for (const secretName of ['SHIPCHECK_RATE_LIMIT_HMAC_SECRET', 'SHIPCHECK_SHARE_TOKEN_SECRET']) {
  const value = process.env[secretName]?.trim() ?? '';
  if (value.length < 32) {
    console.error(`${secretName} must be at least 32 characters long.`);
    process.exit(1);
  }
}

if (process.env.NEXT_PUBLIC_APP_URL?.trim()) {
  parseHttpUrl('NEXT_PUBLIC_APP_URL');
}

if (process.env.SHIPCHECK_WORKER_REPLICAS !== undefined && process.env.SHIPCHECK_WORKER_REPLICAS.trim() !== '') {
  const replicas = Number(process.env.SHIPCHECK_WORKER_REPLICAS);
  if (!Number.isInteger(replicas) || replicas !== 1) {
    console.error('SHIPCHECK_WORKER_REPLICAS must be exactly 1.');
    process.exit(1);
  }
}

console.log('ShipCheck environment looks ready for the app and background worker.');
