SELECT
    job_id,
    job_type,
    status,
    attempts,
    updated_at
FROM public.scan_jobs
WHERE job_id = 'a22185fe-03d8-497f-8383-fcce95807ef2';