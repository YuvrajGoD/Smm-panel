/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { PanelProvider, usePanel } from './context/PanelContext';
import { SiteLayout } from './components/Layout';
import { LoginModal } from './components/LoginModal';
import { HomePage } from './components/HomePage';
import { ServicesPage } from './components/ServicesPage';
import { ApiDocsPage } from './components/ApiDocsPage';
import { SignupPage } from './components/SignupPage';
import { DashboardPage } from './components/DashboardPage';
import { AdminDashboardPage } from './components/AdminDashboardPage';
import { BlogArticlePage, BlogIndexPage } from './components/BlogPages';
import { PlatformLandingPage } from './components/PlatformLandingPage';
import {
  AboutPage,
  AuthorPage,
  ContactPage,
  FaqHubPage,
  HowItWorksPage,
  RegionalPage,
  TermsPolicyPage,
  TutorialsPage,
} from './components/InfoPages';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PLATFORM_PAGES } from './data/siteContent';

const PageRouter: React.FC = () => {
  const { pathname } = usePanel();

  const renderPage = () => {
    if (pathname === '/' || pathname === '') return <HomePage />;
    if (pathname === '/services') return <ServicesPage />;
    if (pathname === '/api') return <ApiDocsPage />;
    if (pathname === '/signup') return <SignupPage />;
    if (pathname === '/dashboard') return <DashboardPage />;
    if (pathname === '/admin') return <AdminDashboardPage />;
    if (pathname === '/blog') return <BlogIndexPage />;
    if (pathname.startsWith('/blog/')) {
      return <BlogArticlePage slug={pathname.replace('/blog/', '')} />;
    }
    if (PLATFORM_PAGES[pathname]) {
      return <PlatformLandingPage config={PLATFORM_PAGES[pathname]} />;
    }
    if (pathname === '/youtube-views') {
      return <PlatformLandingPage config={PLATFORM_PAGES['/youtube-smm-panel']} />;
    }
    if (pathname === '/terms') return <TermsPolicyPage heading="Terms of Service & Policies" />;
    if (pathname === '/refund-policy') return <TermsPolicyPage heading="Refund Policy & Refill Warranty" />;
    if (pathname === '/policies') return <TermsPolicyPage heading="Platform Policies & Privacy Disclosures" />;
    if (pathname === '/about-us') return <AboutPage />;
    if (pathname === '/contact-us') return <ContactPage />;
    if (pathname === '/how-it-works' || pathname === '/how-luvsmm-works') return <HowItWorksPage />;
    if (pathname === '/tutorials') return <TutorialsPage />;
    if (pathname === '/indian-smm-panel-faq') return <FaqHubPage />;
    if (pathname === '/author-sarthak-singla') return <AuthorPage />;
    if (pathname === '/pakistan-smm-panel') return <RegionalPage region="pakistan" />;
    if (pathname === '/smm-paneli') return <RegionalPage region="turkey" />;

    return <HomePage />;
  };

  return (
    <div key={pathname || '/'} className="anim-page-enter">
      {renderPage()}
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
