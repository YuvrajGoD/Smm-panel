import React, { useState } from 'react';
import {
  Activity,
  Menu,
  X,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { formatCurrency } from '../utils/panelLogic';
import { safeHttpsUrl } from '../utils/paymentLogic';

const PRIMARY_NAV = [
  { label: 'Services', href: '/services' },
  { label: 'Instagram', href: '/instagram-smm-panel' },
  { label: 'YouTube', href: '/youtube-smm-panel' },
  { label: 'Telegram', href: '/telegram-smm-panel' },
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
  const { pathname, navigate, user, isAdmin, currency, setLoginModalOpen, toasts } = usePanel();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLink = (e: React.MouseEvent, href: string) => {
    e.preventDefault();
    setMobileOpen(false);
    navigate(href);
  };

  return (
    <div className="min-h-screen flex flex-col bg-luv-grid text-slate-900">
      {/* Top Bar */}
      <div className="bg-gradient-to-r from-violet-700 via-purple-600 to-indigo-600 text-white text-xs sm:text-[13px] font-medium py-2 px-4 text-center">
        Automated social media campaign management with real-time order tracking and 24/7 support.
      </div>

      {/* Single-Row Clean Sticky Header */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          {/* Brand Wordmark */}
          <a
            href="/"
            onClick={(e) => handleLink(e, '/')}
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 rounded-lg"
            aria-label="PulseSMM Home"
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
                  onClick={(e) => handleLink(e, item.href)}
                  className={`whitespace-nowrap shrink-0 transition-colors hover:text-violet-700 relative py-1 ${
                    active ? 'text-violet-700' : 'text-slate-600'
                  }`}
                >
                  {item.label}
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
                    onClick={() => navigate('/dashboard')}
                    className="anim-press inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {safeHttpsUrl(user.photoURL) && (
                      <img
                        src={safeHttpsUrl(user.photoURL)!}
                        alt={user.username}
                        referrerPolicy="no-referrer"
                        className="h-5 w-5 rounded-full object-cover border border-white/40"
                      />
                    )}
                    <span>Dashboard</span>
                    <span className="font-mono text-xs bg-white/20 px-1.5 py-0.5 rounded tabular-nums">
                      {formatCurrency(user.balanceInr, currency)}
                    </span>
                  </button>
                </div>
              ) : (
                <>
                  <a
                    href="/signup"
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

          {/* Mobile Menu Button */}
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className="lg:hidden inline-flex items-center justify-center h-10 w-10 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <div className="anim-panel-enter lg:hidden border-t border-slate-200 bg-white px-4 py-4 space-y-2">
            {[
              ...PRIMARY_NAV,
              { label: 'How It Works', href: '/how-it-works' },
              { label: 'FAQ', href: '/indian-smm-panel-faq' },
              { label: 'Terms & SLA', href: '/terms' },
            ].map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={(e) => handleLink(e, item.href)}
                className="block py-2.5 px-3 rounded-lg text-sm font-semibold text-slate-700 hover:bg-violet-50 hover:text-violet-700"
              >
                {item.label}
              </a>
            ))}
            <div className="pt-3 border-t border-slate-100 flex items-center gap-3">
              {user ? (
                <div className="w-full flex flex-col gap-2">
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileOpen(false);
                        navigate('/admin');
                      }}
                      className="w-full py-2.5 rounded-lg border border-slate-200 bg-slate-900 text-white text-sm font-semibold cursor-pointer"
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
                    className="w-full py-2.5 rounded-lg bg-violet-600 text-white text-sm font-semibold cursor-pointer"
                  >
                    Open Dashboard ({formatCurrency(user.balanceInr, currency)})
                  </button>
                </div>
              ) : (
                <>
                  <a
                    href="/signup"
                    onClick={(e) => handleLink(e, '/signup')}
                    className="flex-1 text-center py-2.5 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700"
                  >
                    Register
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      setLoginModalOpen(true);
                    }}
                    className="flex-1 py-2.5 rounded-lg bg-violet-600 text-white text-sm font-semibold cursor-pointer"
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
      <footer className="bg-slate-950 text-slate-300 pt-14 pb-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-10 pb-10 border-b border-slate-800">
            {/* Brand & Support */}
            <div className="space-y-4">
              <a href="/" onClick={(e) => handleLink(e, '/')} aria-label="PulseSMM Home">
                <BrandLogo dark />
              </a>
              <p className="text-sm leading-relaxed text-slate-400">
                PulseSMM provides centralized social media campaign management, automated dispatch, and live order tracking for creators and agencies.
              </p>
            </div>

            {/* Quick Links */}
            <div>
              <h4 className="text-sm font-bold text-white mb-4">Quick Links</h4>
              <ul className="space-y-2.5 text-sm">
                {[
                  { label: 'Services Catalog', href: '/services' },
                  { label: 'Dashboard', href: '/dashboard' },
                  { label: 'How It Works', href: '/how-it-works' },
                  { label: 'FAQ', href: '/indian-smm-panel-faq' },
                  { label: 'Create Account', href: '/signup' },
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

            {/* Platforms */}
            <div>
              <h4 className="text-sm font-bold text-white mb-4">Platforms</h4>
              <ul className="space-y-2.5 text-sm">
                {[
                  { label: 'Instagram', href: '/instagram-smm-panel' },
                  { label: 'YouTube', href: '/youtube-smm-panel' },
                  { label: 'Telegram', href: '/telegram-smm-panel' },
                  { label: 'Facebook', href: '/facebook-smm-panel' },
                  { label: 'TikTok', href: '/tiktok-smm-panel' },
                  { label: 'Twitter / X', href: '/twitter-trending-services' },
                  { label: 'LinkedIn', href: '/linkedin-smm-panel' },
                  { label: 'Spotify', href: '/spotify-smm-panel' },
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

            {/* Resources & Legal */}
            <div>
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

          <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
            <div>© 2026 PulseSMM. All rights reserved.</div>
            <div className="flex items-center gap-6">
              <a href="/about-us" onClick={(e) => handleLink(e, '/about-us')} className="hover:text-white">About</a>
              <a href="/contact-us" onClick={(e) => handleLink(e, '/contact-us')} className="hover:text-white">Contact</a>
              <a href="/policies" onClick={(e) => handleLink(e, '/policies')} className="hover:text-white">Policies</a>
              <a href="/api" onClick={(e) => handleLink(e, '/api')} className="hover:text-white">API</a>
            </div>
          </div>
        </div>
      </footer>

      {/* Toast Stack */}
      <div className="fixed bottom-5 right-4 sm:right-5 z-50 flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] sm:w-full pointer-events-none">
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
