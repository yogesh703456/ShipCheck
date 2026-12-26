import fs from "node:fs/promises";
import path from "node:path";
import { cloneRepo, RepoError } from "@/scanner/repo/clone";
import { scanDirectoryWithTimeout, withScanSlot, MAX_CONCURRENT_SCANS } from "@/scanner/scanner";
import { getSession, saveSession, updateSessionReport, pruneExpired, cleanupStaleWorkspaces, removeSession, withInProcessScanLock, WORKSPACE_OWNER_ID } from "@/scanner/session";
import { acquireScanOperationLock, renewScanOperationLock, releaseScanOperationLock, deferScanJob } from "@/lib/db";
import crypto from "node:crypto";
import { explainFinding } from "@/ai/explain";
import { applyPatch, PatchError } from "@/ai/patch";
import { compareScans } from "@/rescan/compare";
import {
  claimNextJob,
  cleanupOldJobs,
  cleanupExpiredAuthRateLimits,
  completeJob,
  databaseEnabled,
  failJob,
  getScan,
  heartbeatJob,
  updateJobProgress,
  completeScanReport,
  completeRescanReport,
  type ScanJob,
} from "@/lib/db";
import type { ScanReport } from "@/types/reports";

const POLL_INTERVAL_MS = 1_500;
const HEARTBEAT_INTERVAL_MS = 20_000;
const WORKER_OWNER_ID = crypto.randomUUID();
let stopping = false;

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function getOrRestoreSession(scanId: string, userId: string | null) {
  const current = getSession(scanId);
  if (current && current.userId === userId) return current;

  // Anonymous scan workspaces are intentionally temporary. A worker restart
  // cannot restore them because no user-owned report was persisted.
  if (!userId) throw new Error("This temporary scan workspace has expired. Run a new scan to continue.");

  const stored = await getScan(scanId, userId);
  if (!stored) throw new Error("Scan report not found for this account.");
  const cloned = await cloneRepo(stored.repo_url);
  await saveSession({
    scanId,
    userId,
    repoDir: cloned.dir,
    cleanup: cloned.cleanup,
    report: stored.report,
    createdAt: Date.parse(stored.created_at),
  });
  const restored = getSession(scanId);
  if (!restored) throw new Error("Unable to restore the scan workspace.");
  return restored;
}

async function runJob(job: ScanJob, claimOwnerId: string, assertLeaseOwned: () => void = () => {}) {
  assertLeaseOwned();
  async function setProgress(progress: number, stage: string) {
    const accepted = await updateJobProgress(job.job_id, claimOwnerId, progress, stage);
    if (!accepted) throw new RepoError("Scan job ownership was lost.", "LEASE_EXPIRED");
  }
  const payload = job.payload ?? {};
  const userId = job.user_id;

  if (job.job_type === "scan") {
    const repoUrl = typeof payload.repoUrl === "string" ? payload.repoUrl : "";
    if (!repoUrl) throw new Error("The scan job is missing a repository URL.");
    await setProgress(8, "Cloning public repository");
    const cloned = await cloneRepo(repoUrl);
    try {
      await setProgress(32, "Reading source files and running security rules");
      const report = await withScanSlot(() => scanDirectoryWithTimeout(cloned.dir, repoUrl));
      await setProgress(92, "Saving scan report");
      assertLeaseOwned();
      try {
        assertLeaseOwned();
        const completed = await completeScanReport(job.job_id, claimOwnerId, report, userId, { report });
        if (!completed) throw new RepoError("Scan job ownership expired before report completion.", "LEASE_EXPIRED");
      } catch (error) {
        removeSession(report.scanId);
        await cloned.cleanup(WORKSPACE_OWNER_ID);
        throw error;
      }
      await saveSession({ scanId: report.scanId, userId, repoDir: cloned.dir, cleanup: cloned.cleanup, report, createdAt: Date.now() }).catch(async () => {
        removeSession(report.scanId);
        await cloned.cleanup().catch(() => {});
      });
    } catch (error) {
      await cloned.cleanup();
      throw error;
    }
    return;
  }

  const scanId = typeof payload.scanId === "string" ? payload.scanId : "";
  if (!scanId) throw new Error("The job is missing a scan ID.");
  const session = await getOrRestoreSession(scanId, userId);

  if (job.job_type === "rescan") {
    const beforeReport = session.report;
    await setProgress(12, "Rescanning repository");
    const scanned = await withScanSlot(() => scanDirectoryWithTimeout(session.repoDir, session.report.repoUrl));
    // A rescan is a new report revision of the same scan, not a new scan identity.
    const afterReport: ScanReport = { ...scanned, scanId: session.scanId };
    assertLeaseOwned();
    try {
      assertLeaseOwned();
      const completed = await completeRescanReport(
        job.job_id,
        claimOwnerId,
        afterReport,
        userId,
        { comparison: compareScans(beforeReport, afterReport), report: afterReport },
      );
      if (!completed) throw new RepoError("Scan job ownership expired before rescan completion.", "LEASE_EXPIRED");
    } catch (error) {
      throw error;
    }
    updateSessionReport(session.scanId, afterReport);
    return;
  }

  const findingId = typeof payload.findingId === "string" ? payload.findingId : "";
  const finding = session.report.findings.find(item => item.id === findingId);
  if (!finding) throw new Error("Finding not found in this scan.");

  if (job.job_type === "explain") {
    await setProgress(20, "Preparing finding evidence");
    const rootDir = await fs.realpath(session.repoDir).catch(() => null);
    if (!rootDir || path.isAbsolute(finding.file) || finding.file.includes("\0")) throw new Error("Invalid file reference.");
    const absPath = path.resolve(rootDir, finding.file);
    if (!absPath.startsWith(rootDir + path.sep)) throw new Error("Invalid file reference.");
    const resolvedPath = await fs.realpath(absPath).catch(() => null);
    if (!resolvedPath || !resolvedPath.startsWith(rootDir + path.sep)) throw new Error("Invalid file reference.");
    const stat = await fs.lstat(absPath).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error("Invalid file reference.");
    const source = await fs.readFile(absPath, "utf-8");
    await setProgress(65, "Generating explanation and remediation");
    const result = await explainFinding(finding, source);
    assertLeaseOwned();
    const completed = await completeJob(job.job_id, claimOwnerId, { result });
    if (!completed) throw new RepoError("Scan job ownership expired before explanation completion.", "LEASE_EXPIRED");
    return;
  }

  if (job.job_type === "patch") {
    const diff = typeof payload.diff === "string" ? payload.diff : "";
    if (!diff) throw new Error("The patch job is missing a diff.");
    await setProgress(35, "Validating patch against repository workspace");
    const { filePath } = await applyPatch(session.repoDir, diff, finding.file);
    assertLeaseOwned();
    const completed = await completeJob(job.job_id, claimOwnerId, { appliedTo: filePath });
    if (!completed) throw new RepoError("Scan job ownership expired before patch completion.", "LEASE_EXPIRED");
    return;
  }

  throw new Error(`Unsupported job type: ${job.job_type}`);
}

async function processClaimedJob(job: ScanJob) {
  const activeScanId = typeof job.payload?.scanId === "string" ? job.payload.scanId : null;
  const lockId = activeScanId ?? `job:${job.job_id}`;
  const claimOwnerId = job.claim_owner_id;
  if (!claimOwnerId) {
    await failJob(job.job_id, "", "Job claim owner token is missing.");
    return;
  }
  const operationOwnerId = `${WORKER_OWNER_ID}:${job.job_id}:${crypto.randomUUID()}`;
  const lockAcquired = await acquireScanOperationLock(lockId, operationOwnerId, 300).catch(() => false);
  if (!lockAcquired) {
    const deferred = await deferScanJob(job.job_id, claimOwnerId).catch(() => false);
    if (!deferred) return;
    const delayMs = Math.min(30_000, 1_500 * (2 ** Math.min(job.attempts, 4)));
    await sleep(delayMs);
    return;
  }
  let leaseValid = true;
  const heartbeat = setInterval(() => {
    if (activeScanId) getSession(activeScanId);
    void renewScanOperationLock(lockId, operationOwnerId, 300).then(valid => {
      leaseValid = valid;
    }).catch(() => { leaseValid = false; });
    void heartbeatJob(job.job_id, claimOwnerId).then(valid => {
      if (!valid) leaseValid = false;
    }).catch(error => {
      leaseValid = false;
      console.error("Worker heartbeat failed:", error);
    });
  }, HEARTBEAT_INTERVAL_MS);
  try {
    if (!leaseValid) throw new RepoError("Scan operation lease expired.", "LEASE_EXPIRED");
    await withInProcessScanLock(lockId, () => runJob(job, claimOwnerId, () => {
      if (!leaseValid) throw new RepoError("Scan operation lease expired.", "LEASE_EXPIRED");
    }));
  } catch (error) {
    const message = error instanceof RepoError || error instanceof PatchError
      ? error.message
      : error instanceof Error ? error.message : "Unexpected worker error.";
    console.error(`Job ${job.job_id} (${job.job_type}) failed:`, error);
    await failJob(job.job_id, claimOwnerId, message).catch(dbError => console.error("Unable to mark job failed:", dbError));
  } finally {
    clearInterval(heartbeat);
    await releaseScanOperationLock(lockId, operationOwnerId).catch(() => {});
  }
}

async function startWorker() {
  if (!databaseEnabled()) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required by the ShipCheck worker.");
  const configuredReplicas = Number(process.env.SHIPCHECK_WORKER_REPLICAS ?? "1");
  if (!Number.isInteger(configuredReplicas) || configuredReplicas !== 1) {
    throw new Error("ShipCheck currently requires exactly one Railway worker replica.");
  }
  console.info("ShipCheck background worker started.");
  await cleanupStaleWorkspaces().catch(error => console.error("Initial stale workspace cleanup failed:", error));
  const cleanupTimer = setInterval(() => {
    void pruneExpired().catch(error => console.error("Workspace cleanup failed:", error));
    void cleanupStaleWorkspaces().catch(error => console.error("Stale workspace cleanup failed:", error));
  }, 60_000);
  let lastDatabaseCleanup = 0;
  const activeJobs = new Set<Promise<void>>();
  while (!stopping) {
    try {
      if (Date.now() - lastDatabaseCleanup > 24 * 60 * 60 * 1_000) {
        await cleanupOldJobs();
        await cleanupExpiredAuthRateLimits();
        lastDatabaseCleanup = Date.now();
      }
      while (activeJobs.size < MAX_CONCURRENT_SCANS) {
        const job = await claimNextJob();
        if (!job) break;
        const task = processClaimedJob(job).finally(() => {
          activeJobs.delete(task);
        });
        activeJobs.add(task);
      }
      if (activeJobs.size > 0) {
        await Promise.race([
          Promise.race([...activeJobs]),
          sleep(POLL_INTERVAL_MS),
        ]);
      } else {
        await sleep(POLL_INTERVAL_MS);
      }
    } catch (error) {
      console.error("Worker polling error:", error);
      await sleep(5_000);
    }
  }
  clearInterval(cleanupTimer);
  if (activeJobs.size > 0) {
    console.info(`Waiting for ${activeJobs.size} active job(s) to finish before shutdown.`);
    await Promise.allSettled([...activeJobs]);
  }
  console.info("ShipCheck background worker stopped.");
}

process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

void startWorker().catch(error => {
  console.error("ShipCheck worker could not start:", error);
  process.exitCode = 1;
});
