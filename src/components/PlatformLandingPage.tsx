import React from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, Lock } from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { PLATFORM_PAGES } from '../data/siteContent';
import type { PlatformPageConfig } from '../types/smm';
import { formatCurrency, getServicePricingSummary } from '../utils/panelLogic';
import { OfferPrice } from './OfferPrice';

const PLATFORM_SWITCH_LINKS = [
  { label: 'Instagram', href: '/instagram-smm-panel' },
];

export const PlatformLandingPage: React.FC<{ slug?: string; config?: PlatformPageConfig }> = ({ slug, config: explicitConfig }) => {
  const { user, navigate, currency, setLoginModalOpen, catalogServices } = usePanel();
  const [openFaq, setOpenFaq] = React.useState<number | null>(0);
  const config =
    explicitConfig ||
    (slug ? PLATFORM_PAGES[slug === '/youtube-views' ? '/youtube-smm-panel' : slug] : undefined) ||
    PLATFORM_PAGES['/instagram-smm-panel'];
  const matchingServices = catalogServices.filter((s) => s.platform === config.platform);

  const handleOrderAction = (svcId?: number) => {
    if (!user) {
      setLoginModalOpen(true);
      return;
    }
    navigate(svcId ? `/dashboard?tab=new&service=${svcId}` : '/dashboard?tab=new');
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-12">
      {/* Top Sub-Nav */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => navigate(user ? '/dashboard' : '/')}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-violet-700 cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>{user ? 'Back to Dashboard' : 'Back to Home'}</span>
        </button>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {PLATFORM_SWITCH_LINKS.map((link) => {
            const active = link.href === config.slug;
            return (
              <button
                key={link.href}
                type="button"
                onClick={() => navigate(link.href)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-violet-600 text-white'
                    : 'bg-white border border-slate-200 text-slate-700 hover:border-violet-300'
                }`}
              >
                {link.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Hero Split */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-10 space-y-6">
        <div className="max-w-3xl space-y-5">
          <div className={`inline-flex items-center gap-2 text-xs font-bold ${config.accentText}`}>
            <span>{config.platform} Services · PulseSMM</span>
          </div>

          <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900 leading-[1.08]">
            {config.titlePrefix}{' '}
            <span className={config.accentText}>{config.titleHighlight}</span>{' '}
            {config.titleSuffix}
          </h1>

          <p className="text-base text-slate-600 leading-relaxed max-w-2xl">{config.description}</p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            {user ? (
              <button
                type="button"
                onClick={() => handleOrderAction(matchingServices[0]?.id)}
                className={`inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white text-sm font-bold transition-colors cursor-pointer ${config.accentBg}`}
              >
                <span>Open Dashboard</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/signup')}
                  className={`inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white text-sm font-bold transition-colors cursor-pointer ${config.accentBg}`}
                >
                  <span>Create Account</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLoginModalOpen(true)}
                  className="px-6 py-3 rounded-xl border border-slate-300 text-sm font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  Sign In
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* What is section */}
      <section className="rounded-2xl border border-violet-100 bg-violet-50/50 p-6 sm:p-8">
        <h2 className="text-2xl font-extrabold text-slate-900">{config.whatIsTitle}</h2>
        <p className="text-sm sm:text-base text-slate-700 mt-2.5 leading-relaxed max-w-4xl">
          {config.whatIsBody}
        </p>
      </section>

      {/* Feature Triad */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {config.features.map((f) => (
          <div key={f.title} className="rounded-2xl border border-slate-200 bg-white p-6">
            <span className={`inline-flex h-8 w-8 rounded-lg items-center justify-center mb-3 ${config.accentSoft}`}>
              <Check className="h-4 w-4" />
            </span>
            <h3 className="text-base font-extrabold text-slate-900">{f.title}</h3>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{f.body}</p>
          </div>
        ))}
      </section>

      {/* Services Table (Rates hidden until signed in) */}
      <section id="services-list" className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="p-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-extrabold text-slate-900">
              {config.platform} Services
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {user
                ? 'Select any service below to order directly from your dashboard.'
                : 'See live prices per 1,000 and the minimum amount required before signing in to order.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/services')}
            className="text-xs font-bold text-violet-700 hover:underline cursor-pointer"
          >
            View All Services
          </button>
        </div>
        <div className="md:hidden divide-y divide-slate-100">
          {matchingServices.map((svc) => {
            const pricing = getServicePricingSummary(svc);
            return (
              <button
                key={svc.id}
                type="button"
                onClick={() => handleOrderAction(svc.id)}
                className="w-full text-left p-4 flex items-center justify-between gap-3 active:bg-violet-50/70 cursor-pointer"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 text-xs font-mono font-bold text-violet-700">
                    <span>#{svc.id}</span>
                    <span className="font-sans text-emerald-700">{svc.refillLabel}</span>
                  </div>
                  <div className="text-sm font-bold text-slate-900 leading-snug">{svc.name}</div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    Min {svc.min.toLocaleString()} · {formatCurrency(pricing.ratePer1kInr, currency)} / 1k
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-2">
                  <OfferPrice
                    priceInr={pricing.minOrderPriceInr}
                    currency={currency}
                    size="sm"
                    layout="stacked"
                    align="right"
                    priceClassName="text-violet-700"
                  />
                  <ArrowRight className="h-4 w-4 text-violet-600" aria-hidden="true" />
                </div>
              </button>
            );
          })}
        </div>
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50 text-xs font-bold text-slate-500 border-b border-slate-200">
                <th className="py-3 px-5">ID</th>
                <th className="py-3 px-5">Service</th>
                <th className="py-3 px-5 text-right">Starting Min Order</th>
                <th className="py-3 px-5 text-right">Price / 1,000</th>
                <th className="py-3 px-5 text-right">Min / Max</th>
                <th className="py-3 px-5">Warranty</th>
                <th className="py-3 px-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {matchingServices.map((svc) => {
                const pricing = getServicePricingSummary(svc);
                return (
                <tr key={svc.id} className="hover:bg-slate-50/70">
                  <td className="py-3.5 px-5 font-mono text-xs font-bold text-violet-700 tabular-nums">#{svc.id}</td>
                  <td className="py-3.5 px-5 font-semibold text-slate-900">{svc.name}</td>
                  <td className="py-3.5 px-5 text-right whitespace-nowrap">
                    <OfferPrice
                      priceInr={pricing.minOrderPriceInr}
                      currency={currency}
                      size="sm"
                      layout="stacked"
                      align="right"
                      priceClassName="text-violet-700"
                    />
                  </td>
                  <td className="py-3.5 px-5 text-right font-mono tabular-nums whitespace-nowrap">
                    <span className="line-through text-xs text-slate-400 mr-1.5">
                      {formatCurrency(pricing.originalRatePer1kInr, currency)}
                    </span>
                    <span className="font-bold text-slate-900">
                      {formatCurrency(pricing.ratePer1kInr, currency)}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                    {svc.min.toLocaleString()} / {svc.max.toLocaleString()}
                  </td>
                  <td className="py-3.5 px-5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
                    {svc.refillLabel}
                  </td>
                  <td className="py-3.5 px-5 text-right">
                    <button
                      type="button"
                      onClick={() => handleOrderAction(svc.id)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap ${
                        user
                          ? 'bg-violet-600 text-white hover:bg-violet-700'
                          : 'border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100'
                      }`}
                    >
                      {!user && <Lock className="h-3 w-3" />}
                      <span>{user ? 'Order' : 'Sign In'}</span>
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
          {matchingServices.length === 0 && (
            <div className="p-8 text-center space-y-3">
              <p className="text-sm font-bold text-slate-900">
                No {config.platform} services are active in the current catalog
              </p>
              <p className="text-xs text-slate-600 max-w-lg mx-auto">
                Only approved Instagram organic engagement services are open for ordering. Browse active catalog services below.
              </p>
              <button
                type="button"
                onClick={() => navigate('/services')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
              >
                <span>Browse Active Services</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* FAQs */}
      <section className="max-w-3xl space-y-3">
        <h2 className="text-2xl font-extrabold text-slate-900">{config.platform} FAQs</h2>
        {config.faqs.map((faq, idx) => (
          <div key={faq.q} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
              aria-expanded={openFaq === idx}
              className="w-full px-5 py-4 flex items-center justify-between text-left text-sm font-bold text-slate-900 cursor-pointer"
            >
              <span>{faq.q}</span>
              <ChevronDown className={`h-4 w-4 text-slate-500 transition-transform ${openFaq === idx ? 'rotate-180' : ''}`} />
            </button>
            {openFaq === idx && (
              <div className="px-5 pb-4 pt-2 border-t border-slate-100 text-sm text-slate-600">{faq.a}</div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
};
