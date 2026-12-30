import React, { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Headphones,
  MessageCircle,
  Play,
  Heart,
  RefreshCw,
  ShieldCheck,
  Star,
  ThumbsUp,
  Wallet,
  Zap,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { PAYMENT_GATEWAYS, TESTIMONIALS } from '../data/homeContent';
import {
  CURRENCY_RATES,
  calculateCompareAtOriginalPrice,
  formatCurrency,
  getLowestStarterPriceInr,
  getServicePricingSummary,
} from '../utils/panelLogic';
import { InstagramLogo, MoneyAmount } from './BrandIcons';
import { OfferPrice } from './OfferPrice';
import { ScrollReveal } from './ScrollReveal';

const INSTAGRAM_CATEGORIES = [
  {
    name: 'Organic Views',
    desc: 'Fast, steady Instagram video & Reel views with clean pacing.',
    icon: Play,
    href: '/services',
    serviceId: 2068,
  },
  {
    name: 'Organic Likes',
    desc: 'Authentic-looking Instagram post & Reel likes from min 10.',
    icon: Heart,
    href: '/services',
    serviceId: 2726,
  },
  {
    name: 'Custom & Random Comments',
    desc: 'Drive real conversation with custom or random comment packs.',
    icon: MessageCircle,
    href: '/services',
    serviceId: 385,
  },
  {
    name: 'Comment Likes',
    desc: 'Boost top Instagram comments using the full comment URL.',
    icon: ThumbsUp,
    href: '/services',
    serviceId: 2541,
  },
];

const INSTAGRAM_PILLARS = [
  {
    icon: Zap,
    title: 'Fast Automated Dispatch',
    body: 'Orders route immediately after submission with live progress tracking and status updates inside your dashboard.',
  },
  {
    icon: Wallet,
    title: 'Zero-Fee INR Wallet',
    body: 'Fund your PulseSMM wallet using FamGateway dynamic UPI QR (Paytm, PhonePe, Google Pay, and BHIM UPI) with 0% gateway fee.',
  },
  {
    icon: ShieldCheck,
    title: 'Password-Free & Safe',
    body: 'We never ask for your Instagram password or login access. Just share a public post, Reel, or comment link.',
  },
];

const HOME_FAQS = [
  {
    q: 'What is PulseSMM and how does it work?',
    a: 'PulseSMM is a focused Instagram growth panel where creators, businesses, and agencies manage views, likes, custom comments, random comments, and comment likes from a single dashboard.',
  },
  {
    q: 'Where can I view prices and place orders?',
    a: 'Create an account or sign in to view live service rates in your local currency, submit target Instagram links and quantities, fund your wallet, and track order progress in real time.',
  },
  {
    q: 'Is ordering from PulseSMM safe?',
    a: 'Yes. We never request your Instagram password or admin access. All campaigns use public links with steady delivery pacing.',
  },
  {
    q: 'Which platform is supported?',
    a: 'PulseSMM is dedicated exclusively to Instagram growth services—keeping every order fast, reliable, and easy to track inside one clean dashboard.',
  },
  {
    q: 'Which payment methods are supported?',
    a: 'You can add funds in INR inside your dashboard using FamGateway dynamic UPI QR (Paytm, PhonePe, Google Pay, and BHIM UPI) with 0% gateway fee.',
  },
];

const INSTAGRAM_REVIEWS = TESTIMONIALS.filter(
  (t) =>
    /instagram/i.test(`${t.service} ${t.headline} ${t.quote}`) &&
    !/telegram|facebook|tiktok|twitter|linkedin|spotify|youtube|ypp/i.test(
      `${t.service} ${t.headline} ${t.quote}`
    )
);

export const HomePage: React.FC = () => {
  const { navigate, user, currency, catalogServices, setLoginModalOpen } = usePanel();
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const instagramServices = catalogServices.filter((s) => s.platform === 'Instagram').slice(0, 6);
  const starterPriceInr = getLowestStarterPriceInr(
    instagramServices.length > 0 ? instagramServices : catalogServices
  );

  const openServiceOrder = (serviceId?: number) => {
    if (user) {
      navigate(serviceId ? `/dashboard?tab=new&service=${serviceId}` : '/dashboard?tab=new');
    } else {
      setLoginModalOpen(true);
    }
  };

  return (
    <div>
      {/* 1. Hero Split */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-3 pb-8 lg:pt-16 lg:pb-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-12 items-center">
          <div className="lg:col-span-6 space-y-3.5 sm:space-y-6 flex flex-col items-center text-center lg:items-start lg:text-left">
            <div className="anim-rise-in inline-flex items-center justify-center lg:justify-start gap-2.5 text-xs font-bold text-slate-800">
              <InstagramLogo size={22} title="Instagram" />
              <span>
                Focused <span className="ig-gradient-text">Instagram Growth</span> · Starting at{' '}
                {formatCurrency(starterPriceInr, currency)}
              </span>
            </div>

            <h1 className="anim-rise-in anim-stagger-1 text-3xl sm:text-5xl lg:text-[52px] font-extrabold leading-[1.08] tracking-tight text-slate-900">
              Real <span className="ig-gradient-text">Instagram</span> Growth From{' '}
              <span className="text-violet-700">{formatCurrency(starterPriceInr, currency)}</span>
            </h1>

            <p className="anim-rise-in anim-stagger-2 text-sm sm:text-[17px] leading-relaxed text-slate-600 max-w-xl mx-auto lg:mx-0">
              Order starter Instagram views, organic likes, reposts, and comments at{' '}
              <strong className="text-slate-900">50% OFF launch pricing</strong>—with real-time order tracking and 0% fee UPI deposits.
            </p>

            {/* 4 Value Micro-Cards */}
            <div className="anim-rise-in anim-stagger-3 grid grid-cols-2 gap-3 pt-1 w-full">
              {[
                { icon: Zap, title: 'Fast Delivery', sub: 'Automated Dispatch' },
                { icon: RefreshCw, title: 'Live Tracking', sub: 'Real-Time Progress' },
                { icon: Headphones, title: '24/7 Support', sub: 'In-App Ticket Desk' },
                { icon: ShieldCheck, title: 'Secure Payments', sub: 'FamGateway UPI QR' },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="anim-card-lift rounded-xl border border-slate-200 bg-white px-3 py-3 flex flex-col sm:flex-row items-center sm:items-center text-center sm:text-left gap-2 sm:gap-2.5"
                  >
                    <Icon className="h-4 w-4 text-violet-600 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">{item.title}</div>
                      <div className="text-[11px] text-slate-500 truncate">{item.sub}</div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* CTAs */}
            <div className="anim-rise-in anim-stagger-4 flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-center lg:justify-start gap-3 pt-2 w-full sm:w-auto">
              {user ? (
                <button
                  type="button"
                  onClick={() => navigate('/dashboard')}
                  className="anim-press anim-btn-shimmer w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold shadow-md shadow-violet-600/20 hover:from-violet-700 hover:to-indigo-700 cursor-pointer whitespace-nowrap"
                >
                  <span>Open Dashboard</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/signup')}
                    className="anim-press anim-btn-shimmer w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold shadow-md shadow-violet-600/20 hover:from-violet-700 hover:to-indigo-700 cursor-pointer whitespace-nowrap"
                  >
                    <span>Create Account</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoginModalOpen(true)}
                    className="anim-press w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl border border-slate-300 bg-white text-slate-800 text-sm font-bold hover:border-violet-300 hover:text-violet-700 cursor-pointer whitespace-nowrap"
                  >
                    Sign In
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => navigate('/services')}
                className="anim-press w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-3 text-sm font-bold text-violet-700 hover:underline cursor-pointer whitespace-nowrap"
              >
                <InstagramLogo size={16} title="" />
                <span>View Instagram Services</span>
              </button>
            </div>

            <div className="anim-rise-in anim-stagger-5 flex flex-wrap items-center justify-center lg:justify-start gap-3 pt-1 text-xs sm:text-sm text-slate-600">
              <div className="flex items-center gap-1 shrink-0">
                {['AM', 'PS', 'VS', 'SA'].map((init, idx) => (
                  <span
                    key={init}
                    className={`h-8 w-8 shrink-0 rounded-full ring-2 ring-white flex items-center justify-center text-[10px] font-bold text-white leading-none ${
                      idx === 0
                        ? 'ig-gradient-bg'
                        : idx === 1
                          ? 'bg-indigo-600'
                          : idx === 2
                            ? 'bg-emerald-600'
                            : 'bg-sky-600'
                    }`}
                  >
                    {init}
                  </span>
                ))}
              </div>
              <p>
                Trusted by <strong className="text-slate-900">Instagram creators &amp; agencies</strong>
              </p>
            </div>
          </div>

          <div className="lg:col-span-6 anim-rise-in anim-stagger-2 w-full">
            <div className="anim-float-subtle rounded-3xl border border-slate-200/90 bg-white shadow-md lg:shadow-2xl shadow-violet-950/10 overflow-hidden">
              <div className="px-4 sm:px-6 py-4 bg-gradient-to-r from-slate-950 via-violet-950 to-slate-900 text-white flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
                <div className="flex flex-col sm:flex-row items-center gap-3 min-w-0">
                  <InstagramLogo size={36} title="Instagram" className="rounded-xl shadow-md" />
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold truncate">Starter Instagram Pricing</div>
                    <div className="text-[11px] text-violet-200 truncate">
                      {instagramServices.length} live services · 50% OFF vs standard rates
                    </div>
                  </div>
                </div>
                {user ? (
                  <div className="text-center sm:text-right shrink-0">
                    <div className="text-[10px] font-semibold text-violet-200">Wallet Balance</div>
                    <MoneyAmount
                      amountInr={user.balanceInr}
                      currency={currency}
                      countUp={false}
                      className="text-lg font-extrabold text-white"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setLoginModalOpen(true)}
                    className="anim-press min-h-[40px] px-4 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Order From {formatCurrency(starterPriceInr, currency)}
                  </button>
                )}
              </div>

              <div className="p-4 sm:p-5 divide-y divide-slate-200/80 bg-white">
                {[...instagramServices]
                  .sort(
                    (a, b) =>
                      getServicePricingSummary(a).minOrderPriceInr -
                      getServicePricingSummary(b).minOrderPriceInr
                  )
                  .map((svc) => {
                    const pricing = getServicePricingSummary(svc);
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        onClick={() => openServiceOrder(svc.id)}
                        className="w-full text-left py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3 hover:bg-violet-50/50 rounded-xl px-2.5 -mx-1 transition-colors cursor-pointer group"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <InstagramLogo size={20} title="" className="shrink-0" />
                          <div className="min-w-0">
                            <div className="text-xs sm:text-sm font-bold text-slate-900 truncate group-hover:text-violet-700">
                              {svc.name}
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums truncate mt-0.5">
                              <span>Starts min {svc.min.toLocaleString()}</span>
                              <span aria-hidden="true"> · </span>
                              <span className="line-through text-slate-400">
                                {formatCurrency(pricing.originalRatePer1kInr, currency)}
                              </span>{' '}
                              <span>{formatCurrency(pricing.ratePer1kInr, currency)} / 1k</span>
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <OfferPrice
                            priceInr={pricing.minOrderPriceInr}
                            currency={currency}
                            size="sm"
                            layout="stacked"
                            align="right"
                            priceClassName="text-violet-700"
                          />
                        </div>
                      </button>
                    );
                  })}
              </div>

              <div className="px-4 sm:px-5 py-3.5 bg-white border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-center sm:text-left">
                <span className="text-slate-600 font-medium">Instant INR wallet deposits via UPI QR · 0% fee</span>
                <button
                  type="button"
                  onClick={() => (user ? navigate('/dashboard?tab=funds') : navigate('/signup'))}
                  className="font-bold text-violet-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {user ? '+ Add Funds' : 'Get Started →'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Active Instagram Catalog Preview */}
      {instagramServices.length > 0 && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-14">
          <ScrollReveal>
          <div className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-8 space-y-6">
            <div className="flex flex-col sm:flex-row items-center sm:items-center justify-between gap-4 text-center sm:text-left">
              <div className="flex flex-col sm:flex-row items-center gap-3.5">
                <InstagramLogo size={42} title="Instagram" className="shadow-sm rounded-xl" />
                <div>
                  <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">
                    Active Instagram Services
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
                    {user
                      ? 'Low starting minimums with 50% OFF vs standard pricing. Pick any service to launch.'
                      : `Start small from ${formatCurrency(starterPriceInr, currency)} with 50% OFF launch pricing across every Instagram service.`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigate('/services')}
                className="anim-press w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-violet-600 cursor-pointer whitespace-nowrap"
              >
                <span>Open Full Catalog</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[...instagramServices]
                .sort(
                  (a, b) =>
                    getServicePricingSummary(a).minOrderPriceInr -
                    getServicePricingSummary(b).minOrderPriceInr
                )
                .map((svc) => {
                  const pricing = getServicePricingSummary(svc);
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => openServiceOrder(svc.id)}
                      className="anim-card-lift text-left rounded-2xl border border-slate-200 bg-white hover:border-violet-300 p-5 flex flex-col justify-between gap-4 cursor-pointer"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                          <span className="font-mono font-bold text-violet-700 tabular-nums">
                            #{svc.id} · Min {svc.min.toLocaleString()}
                          </span>
                          <span className="font-bold text-emerald-700 whitespace-nowrap">
                            {pricing.discountPercent}% OFF
                          </span>
                        </div>
                        <h3 className="text-sm font-bold text-slate-900 leading-snug line-clamp-2">
                          {svc.name}
                        </h3>
                        <p className="text-xs text-slate-500 tabular-nums">
                          {svc.avgTime} avg · {svc.refillLabel}
                        </p>
                      </div>
                      <div className="pt-3 border-t border-slate-100 flex items-end justify-between gap-3">
                        <div>
                          <div className="text-[11px] font-semibold text-slate-500">
                            Starts at ({svc.min.toLocaleString()} min)
                          </div>
                          <OfferPrice
                            priceInr={pricing.minOrderPriceInr}
                            currency={currency}
                            size="lg"
                            layout="inline"
                            showPercentLabel={false}
                            priceClassName="text-slate-900"
                          />
                          <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                            <span className="line-through text-slate-400">
                              {formatCurrency(pricing.originalRatePer1kInr, currency)}
                            </span>{' '}
                            <span className="font-semibold text-slate-700">
                              {formatCurrency(pricing.ratePer1kInr, currency)}
                            </span>{' '}
                            / 1,000
                          </div>
                        </div>
                        <ArrowRight className="h-4 w-4 text-violet-600 shrink-0 mb-1" aria-hidden="true" />
                      </div>
                    </button>
                  );
                })}
            </div>
          </div>
          </ScrollReveal>
        </section>
      )}

      {/* Instagram Growth Categories */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
        <ScrollReveal>
        <div className="text-center max-w-2xl mx-auto mb-10">
          <div className="inline-flex items-center justify-center gap-2 text-xs font-bold text-violet-700 mb-2">
            <InstagramLogo size={16} title="Instagram" />
            <span>Dedicated to Instagram</span>
          </div>
          <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-slate-900">
            Instagram Services You Can Launch
          </h2>
          <p className="text-sm sm:text-base text-slate-600 mt-2">
            Every active campaign option is focused on clean, dependable Instagram engagement.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {INSTAGRAM_CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const matchedSvc = catalogServices.find((s) => s.id === cat.serviceId);
            const pricing = matchedSvc ? getServicePricingSummary(matchedSvc) : null;
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() => openServiceOrder(cat.serviceId)}
                className="anim-card-lift text-left rounded-2xl border border-slate-200 bg-white p-5 hover:border-violet-300 flex flex-col items-start justify-between gap-4 cursor-pointer group"
              >
                <div className="space-y-2.5 w-full">
                  <div className="flex items-center justify-between gap-2">
                    <span className="h-10 w-10 rounded-xl ig-gradient-bg text-white inline-flex items-center justify-center shadow-sm">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    {pricing && (
                      <div className="text-right tabular-nums">
                        <span className="text-[10px] line-through text-slate-400 mr-1">
                          {formatCurrency(calculateCompareAtOriginalPrice(pricing.minOrderPriceInr), currency)}
                        </span>
                        <span className="text-xs font-extrabold text-violet-700">
                          From {formatCurrency(pricing.minOrderPriceInr, currency)}
                        </span>
                      </div>
                    )}
                  </div>
                  <h3 className="text-base font-extrabold text-slate-900 group-hover:text-violet-700">
                    {cat.name}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">{cat.desc}</p>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-700">
                  <span>{user ? 'Order Now' : 'Sign In to Order'}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </button>
            );
          })}
        </div>
        </ScrollReveal>
      </section>

      {/* Why PulseSMM for Instagram */}
      <section className="border-y border-slate-200 bg-slate-50/70 py-14 sm:py-16">
        <ScrollReveal className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
          <div className="text-center max-w-2xl mx-auto">
            <div className="text-xs font-bold text-violet-700 mb-2">Built for Mobile &amp; Desktop</div>
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
              Why Creators Choose PulseSMM for Instagram
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {INSTAGRAM_PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <div
                  key={pillar.title}
                  className="rounded-2xl border border-slate-200 bg-white p-6 flex flex-col items-center md:items-start text-center md:text-left gap-3"
                >
                  <span className="h-10 w-10 rounded-xl bg-violet-100 text-violet-700 inline-flex items-center justify-center">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h3 className="text-base font-extrabold text-slate-900">{pillar.title}</h3>
                  <p className="text-sm text-slate-600 leading-relaxed">{pillar.body}</p>
                </div>
              );
            })}
          </div>

          {INSTAGRAM_REVIEWS.length > 0 && (
            <div className="max-w-3xl mx-auto">
              {INSTAGRAM_REVIEWS.map((review) => (
                <article
                  key={review.name}
                  className="rounded-2xl border border-slate-200 bg-white p-6 flex flex-col items-center md:items-start text-center md:text-left gap-4"
                >
                  <div className="flex flex-wrap items-center justify-center md:justify-between w-full gap-2 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1.5 font-bold text-amber-600">
                      <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" aria-hidden="true" />
                      <span>5.0 · Instagram Campaign Review</span>
                    </span>
                    <span>{review.date}</span>
                  </div>
                  <h3 className="text-base font-extrabold text-slate-900">{review.headline}</h3>
                  <p className="text-sm text-slate-600 leading-relaxed">{review.quote}</p>
                  <div className="flex items-center gap-3 pt-3 border-t border-slate-100 w-full justify-center md:justify-start">
                    <span className="h-9 w-9 shrink-0 rounded-full ig-gradient-bg text-white text-xs font-bold flex items-center justify-center">
                      {review.initials}
                    </span>
                    <div className="text-left min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">{review.name}</div>
                      <div className="text-[11px] text-slate-500 truncate">{review.role}</div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </ScrollReveal>
      </section>

      {/* Payment Gateways Strip */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
        <ScrollReveal>
        <div className="text-center text-xs font-bold text-slate-500 mb-6">
          Supported Payment Gateways Inside Your Dashboard
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {PAYMENT_GATEWAYS.map((gw, idx) => (
            <div
              key={gw.name}
              className={`rounded-xl border border-slate-200 bg-white px-4 py-3 text-center ${
                idx === PAYMENT_GATEWAYS.length - 1 && PAYMENT_GATEWAYS.length % 2 === 1
                  ? 'col-span-2 sm:col-span-1'
                  : ''
              }`}
            >
              <div className="text-xs font-extrabold text-slate-900">{gw.name}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">{gw.note}</div>
            </div>
          ))}
        </div>
        </ScrollReveal>
      </section>

      {/* FAQ Hub */}
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-12 space-y-6">
        <ScrollReveal className="space-y-6">
        <div className="text-center">
          <div className="text-xs font-bold text-violet-700 mb-2">Support Hub</div>
          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
            Got Questions? We Have Answers.
          </h2>
        </div>

        <div className="space-y-3">
          {HOME_FAQS.map((faq, idx) => (
            <div key={faq.q} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <button
                type="button"
                onClick={() => setOpenFaqIdx(openFaqIdx === idx ? null : idx)}
                aria-expanded={openFaqIdx === idx}
                className="w-full min-h-[48px] px-4 sm:px-5 py-3.5 sm:py-4 flex items-center justify-between gap-4 text-left text-sm font-bold text-slate-900 cursor-pointer"
              >
                <span>{faq.q}</span>
                <ChevronDown
                  className={`h-4 w-4 text-slate-500 shrink-0 transition-transform ${
                    openFaqIdx === idx ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {openFaqIdx === idx && (
                <div className="px-4 sm:px-5 pb-4 pt-2 border-t border-slate-100 text-sm text-slate-600 leading-relaxed">
                  {faq.a}
                </div>
              )}
            </div>
          ))}
        </div>
        </ScrollReveal>
      </section>

      {/* Closing CTA */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-20 lg:pb-20 pt-4 sm:pt-6">
        <ScrollReveal>
        <div className="surface-dark-hero rounded-3xl text-white p-6 sm:p-12 text-center space-y-5 shadow-lg lg:shadow-2xl shadow-violet-950/20">
          <div className="inline-flex p-2 rounded-2xl bg-white/10 border border-white/20">
            <InstagramLogo size={36} title="Instagram" className="rounded-xl" />
          </div>
          <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight">
            Ready to Scale Your Instagram Growth?
          </h2>
          <p className="text-sm sm:text-base text-violet-100 max-w-xl mx-auto">
            Create your account or sign in to access your private dashboard, live {CURRENCY_RATES[currency].symbol} pricing, and real-time order tracking.
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-1 max-w-xs sm:max-w-none mx-auto">
            {user ? (
              <button
                type="button"
                onClick={() => navigate('/dashboard')}
                className="w-full sm:w-auto px-6 py-3 rounded-xl bg-white text-violet-800 text-sm font-bold hover:bg-violet-50 transition-colors cursor-pointer"
              >
                Go to Dashboard
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/signup')}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-white text-violet-800 text-sm font-bold hover:bg-violet-50 transition-colors cursor-pointer"
                >
                  Create Account
                </button>
                <button
                  type="button"
                  onClick={() => setLoginModalOpen(true)}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl border border-white/40 text-white text-sm font-bold hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Sign In
                </button>
              </>
            )}
          </div>
        </div>
        </ScrollReveal>
      </section>
    </div>
  );
};
