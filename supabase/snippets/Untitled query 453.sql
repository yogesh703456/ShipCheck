SELECT
    job_id,
    job_type,
    status,
    attempts,
    created_at,
    updated_at
FROM public.scan_jobs
ORDER BY created_at DESC
LIMIT 10;