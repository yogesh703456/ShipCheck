import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getJob, databaseEnabled } from "@/lib/db";
import { getOptionalUser, requireSameOrigin } from "@/lib/auth";

const IdSchema = z.string().uuid();

export async function GET(req: NextRequest, context: { params: Promise<{ jobId: string }> }) {
  const originError = requireSameOrigin(req); if (originError) return originError;
  const auth = await getOptionalUser(); if (auth.response) return auth.response;
  if (!databaseEnabled()) return NextResponse.json({ error: "Job status is unavailable because the database is not configured." }, { status: 503 });
  const { jobId } = await context.params;
  if (!IdSchema.safeParse(jobId).success) return NextResponse.json({ error: "Invalid job id." }, { status: 400 });
  try {
    const job = await getJob(jobId, auth.user?.id ?? null);
    if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
    return NextResponse.json({ jobId: job.job_id, status: job.status, progress: job.progress, stage: job.stage, result: job.result, error: job.error });
  } catch (error) {
    console.error("Unable to retrieve job:", error);
    return NextResponse.json({ error: "Unable to retrieve job status." }, { status: 503 });
  }
}
