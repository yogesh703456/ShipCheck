import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScanReport } from "@/types/reports";

describe("atomic database report helpers", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.SUPABASE_URL = "https://disposable.example.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "disposable-service-key";
  });

  it("posts completeScanReport through the owner-guarded RPC", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("true", {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const { completeScanReport } = await import("@/lib/db");
    const report: ScanReport = {
      scanId: "scan-helper",
      repoUrl: "https://github.com/a/b",
      createdAt: "2026-12-26T00:00:00Z",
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
      completeness: "complete" as const,
      incompleteReasons: [],
    };

    await completeScanReport("00000000-0000-0000-0000-000000000001", "owner-a", report, null, { report });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/rpc/complete_scan_report");
    expect(init?.body).toContain('"p_claim_owner_id":"owner-a"');
  });

  it("persists batches through an owner-guarded RPC", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("true", {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const { persistBatch } = await import("@/lib/db");
    await persistBatch("batch-123", "00000000-0000-0000-0000-000000000001", "batch-user", []);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/rpc/persist_shipcheck_batch");
    expect(init?.body).toContain('"p_user_id":"00000000-0000-0000-0000-000000000001"');
  });

  it("rejects batch persistence when the RPC reports another owner", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("false", {
      status: 200,
      headers: { "content-type": "application/json" },
    })));
    const { persistBatch } = await import("@/lib/db");
    await expect(
      persistBatch("batch-123", "00000000-0000-0000-0000-000000000002", "batch-user", []),
    ).rejects.toThrow(/another user/i);
  });

  it("handles empty 201 Created responses from PostgREST in createShare", async () => {
    process.env.SHIPCHECK_SHARE_TOKEN_SECRET = "0123456789abcdef0123456789abcdef";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 201 })));
    const { createShare } = await import("@/lib/db");
    const report: ScanReport = {
      scanId: "scan-share-201",
      repoUrl: "https://github.com/a/b",
      createdAt: "2026-12-26T00:00:00Z",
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
      completeness: "complete" as const,
      incompleteReasons: [],
    };
    await expect(createShare("raw-share-token-value-1234", report.scanId, report, "2027-01-01T00:00:00Z")).resolves.toBeUndefined();
  });
});
