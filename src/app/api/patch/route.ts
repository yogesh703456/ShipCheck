import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { enqueueJob, databaseEnabled, getScan } from "@/lib/db";
import { getOptionalUser, readBoundedJson, requireSameOrigin } from "@/lib/auth";

const BodySchema = z.object({ scanId: z.string().min(8).max(100), findingId: z.string().min(8).max(100), diff: z.string().min(1, "diff is required").max(60_000, "diff is too large") });

export async function POST(req: NextRequest) {
  const originError = requireSameOrigin(req); if (originError) return originError;
  const auth = await getOptionalUser(); if (auth.response) return auth.response;
  if (!databaseEnabled()) return NextResponse.json({ error: "Background patching requires the database to be configured." }, { status: 503 });
  const body = await readBoundedJson(req, 65_536); if (body.response) return body.response;
  const parsed = BodySchema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  if (auth.user) {
    const scan = await getScan(parsed.data.scanId, auth.user.id).catch(() => null);
    if (!scan) return NextResponse.json({ error: "Scan not found for this account." }, { status: 404 });
    if (!scan.report.findings.some(finding => finding.id === parsed.data.findingId)) {
      return NextResponse.json({ error: "Finding not found in this scan." }, { status: 404 });
    }
  }
  try {
    const job = await enqueueJob("patch", auth.user?.id ?? null, parsed.data);
    return NextResponse.json({ jobId: job.job_id, status: job.status }, { status: 202 });
  } catch (error) {
    console.error("Unable to queue patch:", error);
    return NextResponse.json({ error: error instanceof Error && error.message.includes("SHIPCHECK_RATE_LIMIT") ? "ShipCheck job limit reached. Wait before submitting more work." : "Unable to queue the patch. Please try again." }, { status: error instanceof Error && error.message.includes("SHIPCHECK_RATE_LIMIT") ? 429 : 503 });
  }
}
