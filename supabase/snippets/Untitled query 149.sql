SELECT
    to_regclass('public.scans') AS scans,
    to_regclass('public.batches') AS batches,
    to_regclass('public.shared_reports') AS shared_reports,
    to_regclass('public.scan_jobs') AS scan_jobs,
    to_regclass('public.profiles') AS profiles,
    to_regclass('public.auth_rate_limits') AS auth_rate_limits;