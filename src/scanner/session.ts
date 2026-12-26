import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import type { Dirent } from "node:fs";
import { ScanReport } from "@/types/reports";
import {
  acquireWorkspaceLeaseDB,
  verifyAndReleaseWorkspaceDB,
  databaseEnabled,
} from "@/lib/db";

export interface ScanSession {
  scanId: string;
  userId: string | null;
  repoDir: string;
  cleanup: (ownerId?: string) => Promise<void>;
  report: ScanReport;
  createdAt: number;
  lastAccessedAt: number;
}

const sessions = new Map<string, ScanSession>();
const scanLocks = new Map<string, Promise<void>>();
export const SESSION_TTL_MS = 30 * 60 * 1000;
const SHIPCHECK_PREFIX = "shipcheck-";
const LEASE_FILE = ".shipcheck-lease.json";
export const WORKSPACE_OWNER_ID = crypto.randomUUID();

export interface WorkspaceLease {
  scanId: string;
  ownerId: string;
  pid: number;
  acquiredAt: number;
  expiresAt: number;
  renewedAt: number;
}

async function writeLeaseAtomic(repoDir: string, lease: WorkspaceLease) {
  const leasePath = path.join(repoDir, LEASE_FILE);
  const tempPath = `${leasePath}.${WORKSPACE_OWNER_ID}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(lease), { encoding: "utf8", flag: "wx" });
  try {
    await fs.rename(tempPath, leasePath);
  } catch {
    await fs.rm(leasePath, { force: true }).catch(() => {});
    await fs.rename(tempPath, leasePath).catch(() => fs.rm(tempPath, { force: true }));
  }
}

export async function acquireWorkspaceLease(repoDir: string, scanId: string, ttlMs = SESSION_TTL_MS): Promise<WorkspaceLease | null> {
  const now = Date.now();
  const leasePath = path.join(repoDir, LEASE_FILE);
  let current: WorkspaceLease | null = null;
  try {
    current = JSON.parse(await fs.readFile(leasePath, "utf8")) as WorkspaceLease;
  } catch {
    current = null;
  }

  if (current) {
    if (current.ownerId !== WORKSPACE_OWNER_ID && current.expiresAt > now) return null;
  }

  const lease: WorkspaceLease = {
    scanId,
    ownerId: WORKSPACE_OWNER_ID,
    pid: process.pid,
    acquiredAt: current?.ownerId === WORKSPACE_OWNER_ID ? current.acquiredAt : now,
    renewedAt: now,
    expiresAt: now + ttlMs,
  };
  await writeLeaseAtomic(repoDir, lease).catch(() => null);
  const confirmed = await fs.readFile(leasePath, "utf8").then(raw => JSON.parse(raw) as WorkspaceLease).catch(() => null);
  return confirmed?.ownerId === WORKSPACE_OWNER_ID ? confirmed : null;
}

export async function renewWorkspaceLease(repoDir: string, ttlMs = SESSION_TTL_MS): Promise<boolean> {
  const leasePath = path.join(repoDir, LEASE_FILE);
  const now = Date.now();
  const current = await fs.readFile(leasePath, "utf8").then(raw => JSON.parse(raw) as WorkspaceLease).catch(() => null);
  if (!current || current.ownerId !== WORKSPACE_OWNER_ID || current.expiresAt <= now) return false;

  const renewed: WorkspaceLease = { ...current, renewedAt: now, expiresAt: now + ttlMs };
  await writeLeaseAtomic(repoDir, renewed).catch(() => null);
  const confirmed = await fs.readFile(leasePath, "utf8").then(raw => JSON.parse(raw) as WorkspaceLease).catch(() => null);
  return confirmed?.ownerId === WORKSPACE_OWNER_ID && confirmed.expiresAt > now;
}

export async function verifyAndCleanupWorkspace(repoDir: string, expectedOwnerId: string = WORKSPACE_OWNER_ID): Promise<boolean> {
  const leasePath = path.join(repoDir, LEASE_FILE);
  const now = Date.now();
  const lease = await fs.readFile(leasePath, "utf8").then(raw => JSON.parse(raw) as WorkspaceLease).catch(() => null);
  if (!lease || lease.ownerId !== expectedOwnerId) return false;
  if (lease.expiresAt > now) return false;
  await fs.rm(repoDir, { recursive: true, force: false }).catch(() => {});
  const remains = await fs.stat(repoDir).catch(() => null);
  return remains === null;
}

export async function releaseOwnedWorkspace(repoDir: string, expectedOwnerId: string = WORKSPACE_OWNER_ID): Promise<boolean> {
  const leasePath = path.join(repoDir, LEASE_FILE);
  const lease = await fs.readFile(leasePath, "utf8").then(raw => JSON.parse(raw) as WorkspaceLease).catch(() => null);
  if (!lease || lease.ownerId !== expectedOwnerId) return false;
  await fs.rm(repoDir, { recursive: true, force: false }).catch(() => {});
  const remains = await fs.stat(repoDir).catch(() => null);
  return remains === null;
}

export async function withInProcessScanLock<T>(scanId: string, operation: () => Promise<T>): Promise<T> {
  const previous = scanLocks.get(scanId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const queued = previous.catch(() => {}).then(() => current);
  scanLocks.set(scanId, queued);
  await previous.catch(() => {});
  try {
    return await operation();
  } finally {
    release();
    if (scanLocks.get(scanId) === queued) scanLocks.delete(scanId);
  }
}

export async function saveSession(session: Omit<ScanSession, "lastAccessedAt"> & { lastAccessedAt?: number }): Promise<void> {
  if (databaseEnabled()) {
    const acquired = await acquireWorkspaceLeaseDB(
      session.scanId,
      WORKSPACE_OWNER_ID,
      session.repoDir,
      Math.max(300, Math.ceil(SESSION_TTL_MS / 1000)),
    ).catch(() => false);
    if (!acquired) throw new Error("Unable to acquire workspace lease.");
  }

  const localLease = await acquireWorkspaceLease(session.repoDir, session.scanId);
  if (!localLease) {
    if (databaseEnabled()) await verifyAndReleaseWorkspaceDB(session.scanId, WORKSPACE_OWNER_ID).catch(() => false);
    throw new Error("Unable to acquire local workspace lease.");
  }

  sessions.set(session.scanId, { ...session, lastAccessedAt: session.lastAccessedAt ?? Date.now() });
  void pruneExpired();
}

export function getSession(scanId: string): ScanSession | undefined {
  const session = sessions.get(scanId);
  if (!session) return undefined;
  if (Date.now() - session.lastAccessedAt > SESSION_TTL_MS) {
    sessions.delete(scanId);
    void cleanupSession(scanId, session).catch(() => {});
    return undefined;
  }
  session.lastAccessedAt = Date.now();
  return session;
}

export function updateSessionReport(scanId: string, report: ScanReport) {
  const s = sessions.get(scanId);
  if (s) {
    s.report = report;
    s.lastAccessedAt = Date.now();
  }
}

export function removeSession(scanId: string) {
  const session = sessions.get(scanId);
  if (session) sessions.delete(scanId);
  return session;
}

export async function pruneExpired() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.lastAccessedAt > SESSION_TTL_MS) {
      sessions.delete(id);
      await cleanupSession(id, s).catch(() => {});
    }
  }
}

export async function cleanupSession(scanId: string, session: ScanSession): Promise<boolean> {
  if (databaseEnabled()) {
    const released = await verifyAndReleaseWorkspaceDB(scanId, WORKSPACE_OWNER_ID).catch(() => false);
    if (!released) return false;
  }
  const localReleased = await releaseOwnedWorkspace(session.repoDir);
  await session.cleanup(WORKSPACE_OWNER_ID).catch(() => {});
  return localReleased;
}

export async function cleanupStaleWorkspaces() {
  const tempRoot = os.tmpdir();
  let directory: Awaited<ReturnType<typeof fs.opendir>>;
  try { directory = await fs.opendir(tempRoot); } catch { return; }
  const batch: Dirent[] = [];
  try {
    while (batch.length < 1000) {
      const entry = await directory.read();
      if (!entry) break;
      batch.push(entry);
    }
  } finally {
    await directory.close().catch(() => {});
  }
  batch.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of batch) {
    if (!entry.isDirectory() || !entry.name.startsWith(SHIPCHECK_PREFIX)) continue;
    const dir = path.join(tempRoot, entry.name);
    const lease = await fs.readFile(path.join(dir, LEASE_FILE), "utf8")
      .then(raw => JSON.parse(raw) as WorkspaceLease)
      .catch(() => null);
    if (!lease || lease.ownerId === WORKSPACE_OWNER_ID || lease.expiresAt > Date.now()) continue;
    await verifyAndCleanupWorkspace(dir, lease.ownerId);
  }
}
