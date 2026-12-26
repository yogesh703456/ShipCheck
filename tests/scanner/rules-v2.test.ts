import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/scanner/parser/parse";
import { r6SqlInjectionRule } from "../../src/scanner/rules/r6-sql-injection";
import { r7PathTraversalRule } from "../../src/scanner/rules/r7-path-traversal";
import { r8SsrfRule } from "../../src/scanner/rules/r8-ssrf";

describe("V2 security rules", () => {
  it("detects request data reaching raw SQL", () => {
    const source = `export async function GET(req) {
      const q = req.query.q;
      return db.query("SELECT * FROM users WHERE name = '" + q + "'");
    }`;
    const file = parseSource("src/routes/search.ts", source);
    const findings = r6SqlInjectionRule.analyze(file);
    expect(findings).toHaveLength(1);
    expect(findings[0].ruleId).toBe("R6");
  });

  it("detects request data reaching a filesystem sink", () => {
    const source = `export async function GET(req) {
      const file = path.join("/srv/uploads", req.query.file);
      return fs.readFile(file);
    }`;
    const parsed = parseSource("src/routes/files.ts", source);
    const findings = r7PathTraversalRule.analyze(parsed);
    expect(findings).toHaveLength(1);
    expect(findings[0].ruleId).toBe("R7");
  });

  it("detects request-controlled outbound URLs", () => {
    const source = `export async function POST(req) {
      const url = req.body.url;
      return fetch(url);
    }`;
    const parsed = parseSource("src/routes/proxy.ts", source);
    const findings = r8SsrfRule.analyze(parsed);
    expect(findings).toHaveLength(1);
    expect(findings[0].ruleId).toBe("R8");
  });

  it("does not flag parameterized SQL with bound values", () => {
    const source = `export async function GET(req) {
      return db.query("SELECT * FROM users WHERE id = $1", [req.query.id]);
    }`;
    const findings = r6SqlInjectionRule.analyze(parseSource("src/routes/search.ts", source));
    expect(findings).toHaveLength(0);
  });

  it("detects indirect request data in SQL concatenation", () => {
    const source = `export async function GET(req) {
      const id = req.query.id;
      const clause = "id = '" + id + "'";
      return database.raw("SELECT * FROM users WHERE " + clause);
    }`;
    const findings = r6SqlInjectionRule.analyze(parseSource("src/routes/search.ts", source));
    expect(findings).toHaveLength(1);
  });

  it("does not flag a filesystem path proven to stay under its root", () => {
    const source = `export async function GET(req) {
      const root = "/srv/uploads";
      const target = path.resolve(root, req.query.file);
      if (!target.startsWith(root + path.sep)) throw new Error("bad path");
      return fs.readFile(target);
    }`;
    const findings = r7PathTraversalRule.analyze(parseSource("src/routes/files.ts", source));
    expect(findings).toHaveLength(0);
  });

  it("detects normalized path traversal input", () => {
    const source = `export async function GET(req) {
      const target = path.normalize(req.query.file);
      return fs.readFileSync(target);
    }`;
    const findings = r7PathTraversalRule.analyze(parseSource("src/routes/files.ts", source));
    expect(findings).toHaveLength(1);
  });

  it("does not flag a URL after an allowlist hostname check", () => {
    const source = `export async function GET(req) {
      const url = req.body.url;
      const host = new URL(url).hostname;
      if (!allowedHosts.includes(host)) throw new Error("blocked");
      return fetch(url);
    }`;
    const findings = r8SsrfRule.analyze(parseSource("src/routes/proxy.ts", source));
    expect(findings).toHaveLength(0);
  });

  it("detects indirect outbound URL construction", () => {
    const source = `export async function GET(req) {
      const target = "https://" + req.query.host + "/api";
      return axios.post(target);
    }`;
    const findings = r8SsrfRule.analyze(parseSource("src/routes/proxy.ts", source));
    expect(findings).toHaveLength(1);
  });

  it("does not flag a literal public URL with no request taint", () => {
    const source = `export async function GET() {
      return fetch("https://api.example.com/v1/status");
    }`;
    const findings = r8SsrfRule.analyze(parseSource("src/routes/status.ts", source));
    expect(findings).toHaveLength(0);
  });

  it("detects request-controlled localhost and private-network targets", () => {
    const source = `export async function GET(req) {
      const target = req.query.target;
      return fetch(target);
    }`;
    const findings = r8SsrfRule.analyze(parseSource("src/routes/proxy.ts", source));
    expect(findings).toHaveLength(1);
  });
});
