import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { walkRepo } from "@/scanner/repo/walk";

describe("repository traversal hardening", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "shipcheck-walk-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  });

  it("stops at configured depth", async () => {
    let current = dir;
    for (let index = 0; index < 5; index += 1) {
      current = path.join(current, `level${index}`);
      await fs.mkdir(current);
    }
    await fs.writeFile(path.join(current, "deep.ts"), "export const deep = true;\n");

    const result = await walkRepo(dir, undefined, { maxDepth: 2 });
    expect(result.truncationReasons).toContain("maximum-traversal-depth");
    expect(result.files).toHaveLength(0);
  });

  it("enforces entry count before reading arbitrary unsupported entries", async () => {
    for (let index = 0; index < 20; index += 1) {
      await fs.writeFile(path.join(dir, `entry-${index}.txt`), "irrelevant");
    }
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 1;\n");

    const result = await walkRepo(dir, undefined, { maxEntries: 3, maxFiles: 800 });
    expect(result.truncationReasons).toContain("maximum-entry-count");
    expect(result.entriesVisited).toBe(3);
  });

  it("enforces maximum file count deterministically", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 1;\n");
    await fs.writeFile(path.join(dir, "b.ts"), "export const b = 2;\n");

    const result = await walkRepo(dir, undefined, { maxFiles: 1 });
    expect(result.files.map(file => file.relPath)).toEqual(["a.ts"]);
    expect(result.skippedTooMany).toBe(true);
  });

  it("reports exact aggregate-byte budget exclusions", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "123");
    await fs.writeFile(path.join(dir, "b.ts"), "456");

    const result = await walkRepo(dir, undefined, { maxTotalScannedBytes: 5 });
    expect(result.totalCandidateBytes).toBe(3);
    expect(result.files.map(file => file.relPath)).toEqual(["a.ts"]);
    expect(result.skippedByTotalBytes).toEqual(["b.ts"]);
  });

  it("skips symlinks and records them", async () => {
    await fs.writeFile(path.join(dir, "real.ts"), "export const real = true;\n");
    const outside = path.join(os.tmpdir(), `shipcheck-walk-outside-${process.pid}`);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "outside.ts"), "export const outside = true;\n");

    try {
      await fs.symlink(outside, path.join(dir, "escape"), "junction");
      const result = await walkRepo(dir);
      expect(result.symlinksSkipped).toEqual(expect.arrayContaining(["escape"]));
      expect(result.files.map(file => file.relPath)).not.toContain("escape/outside.ts");
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("counts unsupported files without treating them as scanned files", async () => {
    await fs.writeFile(path.join(dir, "image.png"), "not source");
    await fs.writeFile(path.join(dir, "notes.txt"), "not source");

    const result = await walkRepo(dir);
    expect(result.files).toHaveLength(0);
    expect(result.unsupportedEntriesSkipped).toBe(2);
  });

  it("enforces directory count", async () => {
    for (let index = 0; index < 5; index += 1) {
      await fs.mkdir(path.join(dir, `dir${index}`));
    }
    const result = await walkRepo(dir, undefined, { maxDirectories: 2 });
    expect(result.truncationReasons).toContain("maximum-directory-count");
  });

  it("bounds and truncates a directory containing more entries than the per-directory limit", async () => {
    for (let index = 0; index < 120; index += 1) {
      await fs.writeFile(path.join(dir, `entry-${String(index).padStart(3, "0")}.txt`), "x");
    }
    const result = await walkRepo(dir, undefined, { maxEntriesPerDirectory: 20, maxEntries: 1000 });
    expect(result.truncationReasons).toContain("maximum-directory-entry-count");
    expect(result.entriesVisited).toBeLessThanOrEqual(21);
  });

  it("counts maxEntries 1 exactly once", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "a");
    await fs.writeFile(path.join(dir, "b.ts"), "b");
    const result = await walkRepo(dir, undefined, { maxEntries: 1, maxEntriesPerDirectory: 10 });
    expect(result.entriesVisited).toBe(1);
  });

  it("counts maxEntries 2 exactly once", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "a");
    await fs.writeFile(path.join(dir, "b.ts"), "b");
    await fs.writeFile(path.join(dir, "c.ts"), "c");
    const result = await walkRepo(dir, undefined, { maxEntries: 2, maxEntriesPerDirectory: 10 });
    expect(result.entriesVisited).toBe(2);
  });

  it("does not stop sibling directories after a directory-level limit", async () => {
    await fs.mkdir(path.join(dir, "a"));
    await fs.mkdir(path.join(dir, "b"));
    await fs.writeFile(path.join(dir, "a", "one.ts"), "a");
    await fs.writeFile(path.join(dir, "a", "two.ts"), "b");
    await fs.writeFile(path.join(dir, "a", "three.ts"), "c");
    await fs.writeFile(path.join(dir, "b", "sibling.ts"), "c");
    const result = await walkRepo(dir, undefined, { maxEntriesPerDirectory: 2, maxEntries: 100 });
    expect(result.truncationReasons).toContain("maximum-directory-entry-count");
    expect(result.files.map(file => file.relPath.replace(/\\/g, "/"))).toEqual(expect.arrayContaining(["b/sibling.ts"]));
  });

  it("preserves remaining global entry budget in nested directories", async () => {
    await fs.mkdir(path.join(dir, "nested"));
    await fs.writeFile(path.join(dir, "root.ts"), "root");
    await fs.writeFile(path.join(dir, "nested", "child.ts"), "child");
    const result = await walkRepo(dir, undefined, { maxEntries: 2, maxEntriesPerDirectory: 10 });
    expect(result.entriesVisited).toBe(2);
  });
});
