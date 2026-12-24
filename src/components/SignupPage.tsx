import React, { useState } from 'react';
import { Activity, ArrowRight, Check, Eye, EyeOff } from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { formatCooldownLabel, useActionCooldowns } from '../hooks/useActionCooldown';
import { validateSignupForm } from '../utils/panelLogic';
import { GoogleSignInButton } from './GoogleSignInButton';

const SIGNUP_COOLDOWN_KEYS = ['auth_google', 'auth_signup'] as const;

export const SignupPage: React.FC = () => {
  const { registerUser, loginWithGoogle, authLoading, navigate, setLoginModalOpen, toast } = usePanel();
  const [form, setForm] = useState({
    username: '',
    email: '',
    whatsapp: '',
    firstName: '',
    lastName: '',
    password: '',
    confirmPassword: '',
  });
  const [showPass, setShowPass] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [googleError, setGoogleError] = useState('');
  const { getRemaining, consume } = useActionCooldowns(SIGNUP_COOLDOWN_KEYS);

  const googleCooldown = getRemaining('auth_google');
  const signupCooldown = getRemaining('auth_signup');

  const handleGoogleSignIn = async () => {
    const check = consume('auth_google');
    if (!check.allowed) {
      setGoogleError(check.message || 'Please wait before trying Google sign-in again.');
      return;
    }
    setGoogleError('');
    const res = await loginWithGoogle();
    if (!res.ok) {
      setGoogleError(res.error || 'Unable to sign in with Google.');
      return;
    }
    navigate('/dashboard');
  };

  const update = (field: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const errs = validateSignupForm(form);
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    const check = consume('auth_signup');
    if (!check.allowed) {
      toast(check.message || 'Please wait before submitting again.', 'error');
      return;
    }
    registerUser({
      username: form.username.trim(),
      email: form.email.trim(),
      whatsapp: form.whatsapp.trim(),
      firstName: form.firstName.trim() || form.username.trim(),
      lastName: form.lastName.trim(),
    });
    navigate('/dashboard');
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-12">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Benefits Panel */}
        <div className="lg:col-span-5 rounded-3xl border border-violet-100 bg-gradient-to-b from-violet-50 to-indigo-50/60 p-8 flex flex-col justify-between">
          <div className="space-y-6">
            <div className="inline-flex items-center gap-2.5">
              <span className="h-9 w-9 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white flex items-center justify-center">
                <Activity className="h-4.5 w-4.5" aria-hidden="true" />
              </span>
              <span className="text-lg font-extrabold text-slate-900">
                Pulse<span className="text-violet-600">SMM</span>
              </span>
            </div>

            <div>
              <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 leading-tight">
                Manage your social campaigns with <span className="text-violet-600">PulseSMM.</span>
              </h1>
              <p className="text-sm text-slate-600 mt-3 leading-relaxed">
                Create an account to unlock the ordering dashboard, full service catalog, real-time tracking, and API keys.
              </p>
            </div>

            <div className="space-y-3">
              {[
                { title: 'Centralized order dashboard', desc: 'Place single, drip-feed, and mass orders after signing in.' },
                { title: 'Live status & tracking', desc: 'Monitor every order and request refills or cancellations easily.' },
                { title: 'Reseller REST API v2', desc: 'Connect child panels or custom integrations with your API key.' },
                { title: 'Flexible payment options', desc: 'Fund your account wallet using UPI, cards, or crypto.' },
              ].map((b) => (
                <div key={b.title} className="rounded-xl bg-white/90 border border-white p-4 flex items-start gap-3">
                  <span className="h-6 w-6 rounded-lg bg-violet-100 text-violet-700 flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <div className="text-sm font-bold text-slate-900">{b.title}</div>
                    <div className="text-xs text-slate-600 mt-0.5">{b.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-6 text-xs text-slate-600">
            Pricing, link submission, and order placement are available inside your dashboard once signed in.
          </div>
        </div>

        {/* Right Form Card */}
        <div className="lg:col-span-7 rounded-3xl border border-slate-200 bg-white p-8 sm:p-10 shadow-sm">
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900">Create your account</h2>
          <p className="text-sm text-slate-500 mt-1">
            Register with Google or fill in your details below to access your dashboard.
          </p>

          <div className="mt-6 space-y-4">
            {googleError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
                {googleError}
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
                or register with form
              </span>
              <div className="flex-grow border-t border-slate-200" />
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 mt-4" noValidate>
            <div>
              <label htmlFor="su-username" className="block text-xs font-bold text-slate-700 mb-1.5">
                Username *
              </label>
              <input
                id="su-username"
                type="text"
                value={form.username}
                onChange={(e) => update('username', e.target.value)}
                placeholder="your_username"
                className={`w-full px-3.5 py-2.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                  errors.username ? 'border-red-400 bg-red-50/30' : 'border-slate-200'
                }`}
              />
              {errors.username && <p className="text-xs text-red-600 mt-1">{errors.username}</p>}
            </div>

            <div>
              <label htmlFor="su-email" className="block text-xs font-bold text-slate-700 mb-1.5">
                Email *
              </label>
              <input
                id="su-email"
                type="email"
                value={form.email}
                onChange={(e) => update('email', e.target.value)}
                placeholder="you@example.com"
                className={`w-full px-3.5 py-2.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                  errors.email ? 'border-red-400 bg-red-50/30' : 'border-slate-200'
                }`}
              />
              {errors.email && <p className="text-xs text-red-600 mt-1">{errors.email}</p>}
            </div>

            <div>
              <label htmlFor="su-whatsapp" className="block text-xs font-bold text-slate-700 mb-1.5">
                WhatsApp *
              </label>
              <input
                id="su-whatsapp"
                type="tel"
                value={form.whatsapp}
                onChange={(e) => update('whatsapp', e.target.value)}
                placeholder="+91 9876543210"
                className={`w-full px-3.5 py-2.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                  errors.whatsapp ? 'border-red-400 bg-red-50/30' : 'border-slate-200'
                }`}
              />
              {errors.whatsapp && <p className="text-xs text-red-600 mt-1">{errors.whatsapp}</p>}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="su-first" className="block text-xs font-bold text-slate-700 mb-1.5">
                  First Name
                </label>
                <input
                  id="su-first"
                  type="text"
                  value={form.firstName}
                  onChange={(e) => update('firstName', e.target.value)}
                  placeholder="First name"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
              </div>
              <div>
                <label htmlFor="su-last" className="block text-xs font-bold text-slate-700 mb-1.5">
                  Last Name
                </label>
                <input
                  id="su-last"
                  type="text"
                  value={form.lastName}
                  onChange={(e) => update('lastName', e.target.value)}
                  placeholder="Last name"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="su-password" className="block text-xs font-bold text-slate-700 mb-1.5">
                  Password *
                </label>
                <div className="relative">
                  <input
                    id="su-password"
                    type={showPass ? 'text' : 'password'}
                    value={form.password}
                    onChange={(e) => update('password', e.target.value)}
                    placeholder="Password"
                    className={`w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                      errors.password ? 'border-red-400 bg-red-50/30' : 'border-slate-200'
                    }`}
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
                {errors.password && <p className="text-xs text-red-600 mt-1">{errors.password}</p>}
              </div>

              <div>
                <label htmlFor="su-confirm" className="block text-xs font-bold text-slate-700 mb-1.5">
                  Confirm Password *
                </label>
                <div className="relative">
                  <input
                    id="su-confirm"
                    type={showConfirm ? 'text' : 'password'}
                    value={form.confirmPassword}
                    onChange={(e) => update('confirmPassword', e.target.value)}
                    placeholder="Confirm password"
                    className={`w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                      errors.confirmPassword ? 'border-red-400 bg-red-50/30' : 'border-slate-200'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                  >
                    {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {errors.confirmPassword && <p className="text-xs text-red-600 mt-1">{errors.confirmPassword}</p>}
              </div>
            </div>

            <button
              type="submit"
              disabled={signupCooldown > 0}
              className="anim-press w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold hover:from-violet-700 hover:to-indigo-700 cursor-pointer mt-2 disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
            >
              <span>{formatCooldownLabel('Create Account', signupCooldown)}</span>
              {signupCooldown <= 0 && <ArrowRight className="h-4 w-4" />}
            </button>
            {signupCooldown > 0 && (
              <p className="text-[11px] text-amber-700 text-center tabular-nums">
                Registration cooldown active — please wait {signupCooldown}s before trying again.
              </p>
            )}
          </form>

          <p className="text-center text-xs text-slate-500 mt-5">
            Already have an account?{' '}
            <button
              type="button"
              onClick={() => setLoginModalOpen(true)}
              className="font-bold text-violet-700 hover:underline cursor-pointer"
            >
              Sign in
            </button>
          </p>
        </div>
      </div>
    </div>
  );
};
