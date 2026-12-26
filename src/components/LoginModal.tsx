import React, { useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { useActionCooldowns } from '../hooks/useActionCooldown';
import { GoogleSignInButton } from './GoogleSignInButton';

const LOGIN_COOLDOWN_KEYS = ['auth_google'] as const;

export const LoginModal: React.FC = () => {
  const {
    loginModalOpen,
    setLoginModalOpen,
    loginWithGoogle,
    authLoading,
    navigate,
  } = usePanel();
  const [error, setError] = useState('');
  const { getRemaining, consume } = useActionCooldowns(LOGIN_COOLDOWN_KEYS);

  if (!loginModalOpen) return null;

  const googleCooldown = getRemaining('auth_google');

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

  return (
    <div
      className="anim-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 lg:backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-modal-title"
    >
      <div className="anim-modal-enter w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="px-5 sm:px-6 py-4 sm:py-5 border-b border-slate-100 flex items-center justify-between gap-3">
          <div>
            <h2 id="login-modal-title" className="text-lg sm:text-xl font-extrabold text-slate-900">
              Sign in to PulseSMM
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Verified Google sign-in protects your wallet balance and order history
            </p>
          </div>
          <button
            type="button"
            onClick={() => setLoginModalOpen(false)}
            className="anim-press h-11 w-11 inline-flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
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

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 flex items-start gap-2.5 text-xs text-slate-600">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Your INR wallet balance, FamGateway UPI deposits, and order history stay permanently synced across refreshes and devices with Firebase Authentication.
            </span>
          </div>

          {googleCooldown > 0 && (
            <p className="text-[11px] text-amber-700 text-center tabular-nums">
              Cooldown active — please wait {googleCooldown}s before retrying.
            </p>
          )}

          <p className="text-center text-xs text-slate-500 pt-1">
            New to PulseSMM?{' '}
            <button
              type="button"
              onClick={() => {
                setLoginModalOpen(false);
                navigate('/signup');
              }}
              className="font-semibold text-violet-700 hover:underline cursor-pointer"
            >
              Create account with profile details
            </button>
          </p>
        </div>
      </div>
    </div>
  );
};
