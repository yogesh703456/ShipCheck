import type { ScanReport } from "@/types/reports";
import { hashShareToken } from "@/lib/security";

const SUPABASE_URL = process.env.SUPABASE_URL?.replace(/\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

export function databaseEnabled(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!databaseEnabled()) throw new Error("Database is not configured.");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY!,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Database request failed (${response.status}): ${detail.slice(0, 300)}`);
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export async function completeScanReport(
  jobId: string,
  claimOwnerId: string,
  report: ScanReport,
  userId: string | null,
  result: unknown,
) {
  return request<boolean>("rpc/complete_scan_report", {
    method: "POST",
    body: JSON.stringify({
      p_job_id: jobId,
      p_claim_owner_id: claimOwnerId,
      p_scan_id: report.scanId,
      p_user_id: userId,
      p_repo_url: report.repoUrl,
      p_report: report,
      p_created_at: report.createdAt,
      p_result: result,
    }),
  });
}

export async function completeRescanReport(
  jobId: string,
  claimOwnerId: string,
  report: ScanReport,
  userId: string | null,
  result: unknown,
) {
  return request<boolean>("rpc/complete_rescan_report", {
    method: "POST",
    body: JSON.stringify({
      p_job_id: jobId,
      p_claim_owner_id: claimOwnerId,
      p_scan_id: report.scanId,
      p_user_id: userId,
      p_report: report,
      p_result: result,
    }),
  });
}

export async function listScans(userId: string, limit = 50) {
  if (!databaseEnabled()) return [];
  return request<Array<{ scan_id: string; repo_url: string; report: ScanReport; created_at: string }>>(
    `scans?select=scan_id,repo_url,report,created_at&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=${Math.min(Math.max(limit, 1), 200)}`,
  );
}

export async function persistBatch(batchId: string, userId: string, username: string, items: unknown[]) {
  if (!databaseEnabled()) return;
  const persisted = await request<boolean>("rpc/persist_shipcheck_batch", {
    method: "POST",
    body: JSON.stringify({
      p_batch_id: batchId,
      p_user_id: userId,
      p_username: username,
      p_items: items,
    }),
  });
  if (!persisted) throw new Error("Batch belongs to another user.");
}

export async function getBatch(batchId: string, userId: string) {
  if (!databaseEnabled()) return null;
  const rows = await request<Array<{ batch_id: string; username: string; items: unknown[]; created_at: string }>>(
    `batches?select=batch_id,username,items,created_at&batch_id=eq.${encodeURIComponent(batchId)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
  );
  return rows[0] ?? null;
}

export async function createShare(token: string, scanId: string, report: ScanReport, expiresAt: string) {
  if (!databaseEnabled()) throw new Error("Database is not configured.");
  const tokenHash = hashShareToken(token);
  await request("shared_reports", {
    method: "POST",
    body: JSON.stringify({ token: tokenHash, token_hash: tokenHash, scan_id: scanId, report, expires_at: expiresAt, created_at: new Date().toISOString() }),
  });
}

export async function getShare(token: string) {
  if (!databaseEnabled()) return null;
  const report = await request<ScanReport | null>("rpc/get_shipcheck_shared_report", {
    method: "POST",
    body: JSON.stringify({ p_token: token, p_token_hash: hashShareToken(token) }),
  });
  return report ? { report } : null;
}

export async function revokeShare(token: string, userId: string) {
  return request<boolean>("rpc/revoke_shipcheck_shared_report", {
    method: "POST",
    body: JSON.stringify({ p_token: token, p_token_hash: hashShareToken(token), p_user_id: userId }),
  });
}


export type ScanJobType = "scan" | "rescan" | "explain" | "patch";
export type ScanJobStatus = "queued" | "running" | "complete" | "failed";

export interface ScanJob {
  job_id: string;
  user_id: string | null;
  job_type: ScanJobType;
  payload: Record<string, unknown>;
  status: ScanJobStatus;
  progress: number;
  stage: string;
  result: unknown;
  error: string | null;
  attempts: number;
  claim_owner_id: string | null;
  created_at: string;
  updated_at: string;
}

export async function enqueueJob(jobType: ScanJobType, userId: string | null, payload: Record<string, unknown>) {
  const rows = await request<ScanJob[]>("rpc/enqueue_shipcheck_job", {
    method: "POST",
    body: JSON.stringify({ p_job_type: jobType, p_user_id: userId, p_payload: payload }),
  });
  if (!rows[0]) throw new Error("The scan job could not be queued.");
  return rows[0];
}

export async function getJob(jobId: string, userId: string | null) {
  const ownerFilter = userId ? `user_id=eq.${encodeURIComponent(userId)}` : "user_id=is.null";
  const rows = await request<ScanJob[]>(`scan_jobs?select=job_id,user_id,job_type,payload,status,progress,stage,result,error,attempts,claim_owner_id,created_at,updated_at&job_id=eq.${encodeURIComponent(jobId)}&${ownerFilter}&limit=1`);
  return rows[0] ?? null;
}

export async function claimNextJob() {
  const rows = await request<ScanJob[]>("rpc/claim_shipcheck_job", { method: "POST", body: "{}" });
  return rows[0] ?? null;
}

export async function updateJobProgress(jobId: string, claimOwnerId: string, progress: number, stage: string) {
  return request<boolean>("rpc/progress_shipcheck_job", {
    method: "POST",
    body: JSON.stringify({ p_job_id: jobId, p_claim_owner_id: claimOwnerId, p_progress: progress, p_stage: stage }),
  });
}

export async function heartbeatJob(jobId: string, claimOwnerId?: string) {
  if (!claimOwnerId) throw new Error("heartbeatJob requires the current claim owner token.");
  return request<boolean>("rpc/heartbeat_shipcheck_job", {
    method: "POST",
    body: JSON.stringify({ p_job_id: jobId, p_claim_owner_id: claimOwnerId }),
  });
}

export async function completeJob(jobId: string, claimOwnerId: string, result: unknown) {
  return request<boolean>("rpc/complete_shipcheck_job", {
    method: "POST",
    body: JSON.stringify({ p_job_id: jobId, p_claim_owner_id: claimOwnerId, p_result: result }),
  });
}

export async function failJob(jobId: string, claimOwnerId: string, error: string) {
  return request<boolean>("rpc/fail_shipcheck_job", {
    method: "POST",
    body: JSON.stringify({ p_job_id: jobId, p_claim_owner_id: claimOwnerId, p_error: error }),
  });
}

export async function getScan(scanId: string, userId: string) {
  const rows = await request<Array<{ scan_id: string; repo_url: string; report: ScanReport; created_at: string }>>(
    `scans?select=scan_id,repo_url,report,created_at&scan_id=eq.${encodeURIComponent(scanId)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
  );
  return rows[0] ?? null;
}


export async function cleanupOldJobs() {
  return request<number>("rpc/cleanup_shipcheck_jobs", { method: "POST", body: "{}" });
}

export async function cleanupExpiredAuthRateLimits() {
  return request<number>("rpc/cleanup_expired_auth_rate_limits", { method: "POST", body: "{}" });
}

export async function acquireScanOperationLock(scanId: string, ownerId: string, leaseSeconds = 300) {
  return request<boolean>("rpc/acquire_scan_operation_lock", {
    method: "POST",
    body: JSON.stringify({ p_scan_id: scanId, p_owner_id: ownerId, p_lease_seconds: leaseSeconds }),
  });
}

export async function renewScanOperationLock(scanId: string, ownerId: string, leaseSeconds = 300) {
  return request<boolean>("rpc/renew_scan_operation_lock", {
    method: "POST",
    body: JSON.stringify({ p_scan_id: scanId, p_owner_id: ownerId, p_lease_seconds: leaseSeconds }),
  });
}

export async function releaseScanOperationLock(scanId: string, ownerId: string) {
  return request<boolean>("rpc/release_scan_operation_lock", {
    method: "POST",
    body: JSON.stringify({ p_scan_id: scanId, p_owner_id: ownerId }),
  });
}

export async function acquireWorkspaceLeaseDB(scanId: string, ownerId: string, workspacePath: string, leaseSeconds = 1800) {
  return request<boolean>("rpc/acquire_shipcheck_workspace", {
    method: "POST",
    body: JSON.stringify({ p_scan_id: scanId, p_owner_id: ownerId, p_workspace_path: workspacePath, p_lease_seconds: leaseSeconds }),
  });
}

export async function renewWorkspaceLeaseDB(scanId: string, ownerId: string, leaseSeconds = 1800) {
  return request<boolean>("rpc/renew_shipcheck_workspace", {
    method: "POST",
    body: JSON.stringify({ p_scan_id: scanId, p_owner_id: ownerId, p_lease_seconds: leaseSeconds }),
  });
}

export async function verifyAndReleaseWorkspaceDB(scanId: string, ownerId: string) {
  return request<boolean>("rpc/verify_and_release_shipcheck_workspace", {
    method: "POST",
    body: JSON.stringify({ p_scan_id: scanId, p_owner_id: ownerId }),
  });
}

export async function reclaimExpiredWorkspaceDB(scanId: string, ownerId: string) {
  return request<boolean>("rpc/reclaim_expired_shipcheck_workspace", {
    method: "POST",
    body: JSON.stringify({ p_scan_id: scanId, p_owner_id: ownerId }),
  });
}

export async function deferScanJob(jobId: string, claimOwnerId: string) {
  return request<boolean>("rpc/defer_shipcheck_job", {
    method: "POST",
    body: JSON.stringify({ p_job_id: jobId, p_claim_owner_id: claimOwnerId }),
  });
}
