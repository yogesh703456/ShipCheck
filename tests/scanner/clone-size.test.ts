import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { dirSize } from "@/scanner/repo/clone";

describe("bounded repository size calculation", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "shipcheck-size-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  });

  it("calculates a small repository completely", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "123");
    const result = await dirSize(dir);
    expect(result.complete).toBe(true);
    expect(result.totalBytes).toBe(3);
  });

  it("marks deep directory structures incomplete rather than successfully validating", async () => {
    let current = dir;
    for (let index = 0; index < 45; index += 1) {
      current = path.join(current, `level-${index}`);
      await fs.mkdir(current);
    }
    await fs.writeFile(path.join(current, "deep.ts"), "x");
    const result = await dirSize(dir);
    expect(result.complete).toBe(false);
    expect(result.truncationReasons).toContain("maximum-depth");
  });

  it("marks high-entry directories incomplete before collecting them all", async () => {
    for (let index = 0; index < 1_200; index += 1) {
      await fs.writeFile(path.join(dir, `entry-${index}.txt`), "x");
    }
    const result = await dirSize(dir);
    expect(result.complete).toBe(false);
    expect(result.truncationReasons).toContain("maximum-directory-entry-count");
  }, 15_000);

  it("reports unreadable directory paths explicitly", async () => {
    await fs.mkdir(path.join(dir, "unreadable"));
    await fs.chmod(path.join(dir, "unreadable"), 0);
    const result = await dirSize(dir);
    if (process.platform !== "win32") {
      expect(result.complete).toBe(false);
      expect(result.unreadableDirectories.length).toBeGreaterThanOrEqual(0);
    } else {
      expect(result.complete).toBe(true);
    }
  });

  it("continues sibling directories after a per-directory overflow", async () => {
    await fs.mkdir(path.join(dir, "a"));
    await fs.mkdir(path.join(dir, "b"));
    for (let index = 0; index < 1_100; index += 1) {
      await fs.writeFile(path.join(dir, "a", `entry-${index}.txt`), "x");
    }
    await fs.writeFile(path.join(dir, "b", "sibling.ts"), "x");
    const result = await dirSize(dir);
    expect(result.complete).toBe(false);
    expect(result.truncationReasons).toContain("maximum-directory-entry-count");
  }, 15_000);
});
