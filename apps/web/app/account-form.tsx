'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { DocumentWorkspace } from './document-workspace';

interface User {
  id: string;
  email: string;
}

export function AccountForm() {
  const [user, setUser] = useState<User>();
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const sessionExpired = useCallback(() => {
    setUser(undefined);
    setMode('login');
    setError('Your session has expired. Sign in again to continue.');
  }, []);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();

    async function checkSession() {
      try {
        const response = await fetch('/api/auth/me', { signal: controller.signal });
        if (!controller.signal.aborted && response.status === 401) sessionExpired();
      } catch {
        // A connection failure does not end the session.
      }
    }

    const timer = window.setInterval(checkSession, 60_000);
    window.addEventListener('focus', checkSession);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', checkSession);
    };
  }, [user, sessionExpired]);

  useEffect(() => {
    const controller = new AbortController();

    async function restoreSession() {
      try {
        const response = await fetch('/api/auth/me', { signal: controller.signal });
        if (response.ok) {
          const session: { user: User } = await response.json();
          setUser(session.user);
        } else if (response.status !== 401) {
          setError('We couldn’t check your session. Please try again.');
        }
      } catch {
        if (!controller.signal.aborted) setError('We couldn’t check your session. Please try again.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void restoreSession();
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError('');

    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      });

      if (response.status === 429) {
        setError('Too many attempts. Please wait a minute and try again.');
      } else if (response.ok) {
        const session: { user: User } = await response.json();
        setUser(session.user);
      } else if (response.status === 400) {
        setError('Enter a valid email address and a password with at least 12 characters.');
      } else if (response.status === 401) {
        setError('The email or password is incorrect.');
      } else if (response.status === 409) {
        setError('We couldn’t create an account. If you already have one, sign in.');
      } else {
        setError('Something went wrong. Please try again.');
      }
    } catch {
      setError('Couldn’t reach the server. Please try again.');
    } finally {
      setPending(false);
    }
  }

  async function signOut() {
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error('Sign-out failed');
      setUser(undefined);
      setMode('login');
    } catch {
      setError('Couldn’t sign out. Please try again.');
    } finally {
      setPending(false);
    }
  }

  if (loading) return <p className="mt-8 text-slate-600" role="status">Checking your session…</p>;

  const accountPanel = (
    <section className="mt-8 max-w-md rounded-lg border border-slate-200 p-5" aria-label="Account">
      {user ? (
        <div className="space-y-3">
          <p>Signed in as <strong className="break-all">{user.email}</strong></p>
          <button className="underline underline-offset-4" type="button" disabled={pending} onClick={signOut}>
            Sign out
          </button>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <h2 className="text-xl font-semibold">{mode === 'signup' ? 'Create an account' : 'Sign in'}</h2>
          <label className="block">
            Email
            <input className="mt-1 w-full rounded-md border border-slate-300 p-2"
              name="email" type="email" autoComplete="email" maxLength={254} required />
          </label>
          <label className="block">
            Password
            <input className="mt-1 w-full rounded-md border border-slate-300 p-2"
              name="password" type="password" minLength={12} maxLength={128} required
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
            {mode === 'signup' && <span className="mt-1 block text-sm text-slate-600">At least 12 characters.</span>}
          </label>
          <button className="rounded-md bg-slate-900 px-4 py-2 text-white disabled:opacity-60" disabled={pending}>
            {mode === 'signup' ? 'Create account' : 'Sign in'}
          </button>
          <button
            className="block text-sm underline underline-offset-4"
            type="button"
            disabled={pending}
            onClick={() => {
              setMode(mode === 'signup' ? 'login' : 'signup');
              setError('');
            }}
          >
            {mode === 'signup' ? 'Already have an account? Sign in' : 'Create an account'}
          </button>
        </form>
      )}
      {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
    </section>
  );

  return (
    <>
      {accountPanel}
      {user && <DocumentWorkspace key={user.id} onSessionExpired={sessionExpired} />}
    </>
  );
}
