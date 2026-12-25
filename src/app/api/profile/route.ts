import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSameOrigin, requireUser } from "@/lib/auth";
import { isUsername, normalizeUsername } from "@/lib/usernames";

const Schema = z.object({ username: z.string(), email: z.string().email(), github: z.string().url().max(300).optional().or(z.literal("")) });

export async function PATCH(req: NextRequest) {
  const originError = requireSameOrigin(req); if (originError) return originError;
  const auth = await requireUser(); if (auth.response) return auth.response;
  const parsed = Schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid profile data." }, { status: 400 });
  const { github } = parsed.data;
  const username = normalizeUsername(parsed.data.username);
  if (!isUsername(username)) return NextResponse.json({ error: "Username must be 2–39 lowercase letters, numbers, _ or -." }, { status: 400 });
  const claim = await auth.supabase.rpc('claim_shipcheck_username', { p_username: username });
  if (claim.error) {
    if (claim.error.code === '23505' || /SHIPCHECK_USERNAME_TAKEN/i.test(claim.error.message)) return NextResponse.json({ error: "That username is unavailable." }, { status: 409 });
    return NextResponse.json({ error: "Unable to reserve username." }, { status: 503 });
  }
  const { data, error } = await auth.supabase.auth.updateUser({ data: { username, github: github || "" } });
  if (error || !data.user) return NextResponse.json({ error: "Unable to update profile." }, { status: 400 });
  return NextResponse.json({ user: { id: data.user.id, email: data.user.email, username: data.user.user_metadata?.username ?? "", github: data.user.user_metadata?.github ?? "" } });
}
