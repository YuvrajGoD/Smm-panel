/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { PanelProvider, usePanel } from './context/PanelContext';
import { SiteLayout } from './components/Layout';
import { LoginModal } from './components/LoginModal';
import { HomePage } from './components/HomePage';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ROUTE_CHUNK_LOADERS } from './utils/routePrefetch';

const ServicesPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.services().then((m) => ({ default: m.ServicesPage }))
);
const ApiDocsPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.api().then((m) => ({ default: m.ApiDocsPage }))
);
const SignupPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.signup().then((m) => ({ default: m.SignupPage }))
);
const DashboardPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.dashboard().then((m) => ({ default: m.DashboardPage }))
);
const AdminDashboardPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.admin().then((m) => ({ default: m.AdminDashboardPage }))
);
const BlogIndexPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.blog().then((m) => ({ default: m.BlogIndexPage }))
);
const BlogArticlePage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.blog().then((m) => ({ default: m.BlogArticlePage }))
);
const PlatformLandingPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.platform().then((m) => ({ default: m.PlatformLandingPage }))
);
const TermsPolicyPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.TermsPolicyPage }))
);
const AboutPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.AboutPage }))
);
const ContactPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.ContactPage }))
);
const HowItWorksPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.HowItWorksPage }))
);
const TutorialsPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.TutorialsPage }))
);
const FaqHubPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.FaqHubPage }))
);
const AuthorPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.AuthorPage }))
);
const RegionalPage = React.lazy(() =>
  ROUTE_CHUNK_LOADERS.info().then((m) => ({ default: m.RegionalPage }))
);

const RouteLoadingSkeleton: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    aria-label="Loading page content"
    className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6 animate-pulse"
  >
    <span className="sr-only">Loading page...</span>
    <div className="h-32 sm:h-40 rounded-3xl bg-slate-200/80" />
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      <div className="h-44 rounded-2xl bg-slate-200/70" />
      <div className="h-44 rounded-2xl bg-slate-200/70" />
      <div className="h-44 rounded-2xl bg-slate-200/70 hidden md:block" />
    </div>
    <div className="h-56 rounded-2xl bg-slate-200/60" />
  </div>
);

function getNavIndex(pathname: string, tab: string | null, isSignedIn: boolean): number {
  if (isSignedIn) {
    if (pathname === '/services') return 0;
    if (pathname === '/dashboard' || pathname === '/' || pathname === '') {
      if (tab === 'funds') return 1;
      if (tab === 'orders') return 3;
      if (tab === 'tickets') return 4;
      return 2;
    }
    return 5;
  }
  if (pathname === '/' || pathname === '') return 0;
  if (pathname === '/services') return 1;
  if (pathname === '/dashboard') {
    if (tab === 'funds') return 3;
    if (tab === 'orders') return 4;
    return 2;
  }
  return 5;
}

const PageRouter: React.FC = () => {
  const { pathname, searchParams, user, navigate } = usePanel();
  const isHomePath = pathname === '/' || pathname === '';
  const currentTab = pathname === '/dashboard' ? searchParams.get('tab') || 'new' : null;
  const navIndex = getNavIndex(pathname, currentTab, Boolean(user));
  const prevPathRef = React.useRef<string>(pathname || '/');
  const prevIndexRef = React.useRef<number>(navIndex);
  const animClassRef = React.useRef<string>('anim-page-enter');

  React.useEffect(() => {
    if (user && isHomePath) {
      navigate('/dashboard');
    }
  }, [user, isHomePath, navigate]);

  if (prevPathRef.current !== (pathname || '/')) {
    animClassRef.current =
      navIndex > prevIndexRef.current
        ? 'anim-view-forward'
        : navIndex < prevIndexRef.current
          ? 'anim-view-back'
          : 'anim-page-enter';
    prevPathRef.current = pathname || '/';
    prevIndexRef.current = navIndex;
  } else if (pathname === '/dashboard') {
    prevIndexRef.current = navIndex;
  }

  const renderPage = () => {
    if (isHomePath) return user ? <DashboardPage /> : <HomePage />;
    if (pathname === '/services') return <ServicesPage />;
    if (pathname === '/api') return <ApiDocsPage />;
    if (pathname === '/signup') return <SignupPage />;
    if (pathname === '/dashboard') return <DashboardPage />;
    if (pathname === '/admin') return <AdminDashboardPage />;
    if (pathname === '/blog') return <BlogIndexPage />;
    if (pathname.startsWith('/blog/')) {
      return <BlogArticlePage slug={pathname.replace('/blog/', '')} />;
    }
    if (
      pathname.endsWith('-smm-panel') ||
      pathname === '/youtube-views' ||
      pathname === '/twitter-trending-services'
    ) {
      return <PlatformLandingPage slug={pathname} />;
    }
    if (pathname === '/terms') return <TermsPolicyPage heading="Terms of Service & Policies" />;
    if (pathname === '/refund-policy') return <TermsPolicyPage heading="Refund Policy & Refill Warranty" />;
    if (pathname === '/policies') return <TermsPolicyPage heading="Platform Policies & Privacy Disclosures" />;
    if (pathname === '/about-us') return <AboutPage />;
    if (pathname === '/contact-us') return <ContactPage />;
    if (pathname === '/how-it-works') return <HowItWorksPage />;
    if (pathname === '/tutorials') return <TutorialsPage />;
    if (pathname === '/indian-smm-panel-faq') return <FaqHubPage />;
    if (pathname === '/author-sarthak-singla') return <AuthorPage />;
    if (pathname === '/pakistan-smm-panel') return <RegionalPage region="pakistan" />;
    if (pathname === '/smm-paneli') return <RegionalPage region="turkey" />;

    return user ? <DashboardPage /> : <HomePage />;
  };

  return (
    <div key={pathname || '/'} className={animClassRef.current}>
      <React.Suspense fallback={<RouteLoadingSkeleton />}>{renderPage()}</React.Suspense>
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <PanelProvider>
        <SiteLayout>
          <PageRouter />
        </SiteLayout>
        <LoginModal />
      </PanelProvider>
    </ErrorBoundary>
  );
}
