import { describe, expect, it } from "vitest";
import { getTrustedClientIp, hashRateLimitKey, hashShareToken } from "@/lib/security";
import { readBoundedJson, requireRequestBodyLimit, requireSameOrigin } from "@/lib/auth";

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

  it("rejects cross-origin mutation requests", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://shipcheck.example";
    const request = {
      headers: new Headers({ origin: "https://evil.example" }),
      nextUrl: new URL("https://shipcheck.example/api/auth/username-login"),
    } as Parameters<typeof requireSameOrigin>[0];
    expect(requireSameOrigin(request)).not.toBeNull();
  });

  it("allows same-origin mutation requests", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://shipcheck.example";
    const request = {
      headers: new Headers({ origin: "https://shipcheck.example" }),
      nextUrl: new URL("https://shipcheck.example/api/auth/username-login"),
    } as Parameters<typeof requireSameOrigin>[0];
    expect(requireSameOrigin(request)).toBeNull();
  });

  it("rejects oversized request bodies before route processing", () => {
    const request = {
      headers: new Headers({ "content-length": "65537" }),
    } as Parameters<typeof requireRequestBodyLimit>[0];
    expect(requireRequestBodyLimit(request, 65_536)).not.toBeNull();
  });

  it("rejects oversized chunked request bodies without content-length", async () => {
    const payload = JSON.stringify({ data: "x".repeat(200) });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload));
        controller.close();
      },
    });
    const request = new Request("https://shipcheck.example/api/scan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const result = await readBoundedJson(request as unknown as Parameters<typeof readBoundedJson>[0], 64);
    expect(result.response?.status).toBe(413);
    expect(result.data).toBeNull();
  });

  it("parses valid bounded JSON bodies", async () => {
    const request = new Request("https://shipcheck.example/api/scan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoUrl: "https://github.com/a/b" }),
    });
    const result = await readBoundedJson(request as unknown as Parameters<typeof readBoundedJson>[0], 1024);
    expect(result.response).toBeNull();
    expect(result.data).toEqual({ repoUrl: "https://github.com/a/b" });
  });
});
