'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [hasRecoverySession, setHasRecoverySession] = useState(false);

  useEffect(() => {
    let alive = true;
    const supabase = createClient();
    supabase.auth.getSession().then(({ data, error }) => {
      if (!alive) return;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHasRecoverySession(Boolean(data.session) && !error);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCheckingSession(false);
      if (!data.session || error) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setError('This reset link is expired, already used, or was opened in a different browser. Request a new reset email.');
      }
    });
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      if (event === 'PASSWORD_RECOVERY' && session) { setHasRecoverySession(true); setError(''); }
    });
    return () => { alive = false; listener.subscription.unsubscribe(); };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    if (!hasRecoverySession) { setError('Your recovery session is no longer valid. Request a new reset email.'); return; }
    if (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
      setError('Use at least 8 characters, including uppercase, lowercase and a number. A symbol is not required.'); return;
    }
    if (password !== confirm) { setError('Passwords do not match.'); return; }
    setBusy(true);
    try {
      const { error } = await createClient().auth.updateUser({ password });
      if (error) { setError(error.message); return; }
      router.replace('/login?password_updated=1');
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to update password. Request a new reset link.');
    } finally { setBusy(false); }
  }

  return <main className="min-h-screen grid place-items-center bg-[#070b10] px-4"><div className="w-full max-w-md rounded-3xl bg-white p-8 text-slate-900 shadow-2xl">
    <h1 className="text-2xl font-bold">Choose a new password</h1><p className="mt-2 text-sm text-slate-500">Use a unique password that you do not use on other websites.</p>
    {checkingSession ? <p className="mt-6 text-sm text-slate-500">Checking your reset link…</p> : !hasRecoverySession ? <>
      {error && <p role="alert" className="mt-5 text-sm text-red-600">{error}</p>}
      <Link href="/auth/forgot-password" className="mt-6 block rounded-lg bg-[#047d02] py-3 text-center font-semibold text-white">Request a new reset email</Link>
    </> : <form onSubmit={submit} className="mt-7 space-y-4">
      <label htmlFor="new-password" className="block text-sm font-medium">New password</label><input id="new-password" type="password" required minLength={8} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="At least 8 characters" className="w-full rounded-lg bg-slate-100 px-4 py-3"/>
      <label htmlFor="confirm-password" className="block text-sm font-medium">Confirm new password</label><input id="confirm-password" type="password" required minLength={8} autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} placeholder="Enter it again" className="w-full rounded-lg bg-slate-100 px-4 py-3"/>
      <p className="text-xs text-slate-500">At least 8 characters, including uppercase, lowercase and a number. No symbol required.</p>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <button disabled={busy} className="w-full rounded-lg bg-[#047d02] py-3 font-semibold text-white disabled:opacity-60">{busy ? 'Updating…' : 'Update password'}</button>
    </form>}
    <Link href="/login" className="mt-6 block text-center text-sm text-slate-500">← Back to login</Link>
  </div></main>;
}
