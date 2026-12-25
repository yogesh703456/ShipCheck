import { describe, expect, it } from "vitest";
import { getTrustedClientIp, hashRateLimitKey, hashShareToken } from "@/lib/security";

describe("authentication security helpers", () => {
  it("uses platform IP metadata before opt-in forwarded headers", () => {
    process.env.SHIPCHECK_TRUSTED_PROXY = "cloudflare";
    const request = {
      headers: new Headers({
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "198.51.100.20",
      }),
    } as Parameters<typeof getTrustedClientIp>[0];

    expect(getTrustedClientIp(request)).toBe("203.0.113.10");
  });

  it("does not trust forwarded headers unless explicitly enabled", () => {
    delete process.env.SHIPCHECK_TRUST_FORWARDED_FOR;
    process.env.SHIPCHECK_TRUSTED_PROXY = "forwarded";
    const request = {
      headers: new Headers({ "x-forwarded-for": "198.51.100.20" }),
    } as Parameters<typeof getTrustedClientIp>[0];

    expect(getTrustedClientIp(request)).toBe("unknown");
  });

  it("produces stable 64-character HMAC rate-limit and share keys", () => {
    process.env.SHIPCHECK_RATE_LIMIT_HMAC_SECRET = "0123456789abcdef0123456789abcdef";
    process.env.SHIPCHECK_SHARE_TOKEN_SECRET = "abcdef0123456789abcdef0123456789";
    expect(hashRateLimitKey("username", "Ship_Check")).toMatch(/^[a-f0-9]{64}$/);
    expect(hashShareToken("secure-share-token")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects missing or weak HMAC configuration", () => {
    delete process.env.SHIPCHECK_RATE_LIMIT_HMAC_SECRET;
    expect(() => hashRateLimitKey("username", "Ship_Check")).toThrow(/HMAC configuration/);

    process.env.SHIPCHECK_RATE_LIMIT_HMAC_SECRET = "too-short";
    expect(() => hashRateLimitKey("username", "Ship_Check")).toThrow(/weak server HMAC/);
  });
});
