const prefetchedRoutes = new Set<string>();

export const ROUTE_CHUNK_LOADERS = {
  services: () => import('../components/ServicesPage'),
  api: () => import('../components/ApiDocsPage'),
  signup: () => import('../components/SignupPage'),
  dashboard: () => import('../components/DashboardPage'),
  admin: () => import('../components/AdminDashboardPage'),
  blog: () => import('../components/BlogPages'),
  platform: () => import('../components/PlatformLandingPage'),
  info: () => import('../components/InfoPages'),
} as const;

export type RouteChunkKey = keyof typeof ROUTE_CHUNK_LOADERS;

export function resolveRouteChunkKey(href: string): RouteChunkKey | null {
  const path = href.split('?')[0].split('#')[0] || '/';
  if (path === '/services') return 'services';
  if (path === '/api') return 'api';
  if (path === '/signup') return 'signup';
  if (path === '/dashboard') return 'dashboard';
  if (path === '/admin') return 'admin';
  if (path === '/blog' || path.startsWith('/blog/')) return 'blog';
  if (
    path.endsWith('-smm-panel') ||
    path === '/youtube-views' ||
    path === '/twitter-trending-services'
  ) {
    return 'platform';
  }
  if (
    path === '/terms' ||
    path === '/refund-policy' ||
    path === '/policies' ||
    path === '/about-us' ||
    path === '/contact-us' ||
    path === '/how-it-works' ||
    path === '/tutorials' ||
    path === '/indian-smm-panel-faq' ||
    path === '/author-sarthak-singla' ||
    path === '/pakistan-smm-panel' ||
    path === '/smm-paneli'
  ) {
    return 'info';
  }
  return null;
}

export function prefetchRouteChunk(href: string): void {
  if (typeof window === 'undefined') return;
  const key = resolveRouteChunkKey(href);
  if (!key || prefetchedRoutes.has(key)) return;
  prefetchedRoutes.add(key);
  void ROUTE_CHUNK_LOADERS[key]().catch(() => {
    prefetchedRoutes.delete(key);
  });
}
