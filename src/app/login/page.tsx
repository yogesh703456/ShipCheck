"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { signupErrorMessage } from "@/lib/supabase/auth-errors";
import { normalizeUsername } from "@/lib/usernames";

function loginError(error: { message?: string; code?: string }) {
  const code = error.code?.toLowerCase() ?? "";
  const message = error.message?.toLowerCase() ?? "";
  if (code.includes("email_not_confirmed") || message.includes("email not confirmed"))
    return "Confirm your email first. If you cannot find the email, use Resend confirmation email below.";
  if (code.includes("invalid_credentials") || message.includes("invalid login credentials"))
    return "Email or password is incorrect. Sign in with your registered email address, not your username. If you just registered, confirm your email first.";
  if (code.includes("too_many_requests") || message.includes("rate limit"))
    return "Too many attempts. Wait a few minutes and try again.";
  return error.message || "Unable to sign in. Please try again.";
}

export default function LoginPage() {
  const router = useRouter();
  const [register, setRegister] = useState(false);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [confirmationCooldown, setConfirmationCooldown] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("error") === "auth_callback") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setError("That confirmation or recovery link is invalid or expired. Request a fresh email and open the newest link.");
    }
    if (new URLSearchParams(window.location.search).get("password_updated") === "1") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMessage("Password updated successfully. Sign in with your new password.");
    }
    createClient().auth.getUser().then(({ data }) => {
      if (data.user) router.replace("/dashboard");
    });
  }, [router]);
  useEffect(() => {
    if (!confirmationCooldown) return;
    const timer = window.setInterval(() => setConfirmationCooldown(value => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [confirmationCooldown]);

  async function resendConfirmation() {
    if (confirmationCooldown) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const { error } = await createClient().auth.resend({
        type: "signup",
        email: email.trim().toLowerCase(),
        options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=/dashboard` },
      });
      if (error) setError(error.code === "over_email_send_rate_limit" || /rate limit/i.test(error.message) ? "Too many email requests. Wait before requesting another confirmation email." : "Unable to resend confirmation email right now.");
      else { setConfirmationCooldown(60); setMessage("If this email has an unconfirmed account, a new confirmation email has been sent."); }
    } catch {
      setError("Unable to resend confirmation email right now.");
    } finally { setBusy(false); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(""); setMessage(""); setNeedsConfirmation(false);
    const cleanIdentifier = email.trim();
    const cleanEmail = cleanIdentifier.toLowerCase();
    const cleanUsername = normalizeUsername(username);

    if (register && !/^[a-z0-9][a-z0-9_-]{1,38}$/.test(cleanUsername)) {
      setError("Username must be 2–39 characters and use only letters, numbers, _ or -."); return;
    }
    if (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
      setError("Use at least 8 characters with an uppercase letter, a lowercase letter, and a number. A symbol is not required."); return;
    }

    setBusy(true);
    try {
      const supabase = createClient();
      if (register) {
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail, password,
          options: {
            data: { username: cleanUsername, github: "" },
            emailRedirectTo: `${window.location.origin}/auth/callback?next=/dashboard`,
          },
        });
        if (error) { setError(signupErrorMessage(error.message, error.code)); return; }
        if (!data.user || data.user.identities?.length === 0) { setError("An account may already exist for this email. Sign in or reset your password."); return; }
        if (!data.session) setMessage("Account created. Confirm your email using the link we sent, then log in with your email address and password.");
        else { router.replace("/dashboard"); router.refresh(); }
        return;
      }

      if (!cleanIdentifier.includes("@")) {
        const response = await fetch("/api/auth/username-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: cleanIdentifier, password }) });
        if (!response.ok) { const body = await response.json().catch(() => null); setError(body?.error || "Invalid username or password."); return; }
        router.replace("/dashboard"); router.refresh(); return;
      }
      const { data, error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
      if (error || !data.user) {
        const actual = error ?? { message: "Unable to sign in." };
        setError(loginError(actual));
        setNeedsConfirmation(error?.code === "email_not_confirmed" || actual.message?.toLowerCase().includes("email not confirmed") === true);
        return;
      }
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      const next = new URLSearchParams(window.location.search).get("next");
      const safeNext = next?.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
      router.replace(aal?.currentLevel === "aal1" && aal?.nextLevel === "aal2" ? "/auth/mfa" : safeNext);
      router.refresh();
    } catch (reason) {
      setError(register
        ? signupErrorMessage(reason instanceof Error ? reason.message : "Unexpected error.")
        : reason instanceof Error ? reason.message : "Unable to sign in.");
    } finally { setBusy(false); }
  }

  return <main className="min-h-screen grid place-items-center bg-[#070b10] px-4 py-8">
    <div className="grid w-full max-w-4xl overflow-hidden rounded-3xl border border-sc-border bg-white shadow-2xl md:grid-cols-2">
      <div className="hidden min-h-[560px] flex-col items-center justify-center bg-[#02662f] p-10 text-center text-white md:flex">
        <div className="text-4xl font-black">SHIP<span className="text-emerald-200">CHECK</span></div>
        <h1 className="mt-8 text-3xl font-bold">{register ? "Create your account" : "Welcome back"}</h1>
        <p className="mt-3 max-w-xs text-sm text-white/80">{register ? "Create an account with your email address." : "Sign in using your registered email address."}</p>
      </div>
      <div className="min-h-[560px] bg-white p-7 text-slate-800 sm:p-12"><div className="mx-auto max-w-sm">
        <div className="text-center text-3xl font-bold">{register ? "Registration" : "Login"}</div>
        <p className="mt-2 text-center text-sm text-slate-500">Authentication is securely handled by Supabase.</p>
        <form onSubmit={submit} className="mt-8 space-y-5">
          {register && <div><label htmlFor="username" className="mb-1 block text-sm font-medium">Username</label><input id="username" value={username} onChange={e=>setUsername(e.target.value)} placeholder="e.g. yogesh_saini" autoComplete="username" required className="w-full rounded-lg bg-slate-100 px-4 py-3 outline-none focus:ring-2 focus:ring-emerald-600"/><p className="mt-1 text-xs text-slate-500">2–39 lowercase letters, numbers, _ or -.</p></div>}
          <div><label htmlFor="email" className="mb-1 block text-sm font-medium">{register ? "Email address" : "Email address or username"}</label><input id="email" type={register ? "email" : "text"} autoComplete={register ? "email" : "username"} value={email} onChange={e=>setEmail(e.target.value)} placeholder={register ? "you@example.com" : "you@example.com or username"} required className="w-full rounded-lg bg-slate-100 px-4 py-3 outline-none focus:ring-2 focus:ring-emerald-600"/></div>
          <div><label htmlFor="password" className="mb-1 block text-sm font-medium">Password</label><input id="password" type="password" autoComplete={register ? "new-password" : "current-password"} value={password} onChange={e=>setPassword(e.target.value)} placeholder="Password" required minLength={8} className="w-full rounded-lg bg-slate-100 px-4 py-3 outline-none focus:ring-2 focus:ring-emerald-600"/>{register && <p className="mt-1 text-xs text-slate-500">At least 8 characters, including uppercase, lowercase and a number. No symbol required.</p>}</div>
          {!register && <div className="text-right text-sm"><Link href="/auth/forgot-password" className="text-slate-600 hover:text-emerald-700">Forgot password?</Link></div>}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}{message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
          <button disabled={busy} className="w-full rounded-lg bg-[#047d02] py-3 font-semibold text-white disabled:opacity-60">{busy ? "Please wait…" : register ? "Create account" : "Login"}</button>
        </form>
        {!register && needsConfirmation && <button type="button" onClick={resendConfirmation} disabled={busy || confirmationCooldown > 0} className="mt-3 w-full rounded-lg border border-emerald-700 px-4 py-3 text-sm font-semibold text-emerald-800 disabled:opacity-50">{confirmationCooldown ? `Try again in ${confirmationCooldown}s` : "Resend confirmation email"}</button>}
        <button type="button" onClick={()=>{setRegister(!register);setError("");setMessage("");setNeedsConfirmation(false)}} className="mt-6 w-full text-sm text-slate-500">{register ? "Already have an account? Login" : "Don't have an account? Register"}</button>
      </div></div>
    </div>
  </main>;
}
