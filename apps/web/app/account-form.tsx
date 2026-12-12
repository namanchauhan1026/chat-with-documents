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

  return (
    <>
      <header className="flex min-w-0 shrink-0 items-center justify-between gap-3 border-b border-line bg-white px-4 py-3 sm:px-7">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent text-xs font-bold tracking-wide text-white">VL</span>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold tracking-tight sm:text-base">ViralLens</h1>
            <p className="truncate text-xs text-muted">Chat with your documents</p>
          </div>
        </div>
        {user && (
          <div className="flex min-w-0 items-center gap-3">
            <p className="hidden truncate text-sm text-muted sm:block" title={user.email}>{user.email}</p>
            <button className="quiet-button shrink-0" type="button" disabled={pending} onClick={signOut}>
              Sign out
            </button>
          </div>
        )}
      </header>

      {loading ? <p className="p-6 text-center text-muted" role="status">Checking your session…</p> : user ? (
        <>
          {error && <p className="shrink-0 bg-red-50 px-4 py-2 text-sm text-red-800" role="alert">{error}</p>}
          <DocumentWorkspace key={user.id} onSessionExpired={sessionExpired} />
        </>
      ) : (
        <div className="workspace-scroll chat-welcome flex-1 px-4 py-8 sm:py-16">
          <section className="panel mx-auto max-w-md p-6 shadow-sm sm:p-8" aria-labelledby="account-heading">
            <h2 id="account-heading" className="text-2xl font-semibold tracking-tight">
              {mode === 'signup' ? 'Create an account' : 'Sign in'}
            </h2>
            <form className="mt-5 space-y-4" onSubmit={submit}>
              <label className="block text-sm font-medium">
                Email
                <input className="field" name="email" type="email" autoComplete="email" maxLength={254} required />
              </label>
              <label className="block text-sm font-medium">
                Password
                <input className="field" name="password" type="password" minLength={12} maxLength={128} required
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
                {mode === 'signup' && <span className="mt-2 block font-normal text-muted">At least 12 characters.</span>}
              </label>
              {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
              <button className="primary-button w-full" disabled={pending}>
                {mode === 'signup' ? 'Create account' : 'Sign in'}
              </button>
              <button className="text-link block text-sm" type="button" disabled={pending}
                onClick={() => {
                  setMode(mode === 'signup' ? 'login' : 'signup');
                  setError('');
                }}>
                {mode === 'signup' ? 'Already have an account? Sign in' : 'Create an account'}
              </button>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
