import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { enqueueJob, databaseEnabled } from "@/lib/db";
import { getOptionalUser, requireSameOrigin } from "@/lib/auth";

const BodySchema = z.object({ repoUrl: z.string().trim().min(1, "repoUrl is required").max(500, "repoUrl is too long").regex(/^https:\/\/github\.com\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+(?:\.git)?\/?$/, "Only public GitHub repository URLs are supported.") });

export async function POST(req: NextRequest) {
  const originError = requireSameOrigin(req); if (originError) return originError;
  const auth = await getOptionalUser(); if (auth.response) return auth.response;
  if (!databaseEnabled()) return NextResponse.json({ error: "Background scanning is unavailable because the database is not configured." }, { status: 503 });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  try {
    const job = await enqueueJob("scan", auth.user?.id ?? null, { repoUrl: parsed.data.repoUrl });
    return NextResponse.json({ jobId: job.job_id, status: job.status }, { status: 202 });
  } catch (error) {
    console.error("Unable to queue scan:", error);
    return NextResponse.json({ error: error instanceof Error && error.message.includes("SHIPCHECK_RATE_LIMIT") ? "ShipCheck job limit reached. Wait before submitting more work." : "Unable to queue the scan. Please try again." }, { status: error instanceof Error && error.message.includes("SHIPCHECK_RATE_LIMIT") ? 429 : 503 });
  }
}
