import React, { useState } from 'react';
import { Activity, Check, ShieldCheck } from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { useActionCooldowns } from '../hooks/useActionCooldown';
import { GoogleSignInButton } from './GoogleSignInButton';

const SIGNUP_COOLDOWN_KEYS = ['auth_google'] as const;

export const SignupPage: React.FC = () => {
  const { loginWithGoogle, authLoading, navigate, setLoginModalOpen } = usePanel();
  const [form, setForm] = useState({
    username: '',
    whatsapp: '',
    firstName: '',
    lastName: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [googleError, setGoogleError] = useState('');
  const { getRemaining, consume } = useActionCooldowns(SIGNUP_COOLDOWN_KEYS);

  const googleCooldown = getRemaining('auth_google');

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

  const handleGoogleCreate = async () => {
    if (form.whatsapp.trim()) {
      const digits = form.whatsapp.replace(/\D/g, '');
      if (digits.length < 8 || digits.length > 15) {
        setErrors({ whatsapp: 'Enter a valid WhatsApp number (8–15 digits) or leave blank.' });
        return;
      }
    }
    const check = consume('auth_google');
    if (!check.allowed) {
      setGoogleError(check.message || 'Please wait before trying Google sign-in again.');
      return;
    }
    setGoogleError('');
    const res = await loginWithGoogle({
      username: form.username.trim() || undefined,
      whatsapp: form.whatsapp.trim() || undefined,
      firstName: form.firstName.trim() || undefined,
      lastName: form.lastName.trim() || undefined,
    });
    if (!res.ok) {
      setGoogleError(res.error || 'Unable to sign in with Google.');
      return;
    }
    navigate('/dashboard');
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-24 lg:py-12">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
        {/* Left Benefits Panel (shown below form on small screens) */}
        <div className="order-2 lg:order-1 lg:col-span-5 rounded-3xl border border-violet-100 bg-gradient-to-b from-violet-50 to-indigo-50/60 p-6 sm:p-8 flex flex-col justify-between">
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
              <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-slate-900 leading-tight">
                Manage your social campaigns with <span className="text-violet-600">PulseSMM.</span>
              </h1>
              <p className="text-sm text-slate-600 mt-3 leading-relaxed">
                Create a verified account to unlock the ordering dashboard, full service catalog, real-time tracking, and API keys.
              </p>
            </div>

            <div className="space-y-3">
              {[
                { title: 'Centralized order dashboard', desc: 'Place single, drip-feed, and mass orders after signing in.' },
                { title: 'Server-verified INR wallet', desc: 'Automatic FamGateway UPI QR credits with permanent database history.' },
                { title: 'Reseller REST API v2', desc: 'Connect child panels or custom integrations with your API key.' },
                { title: 'Live status & tracking', desc: 'Monitor every order and request refills or cancellations easily.' },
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

        {/* Right Form Card (first on mobile for instant action) */}
        <div className="order-1 lg:order-2 lg:col-span-7 rounded-3xl border border-slate-200 bg-white p-6 sm:p-10 shadow-sm flex flex-col justify-center">
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900">Create your account</h2>
          <p className="text-sm text-slate-500 mt-1">
            Add optional profile details below and continue with Google to activate your verified PulseSMM wallet.
          </p>

          <div className="space-y-4 mt-6">
            <div>
              <label htmlFor="su-username" className="block text-xs font-bold text-slate-700 mb-1.5">
                Preferred Display Handle (Optional)
              </label>
              <input
                id="su-username"
                type="text"
                value={form.username}
                onChange={(e) => update('username', e.target.value)}
                placeholder="your_username"
                className="w-full min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>

            <div>
              <label htmlFor="su-whatsapp" className="block text-xs font-bold text-slate-700 mb-1.5">
                WhatsApp Number for Order Alerts (Optional)
              </label>
              <input
                id="su-whatsapp"
                type="tel"
                inputMode="tel"
                value={form.whatsapp}
                onChange={(e) => update('whatsapp', e.target.value)}
                placeholder="+91 9876543210"
                className={`w-full min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm rounded-xl border focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                  errors.whatsapp ? 'border-red-400 bg-red-50/30' : 'border-slate-200'
                }`}
              />
              {errors.whatsapp && <p className="text-xs text-red-600 mt-1">{errors.whatsapp}</p>}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="su-first" className="block text-xs font-bold text-slate-700 mb-1.5">
                  First Name (Optional)
                </label>
                <input
                  id="su-first"
                  type="text"
                  value={form.firstName}
                  onChange={(e) => update('firstName', e.target.value)}
                  placeholder="First name"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
              </div>
              <div>
                <label htmlFor="su-last" className="block text-xs font-bold text-slate-700 mb-1.5">
                  Last Name (Optional)
                </label>
                <input
                  id="su-last"
                  type="text"
                  value={form.lastName}
                  onChange={(e) => update('lastName', e.target.value)}
                  placeholder="Last name"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
              </div>
            </div>

            {googleError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
                {googleError}
              </div>
            )}

            <GoogleSignInButton
              label="Create Account & Continue with Google"
              loading={authLoading}
              cooldownSeconds={googleCooldown}
              onClick={handleGoogleCreate}
            />

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 flex items-start gap-2.5 text-xs text-slate-600">
              <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Signing in with Google ties your deposits, orders, and API key to a verified Firebase account so funds never get lost on browser changes.
              </span>
            </div>
          </div>

          <p className="text-center text-xs text-slate-500 mt-6">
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
