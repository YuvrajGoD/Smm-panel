import React, { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Play,
  ShieldCheck,
  X,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { auth } from '../lib/firebase';
import { formatCooldownLabel, useActionCooldown } from '../hooks/useActionCooldown';
import { ASSETS, FAQ_CATEGORIES, FAQ_ITEMS, SLA_MATRIX, VIDEO_TUTORIALS } from '../data/siteContent';

export const TermsPolicyPage: React.FC<{ heading?: string }> = ({ heading = 'Terms of Service & Policies' }) => {
  const { navigate } = usePanel();
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-10 space-y-4">
        <div className="text-xs font-semibold text-violet-700">Legal &amp; Regulatory Framework · Last Updated March 2026</div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">{heading}</h1>
        <p className="text-sm sm:text-base text-slate-600 max-w-3xl leading-relaxed">
          Guidelines governing wholesale service usage, REST API dispatch rules, Support Ticket review policies, refill warranties, and data privacy across the PulseSMM infrastructure.
        </p>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-4">
          {[
            { label: 'Average Dispatch SLA', value: '< 2.4s Automated' },
            { label: 'Refunds & Disputes', value: 'Manual Ticket Review' },
            { label: 'Refill Warranty', value: '30–365 Days / Life' },
            { label: 'Data Protection', value: '256-Bit SSL Encrypted' },
          ].map((k) => (
            <div key={k.label} className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500">{k.label}</div>
              <div className="text-xs font-bold text-slate-900 mt-0.5">{k.value}</div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 pt-3 text-xs font-bold">
          {[
            ['#terms-general', '01. General Terms'],
            ['#service-delivery', '02. Service Delivery'],
            ['#refund-policy', '03. Refunds & Refills'],
            ['#privacy-policy', '04. Privacy'],
            ['#api-reseller-terms', '05. API Rules'],
            ['#disclaimers', '06. Jurisdiction'],
            ['#sla-matrix', 'SLA Matrix'],
          ].map(([href, label]) => (
            <a key={href} href={href} className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:border-violet-300 hover:text-violet-700">
              {label}
            </a>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section id="terms-general" className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-xl font-extrabold text-slate-900">01. General Terms of Service</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            By registering, funding an account, or placing orders on PulseSMM (or via its reseller API), you agree to abide by these terms. Users must be 18+ or hold guardian consent and are responsible for keeping login credentials and API keys secure.
          </p>
        </section>

        <section id="service-delivery" className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-xl font-extrabold text-slate-900">02. Service Delivery &amp; Speed SLAs</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Estimated start times and daily speeds are operational benchmarks. Submit public, accurately formatted URLs and avoid placing duplicate simultaneous orders for the same link across panels to guarantee accurate start count tracking.
          </p>
        </section>

        <section id="refund-policy" className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-xl font-extrabold text-slate-900">03. Refunds, Cancellations &amp; Refill Warranty</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            No automatic refunds or self-service order cancellations are issued. If an order fails upstream, finishes partially, or requires review, please open a Support Ticket with your Order ID. Authorized admins review each case and apply audited manual wallet adjustments where appropriate. Deposited gateway funds are dedicated to service consumption and non-reversible.
          </p>
        </section>

        <section id="privacy-policy" className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-xl font-extrabold text-slate-900">04. Privacy &amp; Data Protection</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Account sign-in is handled through Firebase Authentication (Google Sign-In); payment credentials and UPI PINs are processed solely by FamGateway and never stored by PulseSMM. We retain only necessary profile identifiers, deposit references, and submitted public links, and never request social media passwords or 2FA codes. Customer data is not sold. Under India&apos;s Digital Personal Data Protection (DPDP) Act 2023 principles, users may request access to or deletion of personal account data via our support desk, subject to mandatory financial record retention requirements.
          </p>
        </section>

        <section id="api-reseller-terms" className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-xl font-extrabold text-slate-900">05. Wholesale API &amp; Reseller Rules</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            REST API v2 supports up to 120 requests per minute per IP with batch polling endpoints (up to 100 order IDs per call). Use batch endpoints and sensible polling intervals (&gt;60s) to avoid automated rate limiting.
          </p>
        </section>

        <section id="disclaimers" className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-xl font-extrabold text-slate-900">06. Liabilities &amp; Jurisdiction</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Third-party social networks update ranking algorithms independently. PulseSMM operates under the laws of India with exclusive jurisdiction in Jind, Haryana, India.
          </p>
        </section>
      </div>

      <section id="sla-matrix" className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="p-6 border-b border-slate-100">
          <h2 className="text-xl font-extrabold text-slate-900">Platform SLA &amp; Guarantee Operational Matrix</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50 text-xs font-bold text-slate-500 border-b border-slate-200">
                <th className="py-3 px-5">Platform Category</th>
                <th className="py-3 px-5">Start Speed SLA</th>
                <th className="py-3 px-5">Daily Capacity</th>
                <th className="py-3 px-5">Refill Warranty</th>
                <th className="py-3 px-5">Cancel Policy</th>
                <th className="py-3 px-5">Refund Trigger</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {SLA_MATRIX.map((r) => (
                <tr key={r.platform}>
                  <td className="py-3.5 px-5 font-bold text-slate-900">{r.platform}</td>
                  <td className="py-3.5 px-5 text-slate-600 font-mono text-xs">{r.start}</td>
                  <td className="py-3.5 px-5 text-slate-600 font-mono text-xs">{r.capacity}</td>
                  <td className="py-3.5 px-5 text-emerald-700 font-semibold text-xs">{r.warranty}</td>
                  <td className="py-3.5 px-5 text-slate-600 text-xs">{r.cancel}</td>
                  <td className="py-3.5 px-5 text-violet-700 font-semibold text-xs">{r.refund}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="rounded-2xl bg-gradient-to-r from-violet-700 to-indigo-700 text-white p-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-xl font-extrabold">Ready to Scale Your Brand with Confidence?</h3>
          <p className="text-sm text-violet-100 mt-1">Join creators, agencies, and resellers on India&apos;s wholesale SMM network.</p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/signup')}
          className="px-6 py-3 rounded-xl bg-white text-violet-700 text-sm font-bold hover:bg-violet-50 cursor-pointer"
        >
          Create Free Account
        </button>
      </div>
    </div>
  );
};

export const AboutPage: React.FC = () => {
  const { navigate } = usePanel();
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 space-y-10">
      <div className="space-y-4">
        <div className="text-xs font-bold text-violet-700">About PulseSMM</div>
        <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900">
          Direct Wholesale Infrastructure Built for Resellers &amp; Brands
        </h1>
        <p className="text-base text-slate-600 leading-relaxed max-w-3xl">
          Headquartered in Jind, Haryana, PulseSMM has been powering automated social media campaigns since 2021. We connect creators, marketing agencies, and independent panel owners directly to Tier-1 delivery routes with zero middleman markups.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {[
          { val: '500,000+', lbl: 'Registered Users Worldwide' },
          { val: '50,000+', lbl: 'Automated Orders Dispatched Daily' },
          { val: '99.98%', lbl: 'Annual Server & API Uptime' },
        ].map((item) => (
          <div key={item.lbl} className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="text-3xl font-extrabold text-violet-700 font-mono tabular-nums">{item.val}</div>
            <div className="text-sm font-semibold text-slate-700 mt-1">{item.lbl}</div>
          </div>
        ))}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-8 flex flex-col sm:flex-row items-center gap-6">
        <img
          src={ASSETS.authorSarthak}
          alt="Sarthak Singla"
          width={96}
          height={96}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-24 w-24 rounded-2xl object-cover border border-slate-200 shrink-0"
        />
        <div>
          <h2 className="text-xl font-extrabold text-slate-900">Leadership &amp; Growth Strategy</h2>
          <p className="text-sm text-slate-600 mt-2 leading-relaxed">
            Led by Head of Indian Digital Strategy <strong className="text-slate-900">Sarthak Singla</strong>, our engineering and support teams operate 24/7 to keep API endpoints stable, pricing transparent, and customer support genuinely responsive.
          </p>
          <button
            type="button"
            onClick={() => navigate('/author-sarthak-singla')}
            className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-violet-700 hover:underline cursor-pointer"
          >
            Read full profile <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};

export const ContactPage: React.FC = () => {
  const { toast, user, navigate, setLoginModalOpen } = usePanel();
  const [name, setName] = useState(user ? `${user.firstName} ${user.lastName}`.trim() || user.username : '');
  const [email, setEmail] = useState(user?.email || '');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedId, setSubmittedId] = useState<number | null>(null);
  const [formError, setFormError] = useState('');
  const contactCooldown = useActionCooldown('contact_submit');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (name.trim().length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || message.trim().length < 10) {
      const msg = 'Enter your name, a valid email, and a message (at least 10 characters).';
      setFormError(msg);
      toast(msg, 'error');
      return;
    }
    const check = contactCooldown.consume();
    if (!check.allowed) {
      toast(check.message || 'Please wait before sending another message.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const fbUser = auth.currentUser;
      if (fbUser && fbUser.emailVerified) {
        const token = await fbUser.getIdToken().catch(() => '');
        if (token) headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          message: message.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { inquiryId?: number; error?: string };
      if (!res.ok || !data.inquiryId) {
        const msg = data.error || 'Unable to submit inquiry right now.';
        setFormError(msg);
        toast(msg, 'error');
        return;
      }
      setSubmittedId(data.inquiryId);
      toast(`Inquiry #${data.inquiryId} saved. Our team will respond via email.`);
    } catch {
      const msg = 'Network error while submitting your message.';
      setFormError(msg);
      toast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 grid grid-cols-1 lg:grid-cols-12 gap-8">
      <div className="lg:col-span-5 space-y-5">
        <div className="text-xs font-bold text-violet-700">Support Desk</div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">Contact PulseSMM</h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          Send a general inquiry using the form—every submission is stored in our support queue for review. For existing wallet deposits or campaign order questions, open a tracked ticket directly inside your dashboard.
        </p>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="text-xs font-extrabold text-slate-900">Existing Account Support</div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Dashboard support tickets link directly to your account UID and order ID for faster troubleshooting.
          </p>
          <button
            type="button"
            onClick={() => (user ? navigate('/dashboard?tab=tickets') : setLoginModalOpen(true))}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-violet-600 transition-colors cursor-pointer"
          >
            <span>{user ? 'Open Dashboard Support Ticket' : 'Sign In to Open Ticket'}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
        {submittedId ? (
          <div className="py-10 text-center space-y-3">
            <ShieldCheck className="h-12 w-12 text-emerald-600 mx-auto" />
            <div className="text-xs font-mono font-bold text-emerald-700">Reference #{submittedId}</div>
            <h2 className="text-xl font-extrabold text-slate-900">Inquiry Saved Successfully</h2>
            <p className="text-sm text-slate-600">
              We recorded your message in our support queue and will reply to <strong className="text-slate-900">{email}</strong>.
            </p>
            <button
              type="button"
              onClick={() => {
                setSubmittedId(null);
                setMessage('');
              }}
              className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Send another message
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {formError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
                {formError}
              </div>
            )}
            <div>
              <label htmlFor="c-name" className="block text-xs font-bold text-slate-700 mb-1.5">Full Name</label>
              <input
                id="c-name"
                type="text"
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>
            <div>
              <label htmlFor="c-email" className="block text-xs font-bold text-slate-700 mb-1.5">Email Address</label>
              <input
                id="c-email"
                type="email"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@agency.com"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>
            <div>
              <label htmlFor="c-msg" className="block text-xs font-bold text-slate-700 mb-1.5">Message (min 10 characters)</label>
              <textarea
                id="c-msg"
                rows={5}
                maxLength={4000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Tell us how we can help..."
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>
            <button
              type="submit"
              disabled={submitting || contactCooldown.isCoolingDown}
              className="anim-press w-full py-3 rounded-xl bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
            >
              {submitting ? 'Submitting...' : formatCooldownLabel('Send Message', contactCooldown.remainingSeconds)}
            </button>
            {contactCooldown.isCoolingDown && (
              <p className="text-[11px] text-amber-700 text-center tabular-nums">
                Message cooldown active — wait {contactCooldown.remainingSeconds}s before sending another message.
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
};

export const HowItWorksPage: React.FC = () => {
  const { navigate } = usePanel();
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 space-y-10">
      <div className="text-center max-w-2xl mx-auto space-y-3">
        <div className="text-xs font-bold text-violet-700">4 Simple Steps</div>
        <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900">How PulseSMM Works</h1>
        <p className="text-base text-slate-600">
          From sign-up to automated fulfillment in under two minutes with zero technical friction.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {[
          { step: '01', title: 'Create a Free Account', desc: 'Register in seconds with username, email, and WhatsApp—no verification queues or monthly fees.' },
          { step: '02', title: 'Add Funds Securely', desc: 'Recharge in INR via FamGateway dynamic UPI QR using Paytm, PhonePe, Google Pay, or BHIM UPI with 0% gateway fee.' },
          { step: '03', title: 'Choose Service & Place Order', desc: 'Browse live wholesale services, paste your public target URL, enter quantity (or enable Drip-Feed), and submit.' },
          { step: '04', title: 'Track Live & Auto-Refill', desc: 'Monitor real-time start count, remains, and completion status—plus trigger 1-click refills anytime.' },
        ].map((item) => (
          <div key={item.step} className="rounded-2xl border border-slate-200 bg-white p-6 space-y-2">
            <div className="text-sm font-mono font-extrabold text-violet-600">{item.step}.</div>
            <h2 className="text-xl font-extrabold text-slate-900">{item.title}</h2>
            <p className="text-sm text-slate-600 leading-relaxed">{item.desc}</p>
          </div>
        ))}
      </div>

      <div className="text-center">
        <button
          type="button"
          onClick={() => navigate('/signup')}
          className="px-7 py-3.5 rounded-xl bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 cursor-pointer"
        >
          Start Your First Order
        </button>
      </div>
    </div>
  );
};

export const TutorialsPage: React.FC = () => {
  const [active, setActive] = useState<(typeof VIDEO_TUTORIALS)[number] | null>(null);
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-12 space-y-8">
      <div>
        <div className="text-xs font-bold text-violet-700 mb-1">Video Walkthroughs</div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">PulseSMM Video Tutorials</h1>
        <p className="text-sm sm:text-base text-slate-600 mt-2">
          Step-by-step walkthroughs covering UPI deposits, Mass Orders, Drip-Feed, and Child Panel API integration.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {VIDEO_TUTORIALS.map((vid) => (
          <button
            key={vid.title}
            type="button"
            onClick={() => setActive(vid)}
            className="text-left rounded-2xl border border-slate-200 bg-white overflow-hidden hover:border-violet-300 transition-colors cursor-pointer group"
          >
            <div className="h-40 bg-gradient-to-br from-slate-900 via-violet-950 to-indigo-900 flex items-center justify-center relative">
              <span className="h-12 w-12 rounded-full bg-white/95 text-violet-700 flex items-center justify-center group-hover:scale-105 transition-transform">
                <Play className="h-5 w-5 fill-violet-700 ml-0.5" />
              </span>
              <span className="absolute bottom-3 right-3 px-2 py-0.5 rounded bg-black/70 text-white text-[11px] font-mono">
                {vid.duration}
              </span>
            </div>
            <div className="p-5">
              <div className="text-[11px] font-semibold text-violet-700">{vid.category}</div>
              <h2 className="text-base font-extrabold text-slate-900 mt-1">{vid.title}</h2>
              <p className="text-xs text-slate-600 mt-2 line-clamp-2">{vid.summary}</p>
            </div>
          </button>
        ))}
      </div>

      {active && (
        <div
          className="anim-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="anim-modal-enter w-full max-w-xl rounded-2xl bg-white overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">{active.title}</h3>
              <button
                type="button"
                onClick={() => setActive(null)}
                className="h-8 w-8 rounded-lg hover:bg-slate-100 inline-flex items-center justify-center cursor-pointer"
                aria-label="Close tutorial preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="h-56 rounded-xl bg-slate-900 text-white flex flex-col items-center justify-center p-6 text-center">
                <Play className="h-10 w-10 text-violet-400 mb-3" />
                <div className="text-sm font-bold">{active.title}</div>
                <div className="text-xs text-slate-400 mt-1">Duration: {active.duration} · {active.category}</div>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">{active.summary}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const FaqHubPage: React.FC = () => {
  const [cat, setCat] = useState<(typeof FAQ_CATEGORIES)[number]>('Safety & Benefits');
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-12 space-y-8">
      <div className="text-center space-y-2">
        <div className="text-xs font-bold text-violet-700">Knowledge Base</div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">Indian SMM Panel FAQ</h1>
        <p className="text-sm sm:text-base text-slate-600">Answers covering pricing, UPI deposits, safety protocols, and reseller API automation.</p>
      </div>

      <div className="flex flex-wrap justify-center gap-2">
        {FAQ_CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => {
              setCat(c);
              setOpen(0);
            }}
            className={`px-4 py-2 rounded-lg text-xs font-bold cursor-pointer ${
              cat === c ? 'bg-violet-600 text-white' : 'bg-white border border-slate-200 text-slate-700'
            }`}
          >
            {c}
          </button>
        ))}
      </div>

      <div className="space-y-3">
        {FAQ_ITEMS[cat].map((item, idx) => (
          <div key={item.q} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setOpen(open === idx ? null : idx)}
              aria-expanded={open === idx}
              className="w-full px-5 py-4 flex items-center justify-between text-left text-sm font-bold text-slate-900 cursor-pointer"
            >
              <span>{item.q}</span>
              <ChevronDown className={`h-4 w-4 text-slate-500 transition-transform ${open === idx ? 'rotate-180' : ''}`} />
            </button>
            {open === idx && (
              <div className="anim-panel-enter px-5 pb-4 pt-2 border-t border-slate-100 text-sm text-slate-600 leading-relaxed">{item.a}</div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export const AuthorPage: React.FC = () => {
  const { navigate } = usePanel();
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-12 space-y-8">
      <div className="rounded-3xl border border-slate-200 bg-white p-8 flex flex-col sm:flex-row items-center gap-8">
        <img
          src={ASSETS.authorSarthak}
          alt="Sarthak Singla"
          width={144}
          height={144}
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-36 w-36 rounded-2xl object-cover border border-slate-200 shrink-0"
        />
        <div className="space-y-2 text-center sm:text-left">
          <div className="text-xs font-bold text-violet-700">Verified Expert Strategist</div>
          <h1 className="text-3xl font-extrabold text-slate-900">Sarthak Singla</h1>
          <p className="text-sm font-semibold text-slate-500">Head of Indian Digital Strategy at PulseSMM</p>
          <p className="text-sm text-slate-600 leading-relaxed pt-2">
            Over 8 years of hands-on experience helping Indian creators, e-commerce startups, and digital marketing agencies scale safely on Instagram. Specializes in engagement pacing, retention analytics, and wholesale reseller automation.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => navigate('/blog')}
          className="px-5 py-2.5 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
        >
          Read Articles by Sarthak
        </button>
        <button
          type="button"
          onClick={() => navigate('/services')}
          className="px-5 py-2.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          Explore Recommended Services
        </button>
      </div>
    </div>
  );
};

export const RegionalPage: React.FC<{ region: 'pakistan' | 'turkey' }> = ({ region }) => {
  const { navigate, setCurrency } = usePanel();
  const isPk = region === 'pakistan';

  React.useEffect(() => {
    setCurrency(isPk ? 'PKR' : 'USD');
  }, [isPk, setCurrency]);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 space-y-8">
      <div className="rounded-3xl border border-slate-200 bg-white p-8 sm:p-10 space-y-5">
        <div className="text-xs font-bold text-violet-700">
          {isPk ? 'Pakistan Wholesale Gateway · PKR Supported' : 'Global Reseller Hub · SMM Paneli'}
        </div>
        <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900">
          {isPk
            ? 'Wholesale Ad & Creator Campaigns (PKR Display)'
            : 'Global Social Growth & Creator Reseller Hub'}
        </h1>
        <p className="text-base text-slate-600 leading-relaxed max-w-3xl">
          {isPk
            ? 'View campaign pricing converted live in PKR inside your dashboard. Wallet deposits settle in INR via FamGateway UPI QR.'
            : 'PulseSMM connects international agencies to managed Instagram organic campaigns with multi-currency display in USD, EUR, INR, and PKR.'}
        </p>
        <div className="flex flex-wrap gap-3 pt-2">
          <button
            type="button"
            onClick={() => navigate('/services')}
            className="px-6 py-3 rounded-xl bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 cursor-pointer"
          >
            {isPk ? 'View PKR Rates' : 'View Global Wholesale Rates'}
          </button>
          <button
            type="button"
            onClick={() => navigate('/signup')}
            className="px-6 py-3 rounded-xl border border-slate-300 text-sm font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            Create Free Account
          </button>
        </div>
      </div>
    </div>
  );
};
