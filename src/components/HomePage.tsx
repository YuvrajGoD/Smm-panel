import React, { useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Headphones,
  RefreshCw,
  ShieldCheck,
  Star,
  Zap,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import {
  ASSETS,
  PAYMENT_GATEWAYS,
  TESTIMONIALS,
  WHOLESALE_CAROUSEL_SERVICES,
} from '../data/siteContent';

const SUPPORTED_PLATFORMS = [
  { name: 'Instagram', desc: 'Followers, likes, reel views & reach', href: '/instagram-smm-panel' },
  { name: 'YouTube', desc: 'Views, subscribers & watch time', href: '/youtube-smm-panel' },
  { name: 'Telegram', desc: 'Channel members, post views & reactions', href: '/telegram-smm-panel' },
  { name: 'Facebook', desc: 'Page likes, followers & video views', href: '/facebook-smm-panel' },
  { name: 'TikTok', desc: 'Followers, likes, views & shares', href: '/tiktok-smm-panel' },
  { name: 'Twitter / X', desc: 'Followers, retweets & impressions', href: '/twitter-trending-services' },
  { name: 'LinkedIn', desc: 'Company followers & post engagement', href: '/linkedin-smm-panel' },
  { name: 'Spotify', desc: 'Streams, monthly listeners & saves', href: '/spotify-smm-panel' },
];

const HOME_FAQS = [
  {
    q: 'What is PulseSMM and how does it work?',
    a: 'PulseSMM is a centralized social media marketing panel where creators, businesses, and agencies manage followers, likes, views, watch time, and channel members from a single dashboard.',
  },
  {
    q: 'Where can I view prices and place orders?',
    a: 'Create an account or sign in to view live service rates, submit target links and quantities, fund your wallet, and track order progress in real time inside your dashboard.',
  },
  {
    q: 'Is ordering from PulseSMM safe?',
    a: 'Yes. We never request your social media passwords or admin access. All campaigns use public links with steady, gradual pacing options.',
  },
  {
    q: 'Which platforms are included?',
    a: 'We support Instagram, YouTube, Telegram, Facebook, TikTok, Twitter / X, LinkedIn, Spotify, and more—all managed inside one account.',
  },
  {
    q: 'Which payment methods are supported?',
    a: 'You can add funds in INR inside your dashboard using FamGateway dynamic UPI QR (Paytm, PhonePe, Google Pay, and BHIM UPI) with 0% gateway fee.',
  },
];

const CLEAN_REVIEWS = TESTIMONIALS.filter(
  (t) => t.category !== 'API Reseller' && !/api|wholesale|markup|₹/i.test(`${t.service} ${t.headline} ${t.quote}`)
).slice(0, 3);

export const HomePage: React.FC = () => {
  const { navigate, user, setLoginModalOpen } = usePanel();
  const carouselRef = useRef<HTMLDivElement>(null);
  const [activeSlide, setActiveSlide] = useState(0);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  const scrollCarousel = (idx: number) => {
    const clamped = Math.max(0, Math.min(WHOLESALE_CAROUSEL_SERVICES.length - 1, idx));
    setActiveSlide(clamped);
    if (carouselRef.current) {
      carouselRef.current.scrollTo({ left: clamped * 340, behavior: 'smooth' });
    }
  };

  return (
    <div>
      {/* 1. Hero Split */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-6 space-y-6">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-violet-700">
              <Check className="h-4 w-4" aria-hidden="true" />
              <span>Social Media Growth Platform · All Major Networks</span>
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-[52px] font-extrabold leading-[1.08] tracking-tight text-slate-900">
              PulseSMM <span className="text-violet-600">Social Media Marketing Panel</span> for Instagram, YouTube &amp; Telegram
            </h1>

            <p className="text-base sm:text-[17px] leading-relaxed text-slate-600 max-w-xl">
              Manage all your social campaigns from one streamlined dashboard. Sign in to view live service rates, submit orders, and track delivery in real time.
            </p>

            {/* 4 Value Micro-Cards */}
            <div className="grid grid-cols-2 gap-3 pt-1">
              {[
                { icon: Zap, title: 'Fast Delivery', sub: 'Automated Dispatch' },
                { icon: RefreshCw, title: 'Refill Protection', sub: 'Non-Drop Options' },
                { icon: Headphones, title: '24/7 Support', sub: 'Live Ticket Support' },
                { icon: ShieldCheck, title: 'Secure Payments', sub: 'FamGateway UPI QR' },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="rounded-xl border border-slate-200 bg-white px-3.5 py-3 flex items-center gap-2.5"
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
            <div className="flex flex-wrap items-center gap-3 pt-2">
              {user ? (
                <button
                  type="button"
                  onClick={() => navigate('/dashboard')}
                  className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold shadow-md shadow-violet-600/20 hover:from-violet-700 hover:to-indigo-700 transition-all cursor-pointer whitespace-nowrap"
                >
                  <span>Open Dashboard</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/signup')}
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold shadow-md shadow-violet-600/20 hover:from-violet-700 hover:to-indigo-700 transition-all cursor-pointer whitespace-nowrap"
                  >
                    <span>Create Account</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoginModalOpen(true)}
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl border border-slate-300 bg-white text-slate-800 text-sm font-bold hover:border-violet-300 hover:text-violet-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Sign In
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-3 pt-1 text-sm text-slate-600">
              <div className="flex items-center gap-1 shrink-0">
                {['AM', 'PS', 'VS', 'SA'].map((init, idx) => (
                  <span
                    key={init}
                    className={`h-8 w-8 shrink-0 rounded-full ring-2 ring-white flex items-center justify-center text-[10px] font-bold text-white leading-none ${
                      idx === 0
                        ? 'bg-violet-600'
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
                Trusted by <strong className="text-slate-900">creators, brands &amp; agencies</strong> worldwide
              </p>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="rounded-3xl border border-slate-200/80 bg-white overflow-hidden shadow-xl shadow-slate-200/60">
              <img
                src={ASSETS.heroCreator}
                alt="PulseSMM Dashboard preview showing order tracking and platform growth metrics"
                referrerPolicy="no-referrer"
                className="w-full h-auto block object-cover"
              />
            </div>
          </div>
        </div>
      </section>

      {/* 2. Platform Services Carousel */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
        <div className="text-center max-w-2xl mx-auto mb-10">
          <div className="text-xs font-bold text-violet-700 mb-2">All Major Networks</div>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">
            SMM Panel Services by Platform
          </h2>
          <p className="text-sm sm:text-base text-slate-600 mt-2">
            Explore service categories across top social networks. Sign in to view pricing and submit orders.
          </p>
        </div>

        <div
          ref={carouselRef}
          className="flex gap-5 overflow-x-auto no-scrollbar pb-4 scroll-smooth snap-x"
        >
          {WHOLESALE_CAROUSEL_SERVICES.map((svc) => (
            <div
              key={svc.platform}
              className="snap-start shrink-0 w-[300px] sm:w-[320px] rounded-2xl border border-slate-200 bg-white p-6 flex flex-col justify-between gap-5 hover:border-violet-300 transition-colors"
            >
              <div className="space-y-3">
                <span className="text-xs font-bold text-violet-700">{svc.platform}</span>
                <h3 className="text-xl font-extrabold text-slate-900">
                  {svc.title.replace('SMM Panel API', 'Growth Services')}
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">{svc.description}</p>
                <ul className="space-y-2 pt-1 text-xs text-slate-700">
                  {svc.bullets.map((b) => (
                    <li key={b} className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{b.replace(/wholesale pricing for/i, 'Options for')}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                onClick={() => navigate(svc.href)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-violet-700 hover:underline cursor-pointer"
              >
                <span>{svc.ctaLabel}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-center gap-3 mt-4">
          <button
            type="button"
            onClick={() => scrollCarousel(activeSlide - 1)}
            aria-label="Previous service"
            className="h-9 w-9 inline-flex items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 hover:border-violet-300 hover:text-violet-700 cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="flex items-center gap-1.5">
            {WHOLESALE_CAROUSEL_SERVICES.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => scrollCarousel(idx)}
                aria-label={`Slide ${idx + 1}`}
                className={`h-2 rounded-full transition-all cursor-pointer ${
                  activeSlide === idx ? 'w-6 bg-violet-600' : 'w-2 bg-slate-300'
                }`}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={() => scrollCarousel(activeSlide + 1)}
            aria-label="Next service"
            className="h-9 w-9 inline-flex items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 hover:border-violet-300 hover:text-violet-700 cursor-pointer"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </section>

      {/* 4. Supported Platforms Grid */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-14">
        <div className="text-center max-w-2xl mx-auto mb-10">
          <h2 className="text-3xl font-extrabold tracking-tight text-slate-900">
            Supported Platforms
          </h2>
          <p className="text-sm sm:text-base text-slate-600 mt-2">
            Pick a network to explore available services. Exact pricing unlocks after login.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {SUPPORTED_PLATFORMS.map((p) => (
            <button
              key={p.name}
              type="button"
              onClick={() => navigate(p.href)}
              className="text-left rounded-2xl border border-slate-200 bg-white p-5 hover:border-violet-300 hover:shadow-sm transition-all flex flex-col justify-between gap-4 cursor-pointer group"
            >
              <div>
                <h3 className="text-base font-extrabold text-slate-900 group-hover:text-violet-700">
                  {p.name}
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{p.desc}</p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-700">
                <span>View Details</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* 5. Verified Reviews */}
      {CLEAN_REVIEWS.length > 0 && (
        <section className="border-y border-slate-200 bg-slate-50/70 py-16">
          <div className="max-w-7xl mx-auto px-4 sm:px-6">
            <div className="text-center max-w-2xl mx-auto mb-10">
              <div className="text-xs font-bold text-violet-700 mb-2">Customer Feedback</div>
              <h2 className="text-3xl font-extrabold tracking-tight text-slate-900">
                Trusted by Creators &amp; Agencies
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {CLEAN_REVIEWS.map((review) => (
                <article
                  key={review.name}
                  className="rounded-2xl border border-slate-200 bg-white p-6 flex flex-col justify-between gap-5"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1 font-bold text-amber-600">
                        <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" aria-hidden="true" />
                        <span>5.0 · {review.category}</span>
                      </span>
                      <span>{review.date}</span>
                    </div>
                    <h3 className="text-base font-extrabold text-slate-900">{review.headline}</h3>
                    <p className="text-sm text-slate-600 leading-relaxed">{review.quote}</p>
                  </div>
                  <div className="flex items-center gap-3 pt-3 border-t border-slate-100">
                    <span className="h-9 w-9 shrink-0 rounded-full bg-violet-100 text-violet-700 text-xs font-bold flex items-center justify-center">
                      {review.initials}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">{review.name}</div>
                      <div className="text-[11px] text-slate-500 truncate">{review.role}</div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* 6. Payment Gateways Strip */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
        <div className="text-center text-xs font-bold text-slate-500 mb-6">
          Supported Payment Gateways Inside Your Dashboard
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {PAYMENT_GATEWAYS.map((gw) => (
            <div
              key={gw.name}
              className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-center"
            >
              <div className="text-xs font-extrabold text-slate-900">{gw.name}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">{gw.note}</div>
            </div>
          ))}
        </div>
      </section>

      {/* 7. FAQ Hub */}
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-12 space-y-6">
        <div className="text-center">
          <div className="text-xs font-bold text-violet-700 mb-2">Support Hub</div>
          <h2 className="text-3xl font-extrabold tracking-tight text-slate-900">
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
                className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left text-sm font-bold text-slate-900 cursor-pointer"
              >
                <span>{faq.q}</span>
                <ChevronDown
                  className={`h-4 w-4 text-slate-500 shrink-0 transition-transform ${
                    openFaqIdx === idx ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {openFaqIdx === idx && (
                <div className="px-5 pb-4 pt-2 border-t border-slate-100 text-sm text-slate-600 leading-relaxed">
                  {faq.a}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 8. Closing CTA */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-20 pt-6">
        <div className="rounded-3xl bg-gradient-to-r from-violet-700 via-purple-700 to-indigo-700 text-white p-8 sm:p-12 text-center space-y-5">
          <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight">
            Ready to Scale Your Social Campaigns?
          </h2>
          <p className="text-sm sm:text-base text-violet-100 max-w-xl mx-auto">
            Create your account or sign in to access your private dashboard, live pricing, and real-time order tracking.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            {user ? (
              <button
                type="button"
                onClick={() => navigate('/dashboard')}
                className="px-6 py-3 rounded-xl bg-white text-violet-800 text-sm font-bold hover:bg-violet-50 transition-colors cursor-pointer"
              >
                Go to Dashboard
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/signup')}
                  className="px-6 py-3 rounded-xl bg-white text-violet-800 text-sm font-bold hover:bg-violet-50 transition-colors cursor-pointer"
                >
                  Create Account
                </button>
                <button
                  type="button"
                  onClick={() => setLoginModalOpen(true)}
                  className="px-6 py-3 rounded-xl border border-white/40 text-white text-sm font-bold hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Sign In
                </button>
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
