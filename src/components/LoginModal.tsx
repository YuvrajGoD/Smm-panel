import React, { useState } from 'react';
import { Eye, EyeOff, Lock, User, X } from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { formatCooldownLabel, useActionCooldowns } from '../hooks/useActionCooldown';
import { GoogleSignInButton } from './GoogleSignInButton';

const LOGIN_COOLDOWN_KEYS = ['auth_google', 'auth_login'] as const;

export const LoginModal: React.FC = () => {
  const {
    loginModalOpen,
    setLoginModalOpen,
    loginWithGoogle,
    loginWithCredentials,
    authLoading,
    navigate,
  } = usePanel();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState('');
  const { getRemaining, consume } = useActionCooldowns(LOGIN_COOLDOWN_KEYS);

  if (!loginModalOpen) return null;

  const googleCooldown = getRemaining('auth_google');
  const loginCooldown = getRemaining('auth_login');

  const handleGoogleSignIn = async () => {
    const check = consume('auth_google');
    if (!check.allowed) {
      setError(check.message || 'Please wait before trying Google sign-in again.');
      return;
    }
    setError('');
    const res = await loginWithGoogle();
    if (!res.ok) {
      setError(res.error || 'Unable to sign in with Google.');
      return;
    }
    navigate('/dashboard');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const check = consume('auth_login');
    if (!check.allowed) {
      setError(check.message || 'Please wait before signing in again.');
      return;
    }
    const res = loginWithCredentials(identifier, password);
    if (!res.ok) {
      setError(res.error || 'Unable to sign in.');
      return;
    }
    setError('');
    setIdentifier('');
    setPassword('');
    navigate('/dashboard');
  };

  return (
    <div
      className="anim-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-modal-title"
    >
      <div className="anim-modal-enter w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 id="login-modal-title" className="text-xl font-extrabold text-slate-900">
              Sign in to PulseSMM
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">Sign in to access your dashboard, pricing &amp; orders</p>
          </div>
          <button
            type="button"
            onClick={() => setLoginModalOpen(false)}
            className="anim-press h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
            aria-label="Close login modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {error && (
            <div className="anim-panel-enter rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          <GoogleSignInButton
            label="Continue with Google"
            loading={authLoading}
            cooldownSeconds={googleCooldown}
            onClick={handleGoogleSignIn}
          />

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-slate-200" />
            <span className="shrink mx-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              or local preview login
            </span>
            <div className="flex-grow border-t border-slate-200" />
          </div>
          <p className="text-[11px] text-slate-500 text-center -mt-1">
            Verified UPI QR and checkout payments require Google Sign-In.
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-identifier" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Username or Email
              </label>
              <div className="relative">
                <User className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="Enter username or email"
                  className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-violet-500"
                  autoComplete="username"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="login-password"
                  type={showPass ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-9 pr-10 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-violet-500"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label={showPass ? 'Hide password' : 'Show password'}
                >
                  {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={authLoading || loginCooldown > 0}
              className="anim-press w-full py-2.5 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-semibold hover:from-violet-700 hover:to-indigo-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
            >
              {formatCooldownLabel('Sign In', loginCooldown)}
            </button>
            {(googleCooldown > 0 || loginCooldown > 0) && (
              <p className="text-[11px] text-amber-700 text-center tabular-nums">
                Cooldown active — please wait {Math.max(googleCooldown, loginCooldown)}s before retrying.
              </p>
            )}
          </form>

          <p className="text-center text-xs text-slate-500 pt-1">
            Don&apos;t have an account?{' '}
            <button
              type="button"
              onClick={() => {
                setLoginModalOpen(false);
                navigate('/signup');
              }}
              className="font-semibold text-violet-700 hover:underline cursor-pointer"
            >
              Create account
            </button>
          </p>
        </div>
      </div>
    </div>
  );
};
