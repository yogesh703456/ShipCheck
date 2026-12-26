import fs from "fs/promises";
import path from "path";
import type { Dirent } from "node:fs";
import { isSupportedFile } from "../parser/parse";
import { RepoError } from "./clone";

export interface WalkResult {
  files: { relPath: string; absPath: string; size: number }[];
  skippedTooLarge: string[];
  skippedByTotalBytes: string[];
  skippedTooMany: boolean;
  totalCandidateBytes: number;
  directoriesVisited: number;
  entriesVisited: number;
  unreadableDirectories: string[];
  unreadableFiles: string[];
  unsupportedEntriesSkipped: number;
  symlinksSkipped: string[];
  truncationReasons: string[];
}

export const MAX_FILE_SIZE_BYTES = 1.5 * 1024 * 1024;
export const MAX_FILES = 800;
export const MAX_TOTAL_SCANNED_BYTES = 64 * 1024 * 1024;
export const MAX_DIRECTORIES = 10_000;
export const MAX_TOTAL_ENTRIES = 100_000;
export const MAX_TRAVERSAL_DEPTH = 40;

export interface WalkLimits {
  maxFiles?: number;
  maxDirectories?: number;
  maxEntries?: number;
  maxEntriesPerDirectory?: number;
  maxDepth?: number;
  maxFileSizeBytes?: number;
  maxTotalScannedBytes?: number;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", ".turbo", "vendor"]);

async function loadIgnorePrefixes(rootDir: string): Promise<string[]> {
  const file = path.join(rootDir, ".shipcheckignore");
  const raw = await fs.readFile(file, "utf-8").catch(() => "");
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("#"))
    .map(line => line.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, ""));
}

function isIgnored(relPath: string, ignorePrefixes: string[]): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return ignorePrefixes.some(prefix => normalized === prefix || normalized.startsWith(`${prefix}/`));
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new RepoError("Scan timed out and was cancelled.", "SCAN_TIMEOUT");
  }
}

export async function walkRepo(rootDir: string, signal?: AbortSignal, limits: WalkLimits = {}): Promise<WalkResult> {
  const files: { relPath: string; absPath: string; size: number }[] = [];
  const skippedTooLarge: string[] = [];
  const skippedByTotalBytes: string[] = [];
  const unreadableDirectories: string[] = [];
  const unreadableFiles: string[] = [];
  const symlinksSkipped: string[] = [];
  const truncationReasons: string[] = [];
  let skippedTooMany = false;
  let totalCandidateBytes = 0;
  let directoriesVisited = 0;
  let entriesVisited = 0;
  let unsupportedEntriesSkipped = 0;
  let traversalStopped = false;
  const rootResolved = path.resolve(rootDir);
  const maxFiles = limits.maxFiles ?? MAX_FILES;
  const maxDirectories = limits.maxDirectories ?? MAX_DIRECTORIES;
  const maxEntries = limits.maxEntries ?? MAX_TOTAL_ENTRIES;
  const maxEntriesPerDirectory = limits.maxEntriesPerDirectory ?? 1_000;
  const maxDepth = limits.maxDepth ?? MAX_TRAVERSAL_DEPTH;
  const maxFileSizeBytes = limits.maxFileSizeBytes ?? MAX_FILE_SIZE_BYTES;
  const maxTotalScannedBytes = limits.maxTotalScannedBytes ?? MAX_TOTAL_SCANNED_BYTES;
  const ignorePrefixes = await loadIgnorePrefixes(rootResolved);

  async function walk(dir: string, depth: number) {
    throwIfAborted(signal);
    if (traversalStopped) return;
    if (depth > maxDepth) {
      if (!truncationReasons.includes("maximum-traversal-depth")) truncationReasons.push("maximum-traversal-depth");
      return;
    }
    if (directoriesVisited >= maxDirectories) {
      if (!truncationReasons.includes("maximum-directory-count")) truncationReasons.push("maximum-directory-count");
      traversalStopped = true;
      return;
    }
    directoriesVisited++;

    let directory: Awaited<ReturnType<typeof fs.opendir>>;
    try {
      directory = await fs.opendir(dir);
    } catch {
      unreadableDirectories.push(path.relative(rootResolved, dir).replace(/\\/g, "/") || ".");
      return;
    }

    const directoryEntries: Dirent[] = [];
    try {
      while (directoryEntries.length < maxEntriesPerDirectory) {
        const entry = await directory.read();
        if (!entry) break;
        directoryEntries.push(entry);
      }
      if (directoryEntries.length === maxEntriesPerDirectory) {
        const extra = await directory.read();
        if (extra) {
          if (!truncationReasons.includes("maximum-directory-entry-count")) {
            truncationReasons.push("maximum-directory-entry-count");
          }
        }
      }
    } catch {
      unreadableDirectories.push(path.relative(rootResolved, dir).replace(/\\/g, "/") || ".");
    } finally {
      await directory.close().catch(() => {});
    }

    directoryEntries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of directoryEntries) {
      throwIfAborted(signal);
      if (traversalStopped) break;
      if (entriesVisited >= maxEntries) {
        if (!truncationReasons.includes("maximum-entry-count")) truncationReasons.push("maximum-entry-count");
        traversalStopped = true;
        break;
      }
      entriesVisited++;

      if (files.length >= maxFiles) {
        skippedTooMany = true;
        if (!truncationReasons.includes("maximum-file-count")) truncationReasons.push("maximum-file-count");
        traversalStopped = true;
        break;
      }
      if (entry.isSymbolicLink()) {
        symlinksSkipped.push(path.relative(rootResolved, path.resolve(dir, entry.name)).replace(/\\/g, "/"));
        continue;
      }

      const abs = path.resolve(dir, entry.name);
      const rel = path.relative(rootResolved, abs);
      if (!abs.startsWith(rootResolved + path.sep) && abs !== rootResolved) continue;
      if (isIgnored(rel, ignorePrefixes)) continue;

      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(abs, depth + 1);
        continue;
      }
      if (!entry.isFile()) {
        unsupportedEntriesSkipped++;
        continue;
      }
      if (!isSupportedFile(rel)) {
        unsupportedEntriesSkipped++;
        continue;
      }

      const stat = await fs.stat(abs).catch(() => null);
      if (!stat) {
        unreadableFiles.push(rel);
        continue;
      }
      if (stat.size > maxFileSizeBytes) {
        skippedTooLarge.push(rel);
        continue;
      }
      if (totalCandidateBytes + stat.size > maxTotalScannedBytes) {
        skippedByTotalBytes.push(rel);
        if (!truncationReasons.includes("aggregate-byte-budget")) truncationReasons.push("aggregate-byte-budget");
        continue;
      }

      files.push({ relPath: rel, absPath: abs, size: stat.size });
      totalCandidateBytes += stat.size;
    }
  }

  await walk(rootResolved, 0);
  return {
    files,
    skippedTooLarge,
    skippedByTotalBytes,
    skippedTooMany,
    totalCandidateBytes,
    directoriesVisited,
    entriesVisited,
    unreadableDirectories,
    unreadableFiles,
    unsupportedEntriesSkipped,
    symlinksSkipped,
    truncationReasons,
  };
}
