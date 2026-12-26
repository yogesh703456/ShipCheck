import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createShare, databaseEnabled, getScan } from "@/lib/db";
import { readBoundedJson, requireSameOrigin, requireUser } from "@/lib/auth";

const Schema = z.object({ scanId: z.string().min(8).max(100) });

export async function POST(req: NextRequest) {
  const originError = requireSameOrigin(req); if (originError) return originError;
  const auth = await requireUser(); if (auth.response) return auth.response;
  if (!databaseEnabled()) return NextResponse.json({ error: "Database is not configured." }, { status: 503 });
  const body = await readBoundedJson(req, 8_192); if (body.response) return body.response;
  const parsed = Schema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "Invalid scan id." }, { status: 400 });
  const scan = await getScan(parsed.data.scanId, auth.user!.id).catch(() => null);
  if (!scan) return NextResponse.json({ error: "Scan not found for this account." }, { status: 404 });
  const token = crypto.randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  try { await createShare(token, scan.scan_id, scan.report, expiresAt); return NextResponse.json({ token, expiresAt }); }
  catch (error) { console.error("Share creation failed:", error); return NextResponse.json({ error: "Unable to create share report." }, { status: 503 }); }
}
