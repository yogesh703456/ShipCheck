import crypto from "node:crypto";
import type { NextRequest } from "next/server";

function serverHmac(scope: string, value: string) {
  const secretName = scope === "share"
    ? "SHIPCHECK_SHARE_TOKEN_SECRET"
    : "SHIPCHECK_RATE_LIMIT_HMAC_SECRET";
  const secret = process.env[secretName]?.trim();
  if (!secret || secret.length < 32) {
    throw new Error(`Missing or weak server HMAC configuration: ${secretName}.`);
  }
  return crypto.createHmac("sha256", secret).update(`${scope}:${value}`).digest("hex");
}

export function hashRateLimitKey(scope: "username" | "ip", value: string) {
  return serverHmac(scope, value);
}

export function hashShareToken(token: string) {
  return serverHmac("share", token);
}

export function hashPreviousRateLimitKeys(scope: "username" | "ip", value: string) {
  const previous = process.env.SHIPCHECK_RATE_LIMIT_HMAC_SECRET_PREVIOUS?.trim();
  if (!previous) return null;
  if (previous.length < 32) {
    throw new Error("Missing or weak server HMAC configuration: SHIPCHECK_RATE_LIMIT_HMAC_SECRET_PREVIOUS.");
  }
  return crypto.createHmac("sha256", previous).update(`${scope}:${value}`).digest("hex");
}

export function getTrustedClientIp(request: NextRequest) {
  const trustedProxy = process.env.SHIPCHECK_TRUSTED_PROXY?.trim().toLowerCase() || "vercel";
  if (trustedProxy === "vercel") {
    const vercelIp = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
    if (vercelIp) return vercelIp;
  }
  if (trustedProxy === "cloudflare") {
    const cfIp = request.headers.get("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;
  }
  if (trustedProxy === "fly") {
    const flyIp = request.headers.get("fly-client-ip")?.trim();
    if (flyIp) return flyIp;
  }

  if (process.env.SHIPCHECK_TRUST_FORWARDED_FOR === "1") {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;

    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) return realIp;
  }

  return "unknown";
}
