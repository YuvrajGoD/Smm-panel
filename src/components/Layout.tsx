import React, { useState } from 'react';
import {
  Activity,
  Home,
  LayoutGrid,
  ListOrdered,
  Menu,
  MessageSquare,
  Plus,
  Wallet,
  X,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import type { CurrencyCode } from '../types/smm';
import { CURRENCY_RATES, formatCurrency, getLowestStarterPriceInr } from '../utils/panelLogic';
import { safeHttpsUrl } from '../utils/paymentLogic';
import { prefetchRouteChunk } from '../utils/routePrefetch';
import { InstagramLogo, MoneyAmount } from './BrandIcons';

const PRIMARY_NAV = [
  { label: 'Services', href: '/services' },
  { label: 'Instagram', href: '/instagram-smm-panel', icon: 'instagram' as const },
  { label: 'API Docs', href: '/api' },
  { label: 'Blog', href: '/blog' },
];

export const BrandLogo: React.FC<{ dark?: boolean }> = ({ dark = false }) => (
  <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 via-purple-600 to-indigo-600 text-white shadow-sm">
      <Activity className="h-4.5 w-4.5" aria-hidden="true" />
    </span>
    <span className={`text-lg font-extrabold tracking-tight ${dark ? 'text-white' : 'text-slate-900'}`}>
      Pulse<span className={dark ? 'text-violet-300' : 'text-violet-600'}>SMM</span>
    </span>
  </span>
);

export const SiteLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    pathname,
    searchParams,
    navigate,
    user,
    isAdmin,
    currency,
    detectedCountry,
    isManualCurrency,
    setCurrency,
    resetCurrencyToAuto,
    catalogServices,
    setLoginModalOpen,
    toasts,
  } = usePanel();
  const [mobileOpen, setMobileOpen] = useState(false);
  const currentTab = pathname === '/dashboard' ? searchParams.get('tab') || 'new' : '';
  const starterPriceInr = getLowestStarterPriceInr(catalogServices);

  const handleLink = (e: React.MouseEvent, href: string) => {
    e.preventDefault();
    setMobileOpen(false);
    navigate(href);
  };

  return (
    <div className="min-h-screen flex flex-col bg-luv-grid text-slate-900">
      {/* Top Bar (hidden on small mobile so sticky chrome stays compact) */}
      <div className="hidden sm:block bg-gradient-to-r from-violet-700 via-purple-600 to-indigo-600 text-white text-xs sm:text-[13px] font-medium py-2 px-4 text-center">
        Instagram growth starting from {formatCurrency(starterPriceInr, currency)} · 50% OFF launch pricing applied across all active services.
      </div>

      {/* Single-Row Clean Sticky Header */}
      <header className="sticky top-0 z-40 bg-white lg:bg-white/85 lg:backdrop-blur-md border-b border-slate-200/80 shadow-[0_1px_6px_-4px_rgba(15,23,42,0.08)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 lg:h-16 flex items-center justify-between gap-3 sm:gap-6">
          {/* Brand Wordmark */}
          <a
            href={user ? '/dashboard' : '/'}
            onClick={(e) => handleLink(e, user ? '/dashboard' : '/')}
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 rounded-lg min-h-[44px] inline-flex items-center"
            aria-label={user ? 'PulseSMM Dashboard' : 'PulseSMM Home'}
          >
            <BrandLogo />
          </a>

          {/* Single-line Nav Links */}
          <nav aria-label="Primary" className="hidden lg:flex items-center gap-7 text-sm font-semibold text-slate-600">
            {PRIMARY_NAV.map((item) => {
              const active = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href));
              return (
                <a
                  key={item.href}
                  href={item.href}
                  onMouseEnter={() => prefetchRouteChunk(item.href)}
                  onFocus={() => prefetchRouteChunk(item.href)}
                  onClick={(e) => handleLink(e, item.href)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors hover:text-violet-700 relative py-1 ${
                    active ? 'text-violet-700' : 'text-slate-600'
                  }`}
                >
                  {'icon' in item && item.icon === 'instagram' && (
                    <InstagramLogo size={16} title="" />
                  )}
                  <span>{item.label}</span>
                  {active && (
                    <span className="absolute left-0 right-0 -bottom-0.5 h-0.5 bg-violet-600 rounded-full" />
                  )}
                </a>
              );
            })}
          </nav>

          {/* Action Controls */}
          <div className="hidden lg:flex items-center gap-3 shrink-0">
            {user ? (
                <div className="flex items-center gap-2 shrink-0">
                  {isAdmin && (
                    <button
                      type="button"
                      onMouseEnter={() => prefetchRouteChunk('/admin')}
                      onFocus={() => prefetchRouteChunk('/admin')}
                      onClick={() => navigate('/admin')}
                      className={`px-3 py-2 rounded-lg border text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        pathname === '/admin'
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      Admin
                    </button>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => prefetchRouteChunk('/dashboard')}
                    onFocus={() => prefetchRouteChunk('/dashboard')}
                    onClick={() => navigate('/dashboard')}
                    className="anim-press inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {safeHttpsUrl(user.photoURL) && (
                      <img
                        src={safeHttpsUrl(user.photoURL)!}
                        alt={user.username}
                        width={20}
                        height={20}
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-5 w-5 rounded-full object-cover border border-white/40"
                      />
                    )}
                    <span>Dashboard</span>
                    <span className="text-xs bg-white/20 px-2 py-0.5 rounded-md">
                      <MoneyAmount amountInr={user.balanceInr} currency={currency} countUp={false} className="font-bold text-white" />
                    </span>
                  </button>
                </div>
              ) : (
                <>
                  <a
                    href="/signup"
                    onMouseEnter={() => prefetchRouteChunk('/signup')}
                    onFocus={() => prefetchRouteChunk('/signup')}
                    onClick={(e) => handleLink(e, '/signup')}
                    className="px-3 py-2 text-sm font-semibold text-slate-700 hover:text-violet-700 transition-colors whitespace-nowrap shrink-0"
                  >
                    Register
                  </a>
                  <button
                    type="button"
                    onClick={() => setLoginModalOpen(true)}
                    className="anim-press px-5 py-2 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-semibold hover:from-violet-700 hover:to-indigo-700 shadow-sm whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Login
                  </button>
                </>
              )}
          </div>

          {/* Mobile Right Controls (Balance + Menu) */}
          <div className="lg:hidden flex items-center gap-2 shrink-0">
            {user && (
              <button
                type="button"
                onClick={() => navigate('/dashboard?tab=funds')}
                className="anim-press inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-violet-600 text-white text-xs font-bold shadow-xs cursor-pointer"
                aria-label="Add funds to wallet"
              >
                <Wallet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <MoneyAmount
                  amountInr={user.balanceInr}
                  currency={currency}
                  countUp={false}
                  className="text-xs font-extrabold text-white"
                />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              className="inline-flex items-center justify-center h-11 w-11 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
              aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <div className="anim-panel-enter lg:hidden border-t border-slate-200 bg-white px-4 py-3 space-y-1.5 max-h-[75vh] overflow-y-auto">
            {[
              ...PRIMARY_NAV,
              ...(user ? [{ label: 'Support Tickets', href: '/dashboard?tab=tickets' }] : []),
              { label: 'How It Works', href: '/how-it-works' },
              { label: 'FAQ', href: '/indian-smm-panel-faq' },
              { label: 'Terms & SLA', href: '/terms' },
            ].map((item) => {
              const active = pathname === item.href;
              return (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={(e) => handleLink(e, item.href)}
                  className={`flex items-center justify-between gap-2 min-h-[44px] px-3.5 rounded-xl text-sm font-semibold ${
                    active ? 'bg-violet-50 text-violet-700' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    {'icon' in item && item.icon === 'instagram' && (
                      <InstagramLogo size={18} title="" />
                    )}
                    <span>{item.label}</span>
                  </span>
                </a>
              );
            })}
            <div className="pt-2.5 mt-1 border-t border-slate-100 flex items-center gap-2.5">
              {user ? (
                <div className="w-full flex flex-col gap-2">
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileOpen(false);
                        navigate('/admin');
                      }}
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-900 text-white text-sm font-semibold cursor-pointer"
                    >
                      Open Admin Console
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      navigate('/dashboard');
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-violet-600 text-white text-sm font-semibold cursor-pointer"
                  >
                    Open Dashboard ({formatCurrency(user.balanceInr, currency)})
                  </button>
                </div>
              ) : (
                <>
                  <a
                    href="/signup"
                    onClick={(e) => handleLink(e, '/signup')}
                    className="flex-1 min-h-[44px] inline-flex items-center justify-center rounded-xl border border-slate-200 text-sm font-semibold text-slate-700"
                  >
                    Register
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      setLoginModalOpen(true);
                    }}
                    className="flex-1 min-h-[44px] rounded-xl bg-violet-600 text-white text-sm font-semibold cursor-pointer"
                  >
                    Login
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1">{children}</main>

      {/* Clean Footer */}
      <footer className="bg-slate-950 text-slate-300 pt-14 pb-28 lg:pb-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-10 pb-10 border-b border-slate-800 text-center md:text-left">
            {/* Brand & Support */}
            <div className="space-y-4 flex flex-col items-center md:items-start">
              <a
                href={user ? '/dashboard' : '/'}
                onClick={(e) => handleLink(e, user ? '/dashboard' : '/')}
                aria-label={user ? 'PulseSMM Dashboard' : 'PulseSMM Home'}
              >
                <BrandLogo dark />
              </a>
              <p className="text-sm leading-relaxed text-slate-400 max-w-xs md:max-w-none">
                PulseSMM provides focused Instagram campaign management, automated dispatch, and live order tracking for creators and agencies.
              </p>
            </div>

            {/* Quick Links */}
            <div className="flex flex-col items-center md:items-start">
              <h4 className="text-sm font-bold text-white mb-4">Quick Links</h4>
              <ul className="space-y-2.5 text-sm">
                {[
                  { label: 'Services Catalog', href: '/services' },
                  { label: 'Dashboard', href: '/dashboard' },
                  { label: 'How It Works', href: '/how-it-works' },
                  { label: 'FAQ', href: '/indian-smm-panel-faq' },
                  user
                    ? { label: 'Support Tickets', href: '/dashboard?tab=tickets' }
                    : { label: 'Create Account', href: '/signup' },
                ].map((link) => (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      onClick={(e) => handleLink(e, link.href)}
                      className="text-slate-400 hover:text-white transition-colors"
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            {/* Instagram */}
            <div className="flex flex-col items-center md:items-start">
              <h4 className="text-sm font-bold text-white mb-4">Instagram</h4>
              <ul className="space-y-2.5 text-sm">
                {[
                  { label: 'Instagram Panel', href: '/instagram-smm-panel', icon: true },
                  { label: 'New Instagram Order', href: '/dashboard?tab=new', icon: false },
                  { label: 'Add Wallet Funds', href: '/dashboard?tab=funds', icon: false },
                  { label: 'Track Orders', href: '/dashboard?tab=orders', icon: false },
                ].map((link) => (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      onClick={(e) => handleLink(e, link.href)}
                      className="inline-flex items-center justify-center md:justify-start gap-2 text-slate-400 hover:text-white transition-colors"
                    >
                      {link.icon && <InstagramLogo size={15} title="" />}
                      <span>{link.label}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            {/* Resources & Legal */}
            <div className="flex flex-col items-center md:items-start">
              <h4 className="text-sm font-bold text-white mb-4">Company &amp; Resources</h4>
              <ul className="space-y-2.5 text-sm">
                {[
                  { label: 'Blog & Guides', href: '/blog' },
                  { label: 'REST API v2 Docs', href: '/api' },
                  { label: 'Terms of Service', href: '/terms' },
                  { label: 'Refund Policy', href: '/refund-policy' },
                  { label: 'Privacy Policy', href: '/policies' },
                  { label: 'About Us', href: '/about-us' },
                  { label: 'Contact Us', href: '/contact-us' },
                ].map((link) => (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      onClick={(e) => handleLink(e, link.href)}
                      className="text-slate-400 hover:text-white transition-colors"
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400 text-center">
            <div>© 2026 PulseSMM. All rights reserved.</div>
            <div className="flex flex-wrap items-center justify-center gap-5 sm:gap-6">
              <div className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1.5">
                <label htmlFor="footer-currency" className="text-[11px] font-semibold text-slate-400">
                  {detectedCountry && !isManualCurrency ? `Currency (${detectedCountry})` : 'Currency'}
                </label>
                <select
                  id="footer-currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                  aria-label="Footer display currency"
                  className="bg-transparent text-xs font-bold text-white focus:outline-none cursor-pointer [&>option]:text-slate-900"
                >
                  {(Object.keys(CURRENCY_RATES) as CurrencyCode[]).map((c) => (
                    <option key={c} value={c}>
                      {CURRENCY_RATES[c].label}
                    </option>
                  ))}
                </select>
                {isManualCurrency && (
                  <button
                    type="button"
                    onClick={resetCurrencyToAuto}
                    className="text-[11px] font-semibold text-violet-300 hover:text-white cursor-pointer"
                    title="Switch back to country automatic currency"
                  >
                    Auto
                  </button>
                )}
              </div>
              <a href="/about-us" onClick={(e) => handleLink(e, '/about-us')} className="hover:text-white">About</a>
              <a href="/contact-us" onClick={(e) => handleLink(e, '/contact-us')} className="hover:text-white">Contact</a>
              <a href="/policies" onClick={(e) => handleLink(e, '/policies')} className="hover:text-white">Policies</a>
              <a href="/api" onClick={(e) => handleLink(e, '/api')} className="hover:text-white">API</a>
            </div>
          </div>
        </div>
      </footer>

      {/* Native Mobile Bottom App Navigation */}
      {(() => {
        const navItems = user
          ? [
              { label: 'Services', href: '/services', icon: LayoutGrid, active: pathname === '/services' },
              {
                label: 'Funds',
                href: '/dashboard?tab=funds',
                icon: Wallet,
                active: pathname === '/dashboard' && currentTab === 'funds',
              },
              {
                label: 'Order',
                href: '/dashboard?tab=new',
                icon: Plus,
                active: pathname === '/dashboard' && currentTab === 'new',
                featured: true,
              },
              {
                label: 'Orders',
                href: '/dashboard?tab=orders',
                icon: ListOrdered,
                active: pathname === '/dashboard' && currentTab === 'orders',
              },
              {
                label: 'Support',
                href: '/dashboard?tab=tickets',
                icon: MessageSquare,
                active: pathname === '/dashboard' && currentTab === 'tickets',
              },
            ]
          : [
              { label: 'Home', href: '/', icon: Home, active: pathname === '/' },
              { label: 'Services', href: '/services', icon: LayoutGrid, active: pathname === '/services' },
              {
                label: 'Order',
                href: '/dashboard?tab=new',
                icon: Plus,
                active: pathname === '/dashboard' && currentTab === 'new',
                featured: true,
              },
              {
                label: 'Funds',
                href: '/dashboard?tab=funds',
                icon: Wallet,
                active: pathname === '/dashboard' && currentTab === 'funds',
              },
              {
                label: 'Orders',
                href: '/dashboard?tab=orders',
                icon: ListOrdered,
                active: pathname === '/dashboard' && currentTab === 'orders',
              },
            ];
        const activeIdx = navItems.findIndex((item) => item.active);
        return (
          <nav
            aria-label="Mobile quick navigation"
            className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-slate-200 shadow-[0_-4px_14px_-10px_rgba(15,23,42,0.14)] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="relative grid grid-cols-5 items-end max-w-md mx-auto h-[60px] px-1">
              {activeIdx >= 0 && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-0 left-1 right-1 h-[3px] transition-opacity duration-150 ${
                    activeIdx === 2 ? 'opacity-0' : 'opacity-100'
                  }`}
                >
                  <span
                    className="flex justify-center w-1/5 h-full transition-transform duration-150 ease-out"
                    style={{ transform: `translate3d(${activeIdx * 100}%, 0, 0)` }}
                  >
                    <span className="h-full w-7 rounded-b-full bg-gradient-to-r from-violet-600 to-fuchsia-600" />
                  </span>
                </span>
              )}

              {navItems.map((item) => {
                const Icon = item.icon;
                if (item.featured) {
                  return (
                    <button
                      key={item.href}
                      type="button"
                      onClick={() => {
                        setMobileOpen(false);
                        navigate(item.href);
                      }}
                      className="flex flex-col items-center justify-center gap-0.5 pb-1.5 cursor-pointer active:scale-95 transition-transform duration-100"
                      aria-label="Place new Instagram order"
                      aria-current={item.active ? 'page' : undefined}
                    >
                      <span
                        className={`h-10 w-10 -mt-2.5 rounded-2xl ig-gradient-bg text-white flex items-center justify-center ring-[3px] ring-white ${
                          item.active ? 'shadow-md shadow-pink-500/30' : 'shadow-sm shadow-pink-500/20'
                        }`}
                      >
                        <Icon className="h-5 w-5 stroke-[2.5]" aria-hidden="true" />
                      </span>
                      <span
                        className={`text-[10px] font-bold leading-none ${
                          item.active ? 'text-violet-700' : 'text-slate-600'
                        }`}
                      >
                        {item.label}
                      </span>
                    </button>
                  );
                }
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      navigate(item.href);
                    }}
                    aria-current={item.active ? 'page' : undefined}
                    className={`flex flex-col items-center justify-center gap-0.5 h-full pt-1.5 pb-1 cursor-pointer active:scale-95 transition-transform duration-100 ${
                      item.active ? 'text-violet-700' : 'text-slate-500'
                    }`}
                  >
                    <span
                      className={`flex items-center justify-center h-7 w-11 rounded-full transition-colors duration-150 ${
                        item.active ? 'bg-violet-100' : 'bg-transparent'
                      }`}
                    >
                      <Icon
                        className={`h-[18px] w-[18px] ${
                          item.active ? 'stroke-[2.4]' : 'stroke-[1.9]'
                        }`}
                        aria-hidden="true"
                      />
                    </span>
                    <span
                      className={`text-[10px] font-bold leading-none ${
                        item.active ? 'text-violet-700' : 'text-slate-500'
                      }`}
                    >
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        );
      })()}

      {/* Toast Stack */}
      <div className="fixed bottom-24 lg:bottom-5 right-4 sm:right-5 z-50 flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] sm:w-full pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`anim-toast-enter pointer-events-auto rounded-lg border px-4 py-3 text-sm font-medium shadow-lg ${
              t.tone === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : t.tone === 'info'
                  ? 'bg-slate-900 border-slate-800 text-white'
                  : 'bg-emerald-600 border-emerald-500 text-white'
            }`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
};
