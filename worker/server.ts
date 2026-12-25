import fs from "node:fs/promises";
import path from "node:path";
import { cloneRepo, RepoError } from "@/scanner/repo/clone";
import { scanDirectoryWithTimeout, withScanSlot } from "@/scanner/scanner";
import { getSession, saveSession, updateSessionReport, pruneExpired } from "@/scanner/session";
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
  persistScan,
  updateJobProgress,
  updateScan,
  type ScanJob,
} from "@/lib/db";
import type { ScanReport } from "@/types/reports";

const POLL_INTERVAL_MS = 1_500;
const HEARTBEAT_INTERVAL_MS = 20_000;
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
  saveSession({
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

async function runJob(job: ScanJob) {
  const payload = job.payload ?? {};
  const userId = job.user_id;

  if (job.job_type === "scan") {
    const repoUrl = typeof payload.repoUrl === "string" ? payload.repoUrl : "";
    if (!repoUrl) throw new Error("The scan job is missing a repository URL.");
    await updateJobProgress(job.job_id, 8, "Cloning public repository");
    const cloned = await cloneRepo(repoUrl);
    try {
      await updateJobProgress(job.job_id, 32, "Reading source files and running security rules");
      const report = await withScanSlot(() => scanDirectoryWithTimeout(cloned.dir, repoUrl));
      await updateJobProgress(job.job_id, 92, "Saving scan report");
      if (userId) await persistScan(report, userId);
      saveSession({ scanId: report.scanId, userId, repoDir: cloned.dir, cleanup: cloned.cleanup, report, createdAt: Date.now() });
      await completeJob(job.job_id, { report });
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
    await updateJobProgress(job.job_id, 12, "Rescanning repository");
    const scanned = await withScanSlot(() => scanDirectoryWithTimeout(session.repoDir, session.report.repoUrl));
    // A rescan is a new report revision of the same scan, not a new scan identity.
    const afterReport: ScanReport = { ...scanned, scanId: session.scanId };
    if (userId) await updateScan(afterReport, userId);
    updateSessionReport(session.scanId, afterReport);
    await completeJob(job.job_id, { comparison: compareScans(beforeReport, afterReport), report: afterReport });
    return;
  }

  const findingId = typeof payload.findingId === "string" ? payload.findingId : "";
  const finding = session.report.findings.find(item => item.id === findingId);
  if (!finding) throw new Error("Finding not found in this scan.");

  if (job.job_type === "explain") {
    await updateJobProgress(job.job_id, 20, "Preparing finding evidence");
    const rootDir = await fs.realpath(session.repoDir).catch(() => null);
    if (!rootDir || path.isAbsolute(finding.file) || finding.file.includes("\0")) throw new Error("Invalid file reference.");
    const absPath = path.resolve(rootDir, finding.file);
    if (!absPath.startsWith(rootDir + path.sep)) throw new Error("Invalid file reference.");
    const stat = await fs.lstat(absPath).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error("Invalid file reference.");
    const source = await fs.readFile(absPath, "utf-8");
    await updateJobProgress(job.job_id, 65, "Generating explanation and remediation");
    const result = await explainFinding(finding, source);
    await completeJob(job.job_id, { result });
    return;
  }

  if (job.job_type === "patch") {
    const diff = typeof payload.diff === "string" ? payload.diff : "";
    if (!diff) throw new Error("The patch job is missing a diff.");
    await updateJobProgress(job.job_id, 35, "Validating patch against repository workspace");
    const { filePath } = await applyPatch(session.repoDir, diff, finding.file);
    await completeJob(job.job_id, { appliedTo: filePath });
    return;
  }

  throw new Error(`Unsupported job type: ${job.job_type}`);
}

async function processClaimedJob(job: ScanJob) {
  const activeScanId = typeof job.payload?.scanId === "string" ? job.payload.scanId : null;
  const heartbeat = setInterval(() => {
    if (activeScanId) getSession(activeScanId);
    void heartbeatJob(job.job_id).catch(error => console.error("Worker heartbeat failed:", error));
  }, HEARTBEAT_INTERVAL_MS);
  try {
    await runJob(job);
  } catch (error) {
    const message = error instanceof RepoError || error instanceof PatchError
      ? error.message
      : error instanceof Error ? error.message : "Unexpected worker error.";
    console.error(`Job ${job.job_id} (${job.job_type}) failed:`, error);
    await failJob(job.job_id, message).catch(dbError => console.error("Unable to mark job failed:", dbError));
  } finally {
    clearInterval(heartbeat);
  }
}

async function startWorker() {
  if (!databaseEnabled()) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required by the ShipCheck worker.");
  console.info("ShipCheck background worker started.");
  const cleanupTimer = setInterval(() => { void pruneExpired().catch(error => console.error("Workspace cleanup failed:", error)); }, 60_000);
  let lastDatabaseCleanup = 0;
  while (!stopping) {
    try {
      if (Date.now() - lastDatabaseCleanup > 24 * 60 * 60 * 1_000) {
        await cleanupOldJobs();
        await cleanupExpiredAuthRateLimits();
        lastDatabaseCleanup = Date.now();
      }
      const job = await claimNextJob();
      if (job) await processClaimedJob(job);
      else await sleep(POLL_INTERVAL_MS);
    } catch (error) {
      console.error("Worker polling error:", error);
      await sleep(5_000);
    }
  }
  clearInterval(cleanupTimer);
  console.info("ShipCheck background worker stopped.");
}

process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

void startWorker().catch(error => {
  console.error("ShipCheck worker could not start:", error);
  process.exitCode = 1;
});
