import { describe, it, expect } from "vitest";
import { parseAIResponse, deterministicFallback } from "@/ai/validator";
import { Finding } from "@/types/findings";

const finding: Finding = {
  id: "abc123",
  file: "src/a.ts",
  line: 10,
  ruleId: "R1",
  ruleName: "Missing Endpoint Authorization",
  severity: "Critical",
  cwe: "CWE-862",
  status: "match",
  confidence: "high",
  evidence: ["no guard found"],
  issue: "Potential missing authorization",
};

describe("parseAIResponse", () => {
  it("parses valid JSON", () => {
    const raw = JSON.stringify({
      explanation: "x",
      impact: "y",
      remediation: "z",
      patch: "",
    });
    expect(parseAIResponse(raw)).not.toBeNull();
  });

  it("strips markdown fences defensively", () => {
    const raw = "```json\n" + JSON.stringify({ explanation: "x", impact: "y", remediation: "z", patch: "" }) + "\n```";
    expect(parseAIResponse(raw)).not.toBeNull();
  });

  it("returns null for malformed JSON", () => {
    expect(parseAIResponse("not json at all")).toBeNull();
  });

  it("returns null when required fields are missing", () => {
    expect(parseAIResponse(JSON.stringify({ explanation: "x" }))).toBeNull();
  });

  it("rejects oversized model output", () => {
    expect(parseAIResponse("x".repeat(128 * 1024 + 1))).toBeNull();
  });
});

describe("deterministicFallback", () => {
  it("produces a usable explanation without calling the AI", () => {
    const fallback = deterministicFallback(finding);
    expect(fallback.degraded).toBe(true);
    expect(fallback.explanation).toContain("R1");
    expect(fallback.remediation.length).toBeGreaterThan(0);
  });

  it("provides rule-specific remediation guidance for R6, R7, and R8", () => {
    const r6 = deterministicFallback({ ...finding, ruleId: "R6", cwe: "CWE-89" });
    const r7 = deterministicFallback({ ...finding, ruleId: "R7", cwe: "CWE-22" });
    const r8 = deterministicFallback({ ...finding, ruleId: "R8", cwe: "CWE-918" });
    expect(r6.remediation).toMatch(/parameterized/i);
    expect(r7.remediation).toMatch(/canonicalize|base directory/i);
    expect(r8.remediation).toMatch(/allowlist|loopback/i);
  });
});
