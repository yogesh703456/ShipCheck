import { describe, it, expect } from "vitest";
import { r3JwtRule } from "@/scanner/rules/r3-jwt";
import { runRule } from "./helpers";

describe("R3 — Unsafe JWT Handling", () => {
  it("flags unverified decode() used for an authorization decision", () => {
    const src = `
      function handler(req, res) {
        const payload = jwt.decode(req.headers.authorization);
        if (payload.role === 'admin') {
          return res.json({ secret: true });
        }
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
    expect(findings[0].status).toBe("match");
  });

  it("does not flag a safe verify() flow", () => {
    const src = `
      function handler(req, res) {
        const payload = jwt.verify(req.headers.authorization, SECRET);
        if (payload.role === 'admin') {
          return res.json({ secret: true });
        }
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(0);
  });

  it("does not flag decode() used only for harmless display", () => {
    const src = `
      function handler(req, res) {
        const payload = jwt.decode(req.headers.authorization);
        console.log('token issued at', payload.iat);
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(0);
  });

  it("flags decode followed by authorization then verification", () => {
    const src = `
      function handler(req) {
        const payload = jwt.decode(req.headers.authorization);
        if (payload.role === 'admin') grantAccess();
        payload = jwt.verify(req.headers.authorization, SECRET);
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
  });

  it("flags decode of one token and verification of a different token", () => {
    const src = `
      function handler(req) {
        const payload = jwt.decode(req.headers.authorization);
        const verified = jwt.verify(req.headers.refreshToken, SECRET);
        if (payload.role === 'admin') grantAccess();
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
  });

  it("does not flag verification before authorization using the verified payload", () => {
    const src = `
      function handler(req) {
        const payload = jwt.verify(req.headers.authorization, SECRET);
        if (payload.role === 'admin') grantAccess();
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(0);
  });

  it("flags reassignment that replaces decoded payload with untrusted data", () => {
    const src = `
      function handler(req) {
        let payload = jwt.decode(req.headers.authorization);
        payload = req.body.claims;
        if (payload.role === 'admin') grantAccess();
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
  });

  it("does not treat verification in an unrelated function as protection", () => {
    const src = `
      function decodePayload(req) {
        const payload = jwt.decode(req.headers.authorization);
        if (payload.role === 'admin') grantAccess();
      }
      function verifyPayload(req) {
        return jwt.verify(req.headers.authorization, SECRET);
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
  });

  it("tracks authorization through aliases", () => {
    const src = `
      function handler(req) {
        const payload = jwt.decode(req.headers.authorization);
        const claims = payload;
        if (claims.role === 'admin') grantAccess();
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
  });

  it("does not confuse nested function verification with outer payload verification", () => {
    const src = `
      function handler(req) {
        const payload = jwt.decode(req.headers.authorization);
        function nested() {
          const payload = jwt.verify(req.headers.authorization, SECRET);
          return payload;
        }
        if (payload.role === 'admin') grantAccess();
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
  });

  it("flags authorization using an inline decoded payload", () => {
    const src = `
      function handler(req) {
        if (jwt.decode(req.headers.authorization).role === 'admin') grantAccess();
      }
    `;
    const findings = runRule(r3JwtRule, "src/auth.ts", src);
    expect(findings).toHaveLength(1);
  });
});
