'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { createClient } from '@/lib/supabase/client';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('error') === 'auth_callback') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setError('The previous reset link could not be verified. Request a new link and use the newest email.');
    }
  }, []);
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setInterval(() => setCooldown(value => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  async function submit(e: FormEvent) {
    e.preventDefault(); if (cooldown) return; setBusy(true); setMessage(''); setError('');
    try {
      const { error } = await createClient().auth.resetPasswordForEmail(email.trim().toLowerCase(), {
        redirectTo: `${window.location.origin}/auth/callback?next=/auth/reset-password`,
      });
      if (error) { setError(error.code === 'over_email_send_rate_limit' || /rate limit/i.test(error.message) ? 'Too many email requests. Wait before requesting another reset link.' : 'Unable to send a reset email right now. Please try again later.'); return; }
      setCooldown(60);
      setMessage('If an account exists for this email, a reset link has been sent. Open the newest email in this same browser.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to start password reset.');
    } finally { setBusy(false); }
  }

  return <main className="min-h-screen grid place-items-center bg-[#070b10] px-4"><div className="w-full max-w-md rounded-3xl bg-white p-8 text-slate-900 shadow-2xl">
    <h1 className="text-2xl font-bold">Reset your password</h1><p className="mt-2 text-sm text-slate-500">Enter the email address connected to your ShipCheck account.</p>
    <form onSubmit={submit} className="mt-7 space-y-4"><label htmlFor="reset-email" className="block text-sm font-medium">Email address</label><input id="reset-email" type="email" required autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" className="w-full rounded-lg bg-slate-100 px-4 py-3"/><button disabled={busy || cooldown > 0} className="w-full rounded-lg bg-[#047d02] py-3 font-semibold text-white disabled:opacity-60">{busy ? 'Sending…' : cooldown ? `Try again in ${cooldown}s` : 'Send reset email'}</button></form>
    {message && <p role="status" className="mt-4 text-sm text-emerald-700">{message}</p>}{error && <p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}
    <Link href="/login" className="mt-6 block text-center text-sm text-slate-500">← Back to login</Link>
  </div></main>;
}
