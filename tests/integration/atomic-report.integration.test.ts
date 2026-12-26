import crypto from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";

const enabled = process.env.RUN_SUPABASE_INTEGRATION === "1";
const url = process.env.SUPABASE_TEST_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const run = enabled && Boolean(url && anonKey && serviceKey);
const admin = run ? createClient(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
const createdJobIds: string[] = [];
const createdScanIds: string[] = [];

afterAll(async () => {
  if (!admin) return;
  for (const jobId of createdJobIds) {
    await admin.from("scan_jobs").delete().eq("job_id", jobId);
  }
  for (const scanId of createdScanIds) {
    await admin.from("scans").delete().eq("scan_id", scanId);
  }
});

function report(scanId: string, repoUrl: string) {
  return {
    scanId,
    repoUrl,
    createdAt: new Date().toISOString(),
    filesScanned: 1,
    filesSkipped: 0,
    rulesExecuted: 8,
    rulesExpected: 8,
    ruleFailures: 0,
    findings: [],
    risk: {
      score: 100,
      grade: "A",
      counts: { Critical: 0, High: 0, Medium: 0 },
      reviewCount: 0,
      disclaimer: "test",
    },
    warnings: [],
    completeness: "complete",
    incompleteReasons: [],
  };
}

describe.skipIf(!run).sequential("atomic report completion", () => {
  it("rejects wrong owners and duplicate completion", async () => {
    const suffix = crypto.randomUUID();
    const scanId = `atomic-${suffix}`;
    const repoUrl = "https://github.com/a/b";
    createdScanIds.push(scanId);
    const queued = await admin!.rpc("enqueue_shipcheck_job", {
      p_job_type: "scan",
      p_user_id: null,
      p_payload: { repoUrl },
    });
    expect(queued.error).toBeNull();

    const job = queued.data?.[0];
    expect(job?.job_id).toBeTruthy();
    createdJobIds.push(job.job_id);
    const claimed = await admin!.rpc("claim_shipcheck_job", {});
    const row = claimed.data?.find((item: { job_id: string }) => item.job_id === job.job_id);
    expect(row?.claim_owner_id).toBeTruthy();

    const wrong = await admin!.rpc("complete_scan_report", {
      p_job_id: job.job_id,
      p_claim_owner_id: "wrong-owner",
      p_scan_id: scanId,
      p_user_id: null,
      p_repo_url: repoUrl,
      p_report: report(scanId, repoUrl),
      p_created_at: new Date().toISOString(),
      p_result: { report: report(scanId, repoUrl) },
    });
    expect(wrong.data).toBe(false);

    const current = await admin!.rpc("complete_scan_report", {
      p_job_id: job.job_id,
      p_claim_owner_id: row.claim_owner_id,
      p_scan_id: scanId,
      p_user_id: null,
      p_repo_url: repoUrl,
      p_report: report(scanId, repoUrl),
      p_created_at: new Date().toISOString(),
      p_result: { report: report(scanId, repoUrl) },
    });
    expect(current.data).toBe(true);

    const duplicate = await admin!.rpc("complete_scan_report", {
      p_job_id: job.job_id,
      p_claim_owner_id: row.claim_owner_id,
      p_scan_id: scanId,
      p_user_id: null,
      p_repo_url: repoUrl,
      p_report: report(scanId, repoUrl),
      p_created_at: new Date().toISOString(),
      p_result: { report: report(scanId, repoUrl) },
    });
    expect(duplicate.data).toBe(false);
  });

  it("rejects expired claim owners across heartbeat, progress, and completion", async () => {
    const queued = await admin!.rpc("enqueue_shipcheck_job", {
      p_job_type: "scan",
      p_user_id: null,
      p_payload: { repoUrl: "https://github.com/a/c" },
    });
    expect(queued.error).toBeNull();
    const job = queued.data?.[0];
    createdJobIds.push(job.job_id);
    const claimed = await admin!.rpc("claim_shipcheck_job", {});
    const row = claimed.data?.find((item: { job_id: string }) => item.job_id === job.job_id);
    expect(row?.claim_owner_id).toBeTruthy();

    await admin!.from("scan_jobs").update({ heartbeat_at: new Date(Date.now() - 10 * 60 * 1000).toISOString() })
      .eq("job_id", job.job_id);

    const staleHeartbeat = await admin!.rpc("heartbeat_shipcheck_job", {
      p_job_id: job.job_id,
      p_claim_owner_id: row.claim_owner_id,
    });
    expect(staleHeartbeat.data).toBe(false);

    const staleProgress = await admin!.rpc("progress_shipcheck_job", {
      p_job_id: job.job_id,
      p_claim_owner_id: row.claim_owner_id,
      p_progress: 50,
      p_stage: "stale",
    });
    expect(staleProgress.data).toBe(false);

    const scanId = `expired-${crypto.randomUUID()}`;
    createdScanIds.push(scanId);
    const completed = await admin!.rpc("complete_scan_report", {
      p_job_id: job.job_id,
      p_claim_owner_id: row.claim_owner_id,
      p_scan_id: scanId,
      p_user_id: null,
      p_repo_url: "https://github.com/a/c",
      p_report: report(scanId, "https://github.com/a/c"),
      p_created_at: new Date().toISOString(),
      p_result: { report: report(scanId, "https://github.com/a/c") },
    });
    expect(completed.data).toBe(false);
  });
});
