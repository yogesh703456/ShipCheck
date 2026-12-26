import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { spawn } from "node:child_process";
import {
  acquireWorkspaceLease,
  renewWorkspaceLease,
  verifyAndCleanupWorkspace,
  releaseOwnedWorkspace,
  withInProcessScanLock,
} from "@/scanner/session";

describe("scan workspace leases", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "shipcheck-session-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  });

  it("acquires and renews an owned workspace lease", async () => {
    const acquired = await acquireWorkspaceLease(dir, "scan-1", 100);
    expect(acquired?.scanId).toBe("scan-1");
    expect(await renewWorkspaceLease(dir, 1_000)).toBe(true);
  });

  it("does not permit cleanup before lease expiration", async () => {
    await acquireWorkspaceLease(dir, "scan-1", 60_000);
    expect(await verifyAndCleanupWorkspace(dir)).toBe(false);
    expect(await fs.stat(dir)).toBeTruthy();
  });

  it("releases an active workspace by its owner", async () => {
    await acquireWorkspaceLease(dir, "scan-active", 60_000);
    expect(await releaseOwnedWorkspace(dir)).toBe(true);
  });

  it("rejects active workspace cleanup from another owner", async () => {
    await acquireWorkspaceLease(dir, "scan-active", 60_000);
    expect(await releaseOwnedWorkspace(dir, "another-owner")).toBe(false);
    expect(await fs.stat(dir)).toBeTruthy();
  });

  it("serializes concurrent in-process operations for the same scan", async () => {
    let active = 0;
    let maximum = 0;
    const operation = async () => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active--;
    };

    await Promise.all([
      withInProcessScanLock("scan-1", operation),
      withInProcessScanLock("scan-1", operation),
      withInProcessScanLock("scan-1", operation),
    ]);
    expect(maximum).toBe(1);
  });

  it("allows cleanup when the lease has expired", async () => {
    await acquireWorkspaceLease(dir, "scan-1", 1);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(await verifyAndCleanupWorkspace(dir)).toBe(true);
  });

  it("does not clean a workspace when lease metadata is missing", async () => {
    expect(await verifyAndCleanupWorkspace(dir)).toBe(false);
    expect(await fs.stat(dir)).toBeTruthy();
  });

  it("does not let cleanup delete a workspace renewed before cleanup verification", async () => {
    await acquireWorkspaceLease(dir, "scan-race", 1_000);
    await new Promise(resolve => setTimeout(resolve, 20));
    const renewed = await renewWorkspaceLease(dir, 1_000);
    const cleanup = await verifyAndCleanupWorkspace(dir);
    expect(renewed).toBe(true);
    expect(cleanup).toBe(false);
  });

  it("allows only one in-process restoration operation for the same scan", async () => {
    let active = 0;
    let maximum = 0;
    const restore = async () => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
    };
    await Promise.all([
      withInProcessScanLock("restore-scan", restore),
      withInProcessScanLock("restore-scan", restore),
      withInProcessScanLock("restore-scan", restore),
    ]);
    expect(maximum).toBe(1);
  });

  it("keeps ownership separate across processes for the same workspace", async () => {
    const script = [
      "import fs from 'fs/promises';",
      "import * as s from './src/scanner/session.ts';",
      "void (async()=>{",
      "const lease=await s.acquireWorkspaceLease(process.argv[1], process.argv[2], 60000);",
      "process.stdout.write(lease ? lease.ownerId : 'none');",
      "})();",
    ].join("");

    const run = () => new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", "-e", script, dir, "multi-process-scan"], {
        cwd: process.cwd(),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", chunk => { stdout += chunk.toString(); });
      child.stderr.on("data", chunk => { stderr += chunk.toString(); });
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve(stdout) : reject(new Error(stderr || `exit ${code}`)));
    });

    const first = await run();
    const second = await run();
    expect(first).not.toBe("none");
    expect(second).toBe("none");
  });
});
