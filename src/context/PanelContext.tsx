import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import { getActiveCatalogServices } from '../data/services';

const API_TIMEOUT_MS = 15_000;
const CATALOG_CACHE_TTL_MS = 60_000;

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = API_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const outerSignal = init.signal;
  if (outerSignal?.aborted) {
    controller.abort(outerSignal.reason);
  }
  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = globalThis.setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    globalThis.clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}
import type {
  ChildPanelOrder,
  CurrencyCode,
  CustomerOrderGraphPoint,
  OrderNotification,
  OrderStatusHistoryItem,
  SmmOrder,
  SmmService,
  SupportTicket,
  UserAccount,
  WalletTransactionEntry,
} from '../types/smm';
import type { DeliveryCurveKey } from '../utils/batchPlanner';
import {
  detectCountryAndCurrencyFromBrowser,
  isValidCurrencyCode,
  type GeoDetectionSource,
} from '../utils/geoCurrency';
import { generateApiKey, normalizePath } from '../utils/panelLogic';

const CURRENCY_STORAGE_KEY = 'pulsesmm_currency_v1';
const LEGACY_STORAGE_KEY = 'pulsesmm_panel_state_v1';

interface InitialCurrencyResolution {
  currency: CurrencyCode;
  detectedCountry: string | null;
  source: GeoDetectionSource;
  isManual: boolean;
}

function resolveInitialCurrencyState(): InitialCurrencyResolution {
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    const saved = localStorage.getItem(CURRENCY_STORAGE_KEY);
    if (isValidCurrencyCode(saved)) {
      const browserGeo = detectCountryAndCurrencyFromBrowser();
      return {
        currency: saved,
        detectedCountry: browserGeo.countryCode,
        source: 'manual',
        isManual: true,
      };
    }
  } catch {
    // Ignore storage errors
  }
  const browserGeo = detectCountryAndCurrencyFromBrowser();
  return {
    currency: browserGeo.currency,
    detectedCountry: browserGeo.countryCode,
    source: browserGeo.source,
    isManual: false,
  };
}

function clampStr(value: string | null | undefined, maxLen: number): string {
  return (value ?? '').trim().slice(0, maxLen);
}

function buildGoogleProfileDefaults(fbUser: FirebaseUser) {
  const email = clampStr(fbUser.email, 254);
  const displayName = clampStr(fbUser.displayName, 160);
  const nameParts = displayName ? displayName.split(/\s+/) : [];
  const firstName = clampStr(nameParts[0] || email.split('@')[0] || 'User', 80);
  const lastName = clampStr(nameParts.slice(1).join(' '), 80);
  const username = clampStr(displayName || email.split('@')[0] || 'PulseUser', 64);
  const photoURL = clampStr(fbUser.photoURL, 512);
  const apiKey = clampStr(generateApiKey(), 128);

  return {
    uid: fbUser.uid,
    username,
    email,
    firstName,
    lastName,
    whatsapp: '',
    photoURL,
    apiKey,
    authProvider: 'google' as const,
    tier: 'Reseller' as const,
    balanceInr: 0,
    spentMonthInr: 0,
    totalOrders: 0,
  };
}

async function syncGoogleUserProfile(
  fbUser: FirebaseUser,
  extraProfile?: { username?: string; whatsapp?: string; firstName?: string; lastName?: string }
): Promise<UserAccount> {
  const path = `users/${fbUser.uid}`;
  const ref = doc(db, 'users', fbUser.uid);
  const defaults = buildGoogleProfileDefaults(fbUser);

  if (!fbUser.emailVerified || !defaults.email) {
    return {
      uid: defaults.uid,
      username: defaults.username,
      email: defaults.email,
      firstName: defaults.firstName,
      lastName: defaults.lastName,
      whatsapp: '',
      photoURL: defaults.photoURL,
      authProvider: 'google',
      balanceInr: 0,
      spentMonthInr: 0,
      totalOrders: 0,
      apiKey: defaults.apiKey,
      tier: 'Reseller',
    };
  }

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  if (snap.exists()) {
    const data = snap.data();
    const incomingPhoto = defaults.photoURL;
    const patch: Record<string, unknown> = {};
    if (incomingPhoto && incomingPhoto !== (data.photoURL || '')) {
      patch.photoURL = incomingPhoto;
    }
    if (extraProfile?.whatsapp && !data.whatsapp) {
      patch.whatsapp = clampStr(extraProfile.whatsapp, 32);
    }
    if (extraProfile?.firstName && !data.firstName) {
      patch.firstName = clampStr(extraProfile.firstName, 80);
    }
    if (extraProfile?.lastName && !data.lastName) {
      patch.lastName = clampStr(extraProfile.lastName, 80);
    }
    if (Object.keys(patch).length > 0) {
      patch.updatedAt = serverTimestamp();
      try {
        await updateDoc(ref, patch);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
    return {
      uid: String(data.uid || fbUser.uid),
      username: String(data.username || defaults.username),
      email: String(data.email || defaults.email),
      firstName: String(patch.firstName ?? data.firstName ?? defaults.firstName),
      lastName: String(patch.lastName ?? data.lastName ?? defaults.lastName),
      whatsapp: String(patch.whatsapp ?? data.whatsapp ?? ''),
      photoURL: incomingPhoto || String(data.photoURL ?? ''),
      authProvider: 'google',
      // Never treat Firestore profile fields as authoritative financial balances
      balanceInr: 0,
      spentMonthInr: 0,
      totalOrders: 0,
      apiKey: String(data.apiKey || defaults.apiKey),
      tier:
        data.tier === 'Agency VIP' || data.tier === 'Direct Node'
          ? data.tier
          : 'Reseller',
    };
  }

  const createdDoc = {
    ...defaults,
    username: clampStr(extraProfile?.username || defaults.username, 64),
    firstName: clampStr(extraProfile?.firstName || defaults.firstName, 80),
    lastName: clampStr(extraProfile?.lastName || defaults.lastName, 80),
    whatsapp: clampStr(extraProfile?.whatsapp || '', 32),
  };

  try {
    await setDoc(ref, {
      ...createdDoc,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  return createdDoc;
}

function getGoogleAuthErrorMessage(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: string }).code)
      : '';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in was cancelled. Please try again.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Google Sign-In in Firebase Authentication settings.';
    case 'auth/network-request-failed':
      return 'Network error while connecting to Google. Check your connection and retry.';
    case 'auth/operation-not-allowed':
      return 'Google Sign-In is not enabled for this Firebase project yet.';
    default:
      return error instanceof Error ? error.message : 'Unable to sign in with Google.';
  }
}

export interface ToastItem {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
}

export interface ServerWalletLedgerItem {
  transactionId: string;
  provider: 'famgateway';
  sessionId: string;
  gatewayOrderId: string;
  transactionReference: string;
  verifiedAmountPaise: number;
  bonusPaise: number;
  totalCreditPaise: number;
  currency: 'INR';
  source: 'webhook' | 'poll';
  status: 'completed';
  verifiedAt: string;
}

export interface ServerWalletSummary {
  uid: string;
  currency: 'INR';
  balancePaise: number;
  balanceInr: number;
  spentPaise: number;
  spentInr: number;
  totalDepositedPaise: number;
  totalDepositedInr: number;
  totalOrders: number;
  ledgerCount: number;
  ledger: ServerWalletLedgerItem[];
  transactions: WalletTransactionEntry[];
  persistenceMode:
    | 'neon_postgresql'
    | 'ephemeral_starter_tier_not_durable'
    | 'firestore_admin_transactions';
  durable: boolean;
  notice: string;
}

interface NavigateOptions {
  scrollToTop?: boolean;
  replace?: boolean;
}

interface PanelContextValue {
  pathname: string;
  searchParams: URLSearchParams;
  navigate: (to: string, options?: NavigateOptions) => void;
  currency: CurrencyCode;
  detectedCountry: string | null;
  isManualCurrency: boolean;
  setCurrency: (c: CurrencyCode) => void;
  resetCurrencyToAuto: () => void;
  user: UserAccount | null;
  authReady: boolean;
  authLoading: boolean;
  walletLoading: boolean;
  orders: SmmOrder[];
  tickets: SupportTicket[];
  childPanels: ChildPanelOrder[];
  catalogServices: SmmService[];
  catalogLoading: boolean;
  refreshCatalog: (force?: boolean) => Promise<void>;
  notifications: OrderNotification[];
  dismissNotifications: (ids?: number[]) => Promise<void>;
  isAdmin: boolean;
  adminRole: 'owner' | 'staff' | null;
  syncingOrders: boolean;
  syncMyOrders: (orderId?: number, options?: { silent?: boolean }) => Promise<void>;
  fetchOrderDetails: (
    orderId: number
  ) => Promise<{
    ok: boolean;
    order?: SmmOrder;
    history?: OrderStatusHistoryItem[];
    graphPoints?: CustomerOrderGraphPoint[];
    error?: string;
  }>;
  loginModalOpen: boolean;
  setLoginModalOpen: (open: boolean) => void;
  loginWithGoogle: (extraProfile?: {
    username?: string;
    whatsapp?: string;
    firstName?: string;
    lastName?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  logout: () => void;
  placeOrder: (params: {
    service: SmmService;
    link: string;
    quantity: number;
    isDripFeed?: boolean;
    runs?: number;
    intervalMinutes?: number;
    deliveryCurve?: DeliveryCurveKey;
  }) => Promise<{ ok: boolean; orderId?: number; dispatchFailed?: boolean; error?: string }>;
  placeMassOrders: (
    items: Array<{ service: SmmService; link: string; quantity: number }>
  ) => Promise<{ ok: boolean; count?: number; failedCount?: number; error?: string }>;
  requestRefill: (orderId: number) => Promise<void>;
  cancelOrder: (orderId: number) => Promise<void>;
  regenerateApiKey: () => Promise<{ ok: boolean; error?: string; retryAfterSeconds?: number }>;
  createTicket: (
    subject: string,
    category: SupportTicket['category'],
    orderId: string,
    message: string
  ) => Promise<{ ok: boolean; ticketId?: number; error?: string }>;
  replyTicket: (ticketId: number, text: string) => Promise<{ ok: boolean; error?: string }>;
  closeTicket: (ticketId: number) => Promise<{ ok: boolean; error?: string }>;
  markClosedTicketsSeen: (ticketIds: number[]) => Promise<void>;
  dismissClosedTicket: (ticketId: number) => Promise<{ ok: boolean; error?: string }>;
  orderChildPanel: (
    domain: string,
    currency: CurrencyCode,
    adminUsername: string
  ) => Promise<{ ok: boolean; error?: string }>;
  serverWallet: ServerWalletSummary | null;
  refreshServerWallet: () => Promise<void>;
  toast: (message: string, tone?: ToastItem['tone']) => void;
  toasts: ToastItem[];
}

const PanelContext = createContext<PanelContextValue | null>(null);

export const PanelProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialCurrencyRef = useRef<InitialCurrencyResolution | null>(null);
  if (!initialCurrencyRef.current) {
    initialCurrencyRef.current = resolveInitialCurrencyState();
  }
  const [currency, setCurrencyState] = useState<CurrencyCode>(() => initialCurrencyRef.current!.currency);
  const [detectedCountry, setDetectedCountry] = useState<string | null>(
    () => initialCurrencyRef.current!.detectedCountry
  );
  const [isManualCurrency, setIsManualCurrency] = useState<boolean>(
    () => initialCurrencyRef.current!.isManual
  );
  const isManualCurrencyRef = useRef<boolean>(initialCurrencyRef.current.isManual);
  const clientGeoSourceRef = useRef<GeoDetectionSource>(initialCurrencyRef.current.source);
  const [profileUser, setProfileUser] = useState<UserAccount | null>(null);
  const [orders, setOrders] = useState<SmmOrder[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [childPanels, setChildPanels] = useState<ChildPanelOrder[]>([]);
  const [catalogServices, setCatalogServices] = useState<SmmService[]>(() => getActiveCatalogServices());
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [notifications, setNotifications] = useState<OrderNotification[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminRole, setAdminRole] = useState<'owner' | 'staff' | null>(null);
  const [syncingOrders, setSyncingOrders] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [walletLoading, setWalletLoading] = useState(false);
  const [locationUrl, setLocationUrl] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/'
  );
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [serverWallet, setServerWallet] = useState<ServerWalletSummary | null>(null);
  const lastSyncRef = useRef<number>(0);
  const lastSyncedApiKeyRef = useRef<string>('');
  const catalogLastFetchedRef = useRef<number>(0);
  const catalogInFlightRef = useRef<Promise<void> | null>(null);
  const walletAbortRef = useRef<AbortController | null>(null);
  const walletRequestSeqRef = useRef<number>(0);

  const applyServerGeoDetection = useCallback(async () => {
    try {
      const res = await fetchWithTimeout('/api/geo', {}, 6_000);
      if (!res.ok) return;
      const payload = (await res.json()) as {
        countryCode?: string | null;
        currency?: unknown;
        source?: string;
      };
      if (isManualCurrencyRef.current) return;
      if (payload.countryCode) {
        setDetectedCountry(payload.countryCode);
      }
      if (!isValidCurrencyCode(payload.currency)) return;
      const serverSource = payload.source;
      const shouldOverrideBrowser =
        serverSource === 'geo_header' ||
        (serverSource === 'accept_language' && clientGeoSourceRef.current === 'fallback');
      if (shouldOverrideBrowser) {
        clientGeoSourceRef.current = serverSource === 'geo_header' ? 'geo_header' : 'accept_language';
        setCurrencyState(payload.currency);
      }
    } catch {
      // Keep client timezone/locale currency detection when /api/geo is unavailable
    }
  }, []);

  useEffect(() => {
    if (!isManualCurrencyRef.current) {
      void applyServerGeoDetection();
    }
  }, [applyServerGeoDetection]);

  const setCurrency = useCallback((nextCurrency: CurrencyCode) => {
    if (!isValidCurrencyCode(nextCurrency)) return;
    isManualCurrencyRef.current = true;
    clientGeoSourceRef.current = 'manual';
    setIsManualCurrency(true);
    setCurrencyState(nextCurrency);
    try {
      localStorage.setItem(CURRENCY_STORAGE_KEY, nextCurrency);
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const resetCurrencyToAuto = useCallback(() => {
    isManualCurrencyRef.current = false;
    setIsManualCurrency(false);
    try {
      localStorage.removeItem(CURRENCY_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    const browserGeo = detectCountryAndCurrencyFromBrowser();
    clientGeoSourceRef.current = browserGeo.source;
    setDetectedCountry(browserGeo.countryCode);
    setCurrencyState(browserGeo.currency);
    void applyServerGeoDetection();
  }, [applyServerGeoDetection]);

  const toast = useCallback((message: string, tone: ToastItem['tone'] = 'success') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const syncApiKeyToServer = useCallback(
    async (
      fbUser: FirebaseUser,
      apiKey: string,
      action: 'sync' | 'rotate' = 'sync'
    ): Promise<{ ok: boolean; status?: number; retryAfterSeconds?: number; error?: string }> => {
      if (!fbUser.emailVerified || !apiKey) return { ok: true };
      const cacheKey = `${fbUser.uid}:${apiKey}`;
      if (action === 'sync' && lastSyncedApiKeyRef.current === cacheKey) {
        return { ok: true };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/wallet/summary', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(action === 'rotate' ? { apiKey, action: 'rotate' } : { apiKey }),
        });
        if (!res.ok) {
          const retryHeader = res.headers.get('retry-after');
          const parsedRetry = retryHeader ? Math.max(1, Math.ceil(Number(retryHeader) || 60)) : 60;
          let errMsg = res.status === 429 ? 'Rate limit reached. Please wait before rotating your API key again.' : 'Could not sync API key right now.';
          try {
            const payload = (await res.json()) as { error?: string };
            if (payload?.error) errMsg = payload.error;
          } catch {
            // Keep default message
          }
          return {
            ok: false,
            status: res.status,
            retryAfterSeconds: res.status === 429 ? parsedRetry : undefined,
            error: errMsg,
          };
        }
        lastSyncedApiKeyRef.current = cacheKey;
        return { ok: true, status: res.status };
      } catch {
        return { ok: false, error: 'Network error while syncing API key.' };
      }
    },
    []
  );

  const refreshCatalog = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && catalogLastFetchedRef.current > 0 && now - catalogLastFetchedRef.current < CATALOG_CACHE_TTL_MS) {
      return;
    }
    if (catalogInFlightRef.current) {
      return catalogInFlightRef.current;
    }

    const request = (async () => {
      setCatalogLoading(true);
      try {
        const res = await fetchWithTimeout('/api/catalog', {}, 10_000);
        if (res.ok) {
          const data = (await res.json()) as { services?: SmmService[] };
          if (Array.isArray(data.services)) {
            setCatalogServices(getActiveCatalogServices(data.services));
            catalogLastFetchedRef.current = Date.now();
          }
        }
      } catch {
        // Keep bundled default active services if catalog endpoint unreachable
      } finally {
        catalogInFlightRef.current = null;
        setCatalogLoading(false);
      }
    })();

    catalogInFlightRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    void refreshCatalog();
  }, [refreshCatalog]);

  const refreshServerWallet = useCallback(async () => {
    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.emailVerified) {
      walletAbortRef.current?.abort();
      walletAbortRef.current = null;
      walletRequestSeqRef.current += 1;
      setServerWallet(null);
      setOrders([]);
      setTickets([]);
      setChildPanels([]);
      setNotifications([]);
      setIsAdmin(false);
      setAdminRole(null);
      setWalletLoading(false);
      return;
    }

    walletAbortRef.current?.abort();
    const controller = new AbortController();
    walletAbortRef.current = controller;
    const seq = ++walletRequestSeqRef.current;
    const targetUid = fbUser.uid;

    setWalletLoading(true);
    try {
      const idToken = await fbUser.getIdToken();
      if (controller.signal.aborted || seq !== walletRequestSeqRef.current) return;
      const headers = { Authorization: `Bearer ${idToken}` };
      const reqInit: RequestInit = { headers, signal: controller.signal };
      const [walletRes, ordersRes, ticketsRes, panelsRes, notifRes, adminRes] = await Promise.all([
        fetchWithTimeout('/api/wallet/summary', reqInit),
        fetchWithTimeout('/api/orders', reqInit),
        fetchWithTimeout('/api/tickets', reqInit),
        fetchWithTimeout('/api/child-panels', reqInit),
        fetchWithTimeout('/api/notifications', reqInit),
        fetchWithTimeout('/api/admin?route=session', reqInit),
      ]);

      if (controller.signal.aborted || seq !== walletRequestSeqRef.current || auth.currentUser?.uid !== targetUid) {
        return;
      }

      if (walletRes.ok) {
        const walletData = (await walletRes.json()) as ServerWalletSummary;
        if (walletData && typeof walletData.balanceInr === 'number' && Array.isArray(walletData.ledger)) {
          setServerWallet(walletData);
        }
      }
      if (ordersRes.ok) {
        const ordersData = (await ordersRes.json()) as { orders?: SmmOrder[] };
        if (Array.isArray(ordersData.orders)) {
          setOrders(ordersData.orders);
        }
      }
      if (ticketsRes.ok) {
        const ticketsData = (await ticketsRes.json()) as { tickets?: SupportTicket[] };
        if (Array.isArray(ticketsData.tickets)) {
          setTickets(ticketsData.tickets);
        }
      }
      if (panelsRes.ok) {
        const panelsData = (await panelsRes.json()) as { childPanels?: ChildPanelOrder[] };
        if (Array.isArray(panelsData.childPanels)) {
          setChildPanels(panelsData.childPanels);
        }
      }
      if (notifRes.ok) {
        const notifData = (await notifRes.json()) as { notifications?: OrderNotification[] };
        if (Array.isArray(notifData.notifications)) {
          setNotifications(notifData.notifications);
        }
      }
      if (adminRes.ok) {
        const adminData = (await adminRes.json()) as { isAdmin?: boolean; role?: 'owner' | 'staff' };
        setIsAdmin(Boolean(adminData.isAdmin));
        setAdminRole(adminData.role === 'owner' || adminData.role === 'staff' ? adminData.role : null);
      } else {
        setIsAdmin(false);
        setAdminRole(null);
      }
      lastSyncRef.current = Date.now();
    } catch {
      // Ignore abort errors or transient network hiccups so visible balance never drops to 0
    } finally {
      if (seq === walletRequestSeqRef.current) {
        setWalletLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        let account: UserAccount;
        try {
          account = await syncGoogleUserProfile(fbUser);
        } catch (err) {
          console.error('Failed to sync Google profile:', err);
          account = buildGoogleProfileDefaults(fbUser);
        }
        setProfileUser((prev) => {
          if (prev && prev.uid === account.uid) {
            return account;
          }
          setServerWallet(null);
          return account;
        });
        void syncApiKeyToServer(fbUser, account.apiKey);
      } else {
        setProfileUser(null);
        setServerWallet(null);
        setOrders([]);
        setTickets([]);
        setChildPanels([]);
        setNotifications([]);
        setIsAdmin(false);
        setAdminRole(null);
      }
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, [syncApiKeyToServer]);

  useEffect(() => {
    if (authReady && profileUser?.authProvider === 'google') {
      void refreshServerWallet();
    }
  }, [authReady, profileUser?.uid, profileUser?.authProvider, refreshServerWallet]);

  // Refresh server wallet & orders automatically when returning from UPI app or tab focus
  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState === 'visible' && auth.currentUser?.emailVerified) {
        if (Date.now() - lastSyncRef.current > 4000) {
          void refreshServerWallet();
        }
      }
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [refreshServerWallet]);

  useEffect(() => {
    const onPopState = () => {
      setLocationUrl(window.location.pathname + window.location.search);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const sp = new URLSearchParams(locationUrl.includes('?') ? locationUrl.split('?')[1] : '');
    if (sp.get('show') === 'login') {
      setLoginModalOpen(true);
    }
  }, [locationUrl]);

  const navigate = useCallback((to: string, options?: NavigateOptions) => {
    if (to.startsWith('http://') || to.startsWith('https://') || to.startsWith('mailto:') || to.startsWith('tel:')) {
      return;
    }
    const target = to.startsWith('/') ? to : `/${to}`;
    if (options?.replace) {
      window.history.replaceState({}, '', target);
    } else {
      window.history.pushState({}, '', target);
    }
    setLocationUrl(target);
    if (options?.scrollToTop !== false && !target.includes('#')) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const loginWithGoogle = useCallback(
    async (extraProfile?: { username?: string; whatsapp?: string; firstName?: string; lastName?: string }) => {
      setAuthLoading(true);
      try {
        const cred = await signInWithPopup(auth, googleProvider);
        let account: UserAccount;
        try {
          account = await syncGoogleUserProfile(cred.user, extraProfile);
        } catch (err) {
          console.error('Failed to sync Google profile after sign-in:', err);
          account = buildGoogleProfileDefaults(cred.user);
        }
        setProfileUser(account);
        void syncApiKeyToServer(cred.user, account.apiKey);
        await refreshServerWallet();
        setLoginModalOpen(false);
        toast(`Signed in as ${account.email || account.username}.`);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: getGoogleAuthErrorMessage(error) };
      } finally {
        setAuthLoading(false);
      }
    },
    [refreshServerWallet, syncApiKeyToServer, toast]
  );

  const logout = useCallback(() => {
    setServerWallet(null);
    setProfileUser(null);
    setOrders([]);
    setTickets([]);
    setChildPanels([]);
    setNotifications([]);
    setIsAdmin(false);
    setAdminRole(null);
    if (auth.currentUser) {
      void signOut(auth).catch((err) => {
        console.error('Firebase signOut error:', err);
      });
    }
    toast('Signed out successfully.', 'info');
    navigate('/');
  }, [navigate, toast]);

  const dismissNotifications = useCallback(async (ids?: number[]) => {
    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.emailVerified) return;
    try {
      const idToken = await fbUser.getIdToken();
      const res = await fetchWithTimeout('/api/notifications', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ ids }),
      });
      if (res.ok) {
        const data = (await res.json()) as { notifications?: OrderNotification[] };
        if (Array.isArray(data.notifications)) {
          setNotifications(data.notifications);
        }
      }
    } catch {
      // Ignore transient dismiss error
    }
  }, []);

  const syncMyOrders = useCallback(
    async (orderId?: number, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified) return;
      if (!silent) setSyncingOrders(true);
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ action: 'sync', orderId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          orders?: SmmOrder[];
          syncedCount?: number;
          statusChangedCount?: number;
          syncError?: string;
          error?: string;
        };
        if (!res.ok) {
          if (!silent) toast(data.error || 'Could not sync order statuses right now.', 'error');
          return;
        }
        if (Array.isArray(data.orders)) {
          setOrders(data.orders);
        }
        if (!silent || (data.statusChangedCount && data.statusChangedCount > 0)) {
          void refreshServerWallet();
        }
        if (!silent) {
          if (data.syncError) {
            toast(`Sync warning: ${data.syncError}`, 'error');
          } else if (data.syncedCount && data.syncedCount > 0) {
            toast(
              `Synced ${data.syncedCount} order(s)${
                data.statusChangedCount ? ` (${data.statusChangedCount} updated)` : ''
              }.`,
              'info'
            );
          } else {
            toast('All active orders are already up to date.', 'info');
          }
        }
      } catch {
        if (!silent) toast('Network error while syncing order statuses.', 'error');
      } finally {
        if (!silent) setSyncingOrders(false);
      }
    },
    [refreshServerWallet, toast]
  );

  const fetchOrderDetails = useCallback(
    async (
      orderId: number
    ): Promise<{
      ok: boolean;
      order?: SmmOrder;
      history?: OrderStatusHistoryItem[];
      graphPoints?: CustomerOrderGraphPoint[];
      error?: string;
    }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified) {
        return { ok: false, error: 'Please sign in with Google to view order details.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ action: 'details', orderId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          order?: SmmOrder;
          history?: OrderStatusHistoryItem[];
          graphPoints?: CustomerOrderGraphPoint[];
          error?: string;
        };
        if (!res.ok || !data.order) {
          return { ok: false, error: data.error || 'Unable to load order details.' };
        }
        setOrders((prev) => prev.map((o) => (o.id === orderId ? data.order! : o)));
        return {
          ok: true,
          order: data.order,
          history: Array.isArray(data.history) ? data.history : [],
          graphPoints: Array.isArray(data.graphPoints) ? data.graphPoints : [],
        };
      } catch {
        return { ok: false, error: 'Network error while loading order details.' };
      }
    },
    []
  );

  const placeOrder = useCallback(
    async (params: {
      service: SmmService;
      link: string;
      quantity: number;
      isDripFeed?: boolean;
      runs?: number;
      intervalMinutes?: number;
      deliveryCurve?: DeliveryCurveKey;
    }): Promise<{ ok: boolean; orderId?: number; dispatchFailed?: boolean; error?: string }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified || !profileUser) {
        setLoginModalOpen(true);
        return { ok: false, error: 'Please sign in with Google to place an order.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            action: 'create',
            serviceId: params.service.id,
            link: params.link.trim(),
            quantity: params.quantity,
            isDripFeed: Boolean(params.isDripFeed),
            runs: params.runs,
            intervalMinutes: params.intervalMinutes,
            deliveryCurve: params.deliveryCurve,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          order?: SmmOrder;
          dispatchFailed?: boolean;
          balancePaise?: number;
          balanceInr?: number;
          spentInr?: number;
          totalOrders?: number;
          error?: string;
        };
        if (!res.ok || !data.order) {
          return { ok: false, error: data.error || 'Unable to place order.' };
        }
        setOrders((prev) => [data.order!, ...prev]);
        setServerWallet((prev) =>
          prev
            ? {
                ...prev,
                balancePaise: data.balancePaise ?? prev.balancePaise,
                balanceInr: data.balanceInr ?? prev.balanceInr,
                spentInr: data.spentInr ?? prev.spentInr,
                totalOrders: data.totalOrders ?? prev.totalOrders + 1,
              }
            : prev
        );
        void refreshServerWallet();
        if (data.dispatchFailed) {
          const reason =
            data.order.failureReason ||
            'Order could not be started automatically. Please open a Support Ticket with your Order ID for review.';
          toast(`Order #${data.order.id} needs attention: ${reason}`, 'error');
          return { ok: true, orderId: data.order.id, dispatchFailed: true, error: reason };
        }
        toast(`Order #${data.order.id} placed successfully!`);
        return { ok: true, orderId: data.order.id };
      } catch {
        return { ok: false, error: 'Network error while placing order. Check connection and try again.' };
      }
    },
    [profileUser, refreshServerWallet, toast]
  );

  const placeMassOrders = useCallback(
    async (
      items: Array<{ service: SmmService; link: string; quantity: number }>
    ): Promise<{ ok: boolean; count?: number; failedCount?: number; error?: string }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified || !profileUser) {
        setLoginModalOpen(true);
        return { ok: false, error: 'Please sign in with Google to place orders.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            action: 'mass',
            items: items.map((i) => ({
              serviceId: i.service.id,
              link: i.link.trim(),
              quantity: i.quantity,
            })),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          orders?: SmmOrder[];
          count?: number;
          failedCount?: number;
          balancePaise?: number;
          balanceInr?: number;
          spentInr?: number;
          totalOrders?: number;
          error?: string;
        };
        if (!res.ok || !Array.isArray(data.orders)) {
          return { ok: false, error: data.error || 'Unable to place mass orders.' };
        }
        setOrders((prev) => [...data.orders!.slice().reverse(), ...prev]);
        setServerWallet((prev) =>
          prev
            ? {
                ...prev,
                balancePaise: data.balancePaise ?? prev.balancePaise,
                balanceInr: data.balanceInr ?? prev.balanceInr,
                spentInr: data.spentInr ?? prev.spentInr,
                totalOrders: data.totalOrders ?? prev.totalOrders + (data.count ?? 0),
              }
            : prev
        );
        void refreshServerWallet();
        if (data.failedCount && data.failedCount > 0) {
          toast(
            `Placed ${data.count ?? data.orders.length} orders (${data.failedCount} failed to start — open a Support Ticket for review).`,
            'info'
          );
        } else {
          toast(`${data.count ?? data.orders.length} mass orders placed atomically!`);
        }
        return { ok: true, count: data.count ?? data.orders.length, failedCount: data.failedCount ?? 0 };
      } catch {
        return { ok: false, error: 'Network error while submitting mass orders.' };
      }
    },
    [profileUser, refreshServerWallet, toast]
  );

  const requestRefill = useCallback(
    async (orderId: number) => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified) return;
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ action: 'refill', orderId }),
        });
        const data = (await res.json().catch(() => ({}))) as { order?: SmmOrder; error?: string };
        if (!res.ok || !data.order) {
          toast(data.error || 'Unable to request refill for this order.', 'error');
          return;
        }
        setOrders((prev) => prev.map((o) => (o.id === orderId ? data.order! : o)));
        toast(`Auto-refill requested for order #${orderId}.`);
      } catch {
        toast('Network error while requesting refill.', 'error');
      }
    },
    [toast]
  );

  const cancelOrder = useCallback(
    async (orderId: number) => {
      toast(
        `Self-service cancellations are disabled. Please open a Support Ticket referencing Order #${orderId} for review.`,
        'info'
      );
    },
    [toast]
  );

  const regenerateApiKey = useCallback(async (): Promise<{
    ok: boolean;
    error?: string;
    retryAfterSeconds?: number;
  }> => {
    const newKey = clampStr(generateApiKey(), 128);
    const fbUser = auth.currentUser;
    if (fbUser && fbUser.emailVerified) {
      const syncRes = await syncApiKeyToServer(fbUser, newKey, 'rotate');
      if (!syncRes.ok) {
        const message = syncRes.error || 'Could not rotate API key right now.';
        toast(message, 'error');
        return {
          ok: false,
          error: message,
          retryAfterSeconds: syncRes.retryAfterSeconds,
        };
      }
      const path = `users/${fbUser.uid}`;
      void updateDoc(doc(db, 'users', fbUser.uid), {
        apiKey: newKey,
        updatedAt: serverTimestamp(),
      }).catch((err) => {
        console.error('Failed to persist regenerated API key:', err);
        try {
          handleFirestoreError(err, OperationType.UPDATE, path);
        } catch {
          // Already logged
        }
      });
    }
    setProfileUser((prev) => (prev ? { ...prev, apiKey: newKey } : null));
    toast('New REST API v2 key created and hidden for safety.');
    return { ok: true };
  }, [syncApiKeyToServer, toast]);

  const createTicket = useCallback(
    async (
      subject: string,
      category: SupportTicket['category'],
      orderId: string,
      message: string
    ): Promise<{ ok: boolean; ticketId?: number; error?: string }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified) {
        return { ok: false, error: 'Please sign in with Google to open a ticket.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/tickets', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            action: 'create',
            subject: subject.trim(),
            category,
            orderId: orderId.trim(),
            message: message.trim(),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { ticket?: SupportTicket; error?: string };
        if (!res.ok || !data.ticket) {
          toast(data.error || 'Unable to create ticket.', 'error');
          return { ok: false, error: data.error };
        }
        setTickets((prev) => [data.ticket!, ...prev]);
        toast(`Support ticket #${data.ticket.id} created.`);
        return { ok: true, ticketId: data.ticket.id };
      } catch {
        toast('Network error while creating ticket.', 'error');
        return { ok: false, error: 'Network error' };
      }
    },
    [toast]
  );

  const replyTicket = useCallback(
    async (ticketId: number, text: string): Promise<{ ok: boolean; error?: string }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified) {
        return { ok: false, error: 'Authentication required.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/tickets', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ action: 'reply', ticketId, text: text.trim() }),
        });
        const data = (await res.json().catch(() => ({}))) as { ticket?: SupportTicket; error?: string };
        if (!res.ok || !data.ticket) {
          toast(data.error || 'Unable to send reply.', 'error');
          return { ok: false, error: data.error };
        }
        setTickets((prev) => prev.map((t) => (t.id === ticketId ? data.ticket! : t)));
        toast('Reply posted to ticket.', 'info');
        return { ok: true };
      } catch {
        toast('Network error while posting reply.', 'error');
        return { ok: false, error: 'Network error' };
      }
    },
    [toast]
  );

  const closeTicket = useCallback(
    async (ticketId: number): Promise<{ ok: boolean; error?: string }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified) {
        return { ok: false, error: 'Authentication required.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/tickets', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ action: 'close', ticketId }),
        });
        const data = (await res.json().catch(() => ({}))) as { ticket?: SupportTicket; error?: string };
        if (!res.ok || !data.ticket) {
          toast(data.error || 'Unable to close support ticket.', 'error');
          return { ok: false, error: data.error };
        }
        setTickets((prev) => prev.map((t) => (t.id === ticketId ? data.ticket! : t)));
        toast(`Support ticket #${ticketId} closed & locked. View once before auto-clear.`, 'info');
        return { ok: true };
      } catch {
        toast('Network error while closing ticket.', 'error');
        return { ok: false, error: 'Network error' };
      }
    },
    [toast]
  );

  const markClosedTicketsSeen = useCallback(async (ticketIds: number[]): Promise<void> => {
    const cleanIds = ticketIds.filter((id) => Number.isSafeInteger(id) && id > 0);
    if (cleanIds.length === 0) return;
    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.emailVerified) return;
    try {
      const idToken = await fbUser.getIdToken();
      const res = await fetchWithTimeout('/api/tickets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'mark_closed_seen', ticketIds: cleanIds }),
      });
      if (res.ok) {
        const seenIso = new Date().toISOString();
        const idSet = new Set(cleanIds);
        setTickets((prev) =>
          prev.map((t) =>
            idSet.has(t.id) && !t.customerSeenClosedAt
              ? { ...t, customerSeenClosedAt: seenIso }
              : t
          )
        );
      }
    } catch {
      // Non-blocking: will retry on next ticket tab open
    }
  }, []);

  const dismissClosedTicket = useCallback(
    async (ticketId: number): Promise<{ ok: boolean; error?: string }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified) {
        return { ok: false, error: 'Authentication required.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/tickets', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ action: 'dismiss_closed', ticketId }),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!res.ok) {
          toast(data.error || 'Unable to clear closed ticket.', 'error');
          return { ok: false, error: data.error };
        }
        setTickets((prev) => prev.filter((t) => t.id !== ticketId));
        toast(`Ticket #${ticketId} cleared from your view.`, 'info');
        return { ok: true };
      } catch {
        toast('Network error while clearing closed ticket.', 'error');
        return { ok: false, error: 'Network error' };
      }
    },
    [toast]
  );

  const orderChildPanel = useCallback(
    async (
      domain: string,
      storefrontCurrency: CurrencyCode,
      adminUsername: string
    ): Promise<{ ok: boolean; error?: string }> => {
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.emailVerified || !profileUser) {
        setLoginModalOpen(true);
        return { ok: false, error: 'Please sign in with Google first.' };
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await fetchWithTimeout('/api/child-panels', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            domain: domain.trim().toLowerCase(),
            currency: storefrontCurrency,
            adminUsername: adminUsername.trim(),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { panel?: ChildPanelOrder; error?: string };
        if (!res.ok || !data.panel) {
          return { ok: false, error: data.error || 'Could not deploy child panel.' };
        }
        setChildPanels((prev) => [data.panel!, ...prev]);
        void refreshServerWallet();
        toast(`Child Panel ${data.panel.domain} queued for deployment.`);
        return { ok: true };
      } catch {
        return { ok: false, error: 'Network error while ordering child panel.' };
      }
    },
    [profileUser, refreshServerWallet, toast]
  );

  const pathname = useMemo(() => normalizePath(locationUrl), [locationUrl]);
  const searchParams = useMemo(
    () => new URLSearchParams(locationUrl.includes('?') ? locationUrl.split('?')[1] : ''),
    [locationUrl]
  );

  useEffect(() => {
    const TITLES: Record<string, string> = {
      '/': 'PulseSMM — Social Media Marketing Panel',
      '/services': 'Services Catalog | PulseSMM',
      '/api': 'Developer API v2 Docs | PulseSMM',
      '/signup': 'Create Account | PulseSMM',
      '/dashboard': 'Dashboard | PulseSMM',
      '/admin': 'Admin Console | PulseSMM',
      '/blog': 'Blog & Guides | PulseSMM',
      '/instagram-smm-panel': 'Instagram Services | PulseSMM',
      '/youtube-smm-panel': 'YouTube Services | PulseSMM',
      '/telegram-smm-panel': 'Telegram Services | PulseSMM',
      '/facebook-smm-panel': 'Facebook Services | PulseSMM',
      '/tiktok-smm-panel': 'TikTok Services | PulseSMM',
      '/twitter-trending-services': 'Twitter / X Services | PulseSMM',
      '/linkedin-smm-panel': 'LinkedIn Services | PulseSMM',
      '/spotify-smm-panel': 'Spotify Services | PulseSMM',
      '/terms': 'Terms of Service | PulseSMM',
      '/refund-policy': 'Refund Policy | PulseSMM',
      '/policies': 'Policies & Privacy | PulseSMM',
      '/about-us': 'About Us | PulseSMM',
      '/contact-us': 'Contact Us | PulseSMM',
      '/how-it-works': 'How PulseSMM Works | PulseSMM',
      '/tutorials': 'Tutorials | PulseSMM',
      '/indian-smm-panel-faq': 'FAQ | PulseSMM',
      '/pakistan-smm-panel': 'SMM Panel Pakistan | PulseSMM',
      '/smm-paneli': 'Global SMM Panel | PulseSMM',
    };
    document.title = TITLES[pathname] || (pathname.startsWith('/blog/') ? 'Guide | PulseSMM Blog' : TITLES['/']);
  }, [pathname]);

  // Authoritative server wallet ALWAYS controls balanceInr, spentMonthInr, and totalOrders
  const effectiveUser = useMemo(() => {
    if (!profileUser) return null;
    if (serverWallet && profileUser.uid === serverWallet.uid) {
      return {
        ...profileUser,
        balanceInr: serverWallet.balanceInr,
        spentMonthInr: serverWallet.spentInr,
        totalOrders: serverWallet.totalOrders,
      };
    }
    return profileUser;
  }, [profileUser, serverWallet]);

  const value = useMemo<PanelContextValue>(
    () => ({
      pathname,
      searchParams,
      navigate,
      currency,
      detectedCountry,
      isManualCurrency,
      setCurrency,
      resetCurrencyToAuto,
      user: effectiveUser,
      authReady,
      authLoading,
      walletLoading,
      orders,
      tickets,
      childPanels,
      catalogServices,
      catalogLoading,
      refreshCatalog,
      notifications,
      dismissNotifications,
      isAdmin,
      adminRole,
      syncingOrders,
      syncMyOrders,
      fetchOrderDetails,
      loginModalOpen,
      setLoginModalOpen,
      loginWithGoogle,
      logout,
      placeOrder,
      placeMassOrders,
      requestRefill,
      cancelOrder,
      regenerateApiKey,
      createTicket,
      replyTicket,
      closeTicket,
      markClosedTicketsSeen,
      dismissClosedTicket,
      orderChildPanel,
      serverWallet,
      refreshServerWallet,
      toast,
      toasts,
    }),
    [
      pathname,
      searchParams,
      navigate,
      currency,
      detectedCountry,
      isManualCurrency,
      setCurrency,
      resetCurrencyToAuto,
      effectiveUser,
      authReady,
      authLoading,
      walletLoading,
      orders,
      tickets,
      childPanels,
      catalogServices,
      catalogLoading,
      refreshCatalog,
      notifications,
      dismissNotifications,
      isAdmin,
      adminRole,
      syncingOrders,
      syncMyOrders,
      fetchOrderDetails,
      loginModalOpen,
      loginWithGoogle,
      logout,
      placeOrder,
      placeMassOrders,
      requestRefill,
      cancelOrder,
      regenerateApiKey,
      createTicket,
      replyTicket,
      closeTicket,
      markClosedTicketsSeen,
      dismissClosedTicket,
      orderChildPanel,
      serverWallet,
      refreshServerWallet,
      toast,
      toasts,
    ]
  );

  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
};

export function usePanel() {
  const ctx = useContext(PanelContext);
  if (!ctx) throw new Error('usePanel must be used within PanelProvider');
  return ctx;
}
