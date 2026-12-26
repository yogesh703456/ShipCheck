import { spawn } from "node:child_process";
import path from "node:path";
import { execFile } from "node:child_process";
import type { ScanReport } from "@/types/reports";
import { RepoError } from "./repo/clone";

export const MAX_SCAN_STDOUT_BYTES = 1024 * 1024;
export const MAX_SCAN_STDERR_BYTES = 256 * 1024;

async function terminateProcessTree(child: ReturnType<typeof spawn>): Promise<void> {
  if (!child.pid) return;
  if (process.platform === "win32") {
    await new Promise<void>(resolve => {
      execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => resolve());
    });
    return;
  }
  try { process.kill(-child.pid, "SIGKILL"); } catch {
    try { child.kill("SIGKILL"); } catch {}
  }
}

export async function scanDirectoryInProcess(
  rootDir: string,
  repoUrl: string,
  timeoutMs: number,
  testSyncBlockMs = 0,
  testOutputBytes = 0,
): Promise<ScanReport> {
  return new Promise((resolve, reject) => {
    const script = path.join(process.cwd(), "worker", "scan-process.ts");
    const child = spawn(process.execPath, ["--import", "tsx", script, rootDir, repoUrl], {
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
      env: {
        ...process.env,
        ...(testSyncBlockMs > 0 ? { SHIPCHECK_TEST_BLOCK_SYNC_MS: String(testSyncBlockMs) } : {}),
        ...(testOutputBytes > 0 ? { SHIPCHECK_TEST_OUTPUT_SIZE: String(testOutputBytes) } : {}),
      },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let outputExceeded = false;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      stdout += chunk.toString();
      if (Buffer.byteLength(stdout, "utf8") > MAX_SCAN_STDOUT_BYTES) {
        outputExceeded = true;
        void terminateProcessTree(child).finally(() => settleReject(
          new RepoError("Scan process stdout exceeded the output limit.", "SCAN_OUTPUT_LIMIT"),
        ));
      }
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      stderr += chunk.toString();
      if (Buffer.byteLength(stderr, "utf8") > MAX_SCAN_STDERR_BYTES) {
        outputExceeded = true;
        void terminateProcessTree(child).finally(() => settleReject(
          new RepoError("Scan process stderr exceeded the output limit.", "SCAN_OUTPUT_LIMIT"),
        ));
      }
    });

    const timer = setTimeout(async () => {
      timedOut = true;
      await terminateProcessTree(child);
      if (!settled) settleReject(new RepoError("Scan timed out and was cancelled.", "SCAN_TIMEOUT"));
    }, Math.max(1, timeoutMs));

    const fallbackTimer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      await terminateProcessTree(child);
      reject(new RepoError("Scan timeout cleanup did not settle in time.", "SCAN_TIMEOUT_CLEANUP"));
    }, Math.max(5_000, timeoutMs + 5_000));

    const settleReject = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(fallbackTimer);
      reject(error);
    };

    child.once("error", error => settleReject(error));
    child.once("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(fallbackTimer);
      if (outputExceeded) {
        reject(new RepoError("Scan process output exceeded the output limit.", "SCAN_OUTPUT_LIMIT"));
        return;
      }
      if (timedOut) {
        reject(new RepoError("Scan timed out and was cancelled.", "SCAN_TIMEOUT"));
        return;
      }
      if (code !== 0) {
        reject(new RepoError(stderr.trim() || "The scan process failed.", "SCAN_FAILED"));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as ScanReport);
      } catch {
        reject(new RepoError("The scan process returned an invalid report.", "SCAN_FAILED"));
      }
    });
  });
}
