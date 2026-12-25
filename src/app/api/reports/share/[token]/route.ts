import { NextRequest, NextResponse } from "next/server";
import { requireSameOrigin, requireUser } from "@/lib/auth";
import { revokeShare } from "@/lib/db";

export async function DELETE(req: NextRequest, context: { params: Promise<{ token: string }> }) {
  const originError = requireSameOrigin(req);
  if (originError) return originError;

  const auth = await requireUser();
  if (auth.response) return auth.response;

  const { token } = await context.params;
  try {
    const revoked = await revokeShare(token, auth.user!.id);
    return NextResponse.json({ revoked: revoked === true });
  } catch {
    return NextResponse.json({ error: "Unable to revoke share report." }, { status: 503 });
  }
}
