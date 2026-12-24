import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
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
import type {
  ChildPanelOrder,
  CurrencyCode,
  SmmOrder,
  SmmService,
  SupportTicket,
  UserAccount,
  WalletDeposit,
} from '../types/smm';
import { calculateOrderCharge, generateApiKey, normalizePath } from '../utils/panelLogic';
import { calculateDepositBonusInr } from '../utils/paymentLogic';

interface PersistedState {
  currency: CurrencyCode;
  user: UserAccount | null;
  orders: SmmOrder[];
  deposits: WalletDeposit[];
  tickets: SupportTicket[];
  childPanels: ChildPanelOrder[];
}

const STORAGE_KEY = 'pulsesmm_panel_state_v1';

const DEFAULT_STATE: PersistedState = {
  currency: 'INR',
  user: null,
  orders: [],
  deposits: [],
  tickets: [],
  childPanels: [],
};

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
  const apiKey = clampStr(generateApiKey().replace(/^lvs_/, 'psm_'), 128);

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

async function syncGoogleUserProfile(fbUser: FirebaseUser): Promise<UserAccount> {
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
    if (incomingPhoto && incomingPhoto !== (data.photoURL || '')) {
      try {
        await updateDoc(ref, {
          photoURL: incomingPhoto,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
    return {
      uid: String(data.uid || fbUser.uid),
      username: String(data.username || defaults.username),
      email: String(data.email || defaults.email),
      firstName: String(data.firstName ?? defaults.firstName),
      lastName: String(data.lastName ?? defaults.lastName),
      whatsapp: String(data.whatsapp ?? ''),
      photoURL: incomingPhoto || String(data.photoURL ?? ''),
      authProvider: 'google',
      balanceInr: typeof data.balanceInr === 'number' ? data.balanceInr : 0,
      spentMonthInr: typeof data.spentMonthInr === 'number' ? data.spentMonthInr : 0,
      totalOrders: typeof data.totalOrders === 'number' ? data.totalOrders : 0,
      apiKey: String(data.apiKey || defaults.apiKey),
      tier:
        data.tier === 'Agency VIP' || data.tier === 'Direct Node'
          ? data.tier
          : 'Reseller',
    };
  }

  try {
    await setDoc(ref, {
      ...defaults,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  return defaults;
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

function loadInitialState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      currency: parsed.currency || 'INR',
      user: parsed.user ?? null,
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      deposits: Array.isArray(parsed.deposits) ? parsed.deposits : [],
      tickets: Array.isArray(parsed.tickets) ? parsed.tickets : [],
      childPanels: Array.isArray(parsed.childPanels) ? parsed.childPanels : [],
    };
  } catch {
    return DEFAULT_STATE;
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
  ledgerCount: number;
  ledger: ServerWalletLedgerItem[];
  persistenceMode: 'ephemeral_starter_tier_not_durable' | 'firestore_admin_transactions';
  durable: boolean;
  notice: string;
}

interface PanelContextValue {
  pathname: string;
  searchParams: URLSearchParams;
  navigate: (to: string) => void;
  currency: CurrencyCode;
  setCurrency: (c: CurrencyCode) => void;
  user: UserAccount | null;
  authReady: boolean;
  authLoading: boolean;
  orders: SmmOrder[];
  deposits: WalletDeposit[];
  tickets: SupportTicket[];
  childPanels: ChildPanelOrder[];
  loginModalOpen: boolean;
  setLoginModalOpen: (open: boolean) => void;
  loginWithGoogle: () => Promise<{ ok: boolean; error?: string }>;
  loginWithCredentials: (identifier: string, password: string) => { ok: boolean; error?: string };
  registerUser: (data: Omit<UserAccount, 'balanceInr' | 'spentMonthInr' | 'totalOrders' | 'apiKey' | 'tier'>) => void;
  logout: () => void;
  placeOrder: (params: {
    service: SmmService;
    link: string;
    quantity: number;
    isDripFeed?: boolean;
    runs?: number;
    intervalMinutes?: number;
  }) => { ok: boolean; orderId?: number; error?: string };
  placeMassOrders: (
    items: Array<{ service: SmmService; link: string; quantity: number }>
  ) => { ok: boolean; count?: number; error?: string };
  requestRefill: (orderId: number) => void;
  cancelOrder: (orderId: number) => void;
  addDeposit: (
    method: WalletDeposit['method'],
    amountInr: number,
    reference: string,
    status?: WalletDeposit['status']
  ) => void;
  regenerateApiKey: () => void;
  createTicket: (subject: string, category: SupportTicket['category'], orderId: string, message: string) => void;
  replyTicket: (ticketId: number, text: string) => void;
  orderChildPanel: (domain: string, currency: CurrencyCode, adminUsername: string) => { ok: boolean; error?: string };
  serverWallet: ServerWalletSummary | null;
  refreshServerWallet: () => Promise<void>;
  toast: (message: string, tone?: ToastItem['tone']) => void;
  toasts: ToastItem[];
}

const PanelContext = createContext<PanelContextValue | null>(null);

export const PanelProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<PersistedState>(() => loadInitialState());
  const [authReady, setAuthReady] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [locationUrl, setLocationUrl] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/'
  );
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [serverWallet, setServerWallet] = useState<ServerWalletSummary | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }, [state]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        try {
          const account = await syncGoogleUserProfile(fbUser);
          setState((prev) => ({
            ...prev,
            user:
              prev.user && prev.user.uid === account.uid
                ? {
                    ...account,
                    balanceInr: Math.max(account.balanceInr, prev.user.balanceInr),
                    spentMonthInr: Math.max(account.spentMonthInr, prev.user.spentMonthInr),
                    totalOrders: Math.max(account.totalOrders, prev.user.totalOrders),
                  }
                : account,
          }));
        } catch (err) {
          console.error('Failed to sync Google profile:', err);
          const fallback = buildGoogleProfileDefaults(fbUser);
          setState((prev) => ({
            ...prev,
            user:
              prev.user && prev.user.uid === fallback.uid
                ? {
                    ...fallback,
                    balanceInr: Math.max(fallback.balanceInr, prev.user.balanceInr),
                    spentMonthInr: Math.max(fallback.spentMonthInr, prev.user.spentMonthInr),
                    totalOrders: Math.max(fallback.totalOrders, prev.user.totalOrders),
                  }
                : fallback,
          }));
        }
      } else {
        setState((prev) =>
          prev.user?.authProvider === 'google' ? { ...prev, user: null } : prev
        );
      }
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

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

  const toast = useCallback((message: string, tone: ToastItem['tone'] = 'success') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const refreshServerWallet = useCallback(async () => {
    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.emailVerified) {
      setServerWallet(null);
      return;
    }
    try {
      const idToken = await fbUser.getIdToken();
      const res = await fetch('/api/wallet/summary', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as ServerWalletSummary;
      if (data && typeof data.balanceInr === 'number' && Array.isArray(data.ledger)) {
        setServerWallet(data);
      }
    } catch {
      // Non-fatal; preview/offline environments keep existing state
    }
  }, []);

  useEffect(() => {
    if (authReady && state.user?.authProvider === 'google') {
      void refreshServerWallet();
    } else if (authReady && !state.user) {
      setServerWallet(null);
    }
  }, [authReady, state.user?.uid, state.user?.authProvider, refreshServerWallet]);

  const navigate = useCallback((to: string) => {
    if (to.startsWith('http://') || to.startsWith('https://') || to.startsWith('mailto:') || to.startsWith('tel:')) {
      return;
    }
    const target = to.startsWith('/') ? to : `/${to}`;
    window.history.pushState({}, '', target);
    setLocationUrl(target);
    if (!target.includes('#')) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const setCurrency = useCallback((currency: CurrencyCode) => {
    setState((prev) => ({ ...prev, currency }));
  }, []);

  const loginWithGoogle = useCallback(async () => {
    setAuthLoading(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      let account: UserAccount;
      try {
        account = await syncGoogleUserProfile(cred.user);
      } catch (err) {
        console.error('Failed to sync Google profile after sign-in:', err);
        account = buildGoogleProfileDefaults(cred.user);
      }
      setState((prev) => ({
        ...prev,
        user:
          prev.user && prev.user.uid === account.uid
            ? {
                ...account,
                balanceInr: Math.max(account.balanceInr, prev.user.balanceInr),
                spentMonthInr: Math.max(account.spentMonthInr, prev.user.spentMonthInr),
                totalOrders: Math.max(account.totalOrders, prev.user.totalOrders),
              }
            : account,
      }));
      setLoginModalOpen(false);
      toast(`Signed in as ${account.email || account.username}.`);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getGoogleAuthErrorMessage(error) };
    } finally {
      setAuthLoading(false);
    }
  }, [toast]);

  const loginWithCredentials = useCallback(
    (identifier: string, password: string) => {
      if (identifier.trim().length < 3) {
        return { ok: false, error: 'Enter your username or email address.' };
      }
      if (password.length < 4) {
        return { ok: false, error: 'Password must be at least 4 characters.' };
      }
      const cleanId = identifier.trim();
      const username = cleanId.includes('@') ? cleanId.split('@')[0] : cleanId;
      setState((prev) => ({
        ...prev,
        user: {
          username,
          email: cleanId.includes('@') ? cleanId : `${username}@pulsesmm.com`,
          firstName: username,
          lastName: '',
          whatsapp: '',
          authProvider: 'local',
          balanceInr: 0,
          spentMonthInr: 0,
          totalOrders: 0,
          apiKey: generateApiKey().replace(/^lvs_/, 'psm_'),
          tier: 'Reseller',
        },
      }));
      setLoginModalOpen(false);
      toast('Signed in locally (preview mode). Use Google Sign-In for verified payments.', 'info');
      return { ok: true };
    },
    [toast]
  );

  const registerUser = useCallback(
    (data: Omit<UserAccount, 'balanceInr' | 'spentMonthInr' | 'totalOrders' | 'apiKey' | 'tier'>) => {
      const account: UserAccount = {
        ...data,
        authProvider: 'local',
        balanceInr: 0,
        spentMonthInr: 0,
        totalOrders: 0,
        apiKey: generateApiKey().replace(/^lvs_/, 'psm_'),
        tier: 'Reseller',
      };
      setState((prev) => ({ ...prev, user: account }));
      toast('Account created successfully. Add funds inside your dashboard to start ordering.');
    },
    [toast]
  );

  const logout = useCallback(() => {
    setState((prev) => ({ ...prev, user: null }));
    if (auth.currentUser) {
      void signOut(auth).catch((err) => {
        console.error('Firebase signOut error:', err);
      });
    }
    toast('Signed out successfully.', 'info');
    navigate('/');
  }, [navigate, toast]);

  const placeOrder = useCallback(
    (params: {
      service: SmmService;
      link: string;
      quantity: number;
      isDripFeed?: boolean;
      runs?: number;
      intervalMinutes?: number;
    }) => {
      if (!state.user) {
        setLoginModalOpen(true);
        return { ok: false, error: 'Please sign in to place an order.' };
      }
      const runs = params.isDripFeed ? Math.max(2, Math.floor(params.runs || 2)) : 1;
      const chargeInr = calculateOrderCharge(params.service.ratePer1kInr, params.quantity, runs);
      let placedId = 0;
      let rejected = false;

      setState((prev) => {
        if (!prev.user || chargeInr > prev.user.balanceInr || chargeInr <= 0) {
          rejected = true;
          return prev;
        }
        const maxId = prev.orders.reduce((acc, o) => Math.max(acc, o.id), 100000);
        const nextId = maxId + 1;
        placedId = nextId;
        const newOrder: SmmOrder = {
          id: nextId,
          serviceId: params.service.id,
          serviceName: params.service.name,
          platform: params.service.platform,
          link: params.link.trim(),
          quantity: params.quantity * runs,
          chargeInr,
          startCount: 0,
          remains: params.quantity * runs,
          status: 'Pending',
          createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
          dripFeed: params.isDripFeed
            ? { runs, intervalMinutes: params.intervalMinutes || 60 }
            : undefined,
          refillAllowed: params.service.refill,
          cancelAllowed: params.service.cancel,
        };
        return {
          ...prev,
          user: {
            ...prev.user,
            balanceInr: Math.round((prev.user.balanceInr - chargeInr) * 100) / 100,
            spentMonthInr: Math.round((prev.user.spentMonthInr + chargeInr) * 100) / 100,
            totalOrders: prev.user.totalOrders + 1,
          },
          orders: [newOrder, ...prev.orders],
        };
      });

      if (rejected || placedId === 0) {
        return { ok: false, error: 'Insufficient wallet balance. Add funds first.' };
      }
      toast(`Order #${placedId} placed successfully!`);
      return { ok: true, orderId: placedId };
    },
    [state.user, toast]
  );

  const placeMassOrders = useCallback(
    (items: Array<{ service: SmmService; link: string; quantity: number }>) => {
      if (!state.user) {
        setLoginModalOpen(true);
        return { ok: false, error: 'Please sign in to place orders.' };
      }
      if (items.length === 0) {
        return { ok: false, error: 'No valid orders to submit.' };
      }
      const totalCharge =
        Math.round(
          items.reduce((sum, item) => sum + calculateOrderCharge(item.service.ratePer1kInr, item.quantity, 1), 0) *
            10000
        ) / 10000;
      if (totalCharge <= 0) {
        return { ok: false, error: 'Invalid order total.' };
      }
      let insufficient = false;
      setState((prev) => {
        if (!prev.user || totalCharge > prev.user.balanceInr) {
          insufficient = true;
          return prev;
        }
        const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
        let nextId = prev.orders.reduce((acc, o) => Math.max(acc, o.id), 100000);
        const created: SmmOrder[] = items.map((item) => {
          nextId += 1;
          return {
            id: nextId,
            serviceId: item.service.id,
            serviceName: item.service.name,
            platform: item.service.platform,
            link: item.link.trim(),
            quantity: item.quantity,
            chargeInr: calculateOrderCharge(item.service.ratePer1kInr, item.quantity, 1),
            startCount: 0,
            remains: item.quantity,
            status: 'Pending',
            createdAt: now,
            refillAllowed: item.service.refill,
            cancelAllowed: item.service.cancel,
          };
        });
        return {
          ...prev,
          user: {
            ...prev.user,
            balanceInr: Math.round((prev.user.balanceInr - totalCharge) * 100) / 100,
            spentMonthInr: Math.round((prev.user.spentMonthInr + totalCharge) * 100) / 100,
            totalOrders: prev.user.totalOrders + created.length,
          },
          orders: [...created.reverse(), ...prev.orders],
        };
      });
      if (insufficient) {
        return { ok: false, error: 'Insufficient wallet balance for mass order batch.' };
      }
      toast(`${items.length} mass orders placed atomically!`);
      return { ok: true, count: items.length };
    },
    [state.user, toast]
  );

  const requestRefill = useCallback(
    (orderId: number) => {
      setState((prev) => ({
        ...prev,
        orders: prev.orders.map((o) =>
          o.id === orderId ? { ...o, refillRequested: true, status: o.status === 'Partial' ? 'In Progress' : o.status } : o
        ),
      }));
      toast(`Auto-refill requested for order #${orderId}.`);
    },
    [toast]
  );

  const cancelOrder = useCallback(
    (orderId: number) => {
      const outcome: { refundedAmount: number | null } = { refundedAmount: null };
      setState((prev) => {
        const target = prev.orders.find((o) => o.id === orderId);
        if (!target || !target.cancelAllowed || target.status === 'Cancelled' || target.status === 'Completed') {
          return prev;
        }
        outcome.refundedAmount = target.chargeInr;
        return {
          ...prev,
          orders: prev.orders.map((o) =>
            o.id === orderId ? { ...o, status: 'Cancelled', cancelAllowed: false, remains: 0 } : o
          ),
          user: prev.user
            ? { ...prev.user, balanceInr: Math.round((prev.user.balanceInr + target.chargeInr) * 100) / 100 }
            : null,
        };
      });
      if (outcome.refundedAmount !== null) {
        toast(`Order #${orderId} cancelled. ₹${outcome.refundedAmount.toFixed(2)} refunded to balance.`);
      }
    },
    [toast]
  );

  const addDeposit = useCallback(
    (
      method: WalletDeposit['method'],
      amountInr: number,
      reference: string,
      status: WalletDeposit['status'] = 'Completed'
    ) => {
      if (!Number.isFinite(amountInr) || amountInr <= 0) return;
      const cleanRef = reference.trim() || `UTR${Date.now().toString().slice(-10)}`;
      const { bonusInr } = calculateDepositBonusInr(amountInr);
      const randBytes = new Uint8Array(3);
      globalThis.crypto.getRandomValues(randBytes);
      const shortHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      let duplicate = false;
      setState((prev) => {
        if (prev.deposits.some((d) => d.reference.trim().toLowerCase() === cleanRef.toLowerCase())) {
          duplicate = true;
          return prev;
        }
        const deposit: WalletDeposit = {
          id: `DEP-${shortHex}`,
          method,
          amountInr,
          bonusInr,
          reference: cleanRef,
          status,
          createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
        };
        return {
          ...prev,
          deposits: [deposit, ...prev.deposits],
          user:
            status === 'Completed' && prev.user
              ? {
                  ...prev.user,
                  balanceInr: Math.round((prev.user.balanceInr + amountInr + bonusInr) * 100) / 100,
                }
              : prev.user,
        };
      });
      if (duplicate) return;
      if (status === 'Pending') {
        toast(`Deposit request of ₹${amountInr.toFixed(2)} submitted as Pending verification.`, 'info');
        return;
      }
      toast(
        bonusInr > 0
          ? `Verified! Added ₹${amountInr.toFixed(2)} + ₹${bonusInr.toFixed(2)} bonus via ${method}.`
          : `Verified! Added ₹${amountInr.toFixed(2)} via ${method}.`
      );
    },
    [toast]
  );

  const regenerateApiKey = useCallback(() => {
    const newKey = clampStr(generateApiKey().replace(/^lvs_/, 'psm_'), 128);
    setState((prev) => ({
      ...prev,
      user: prev.user ? { ...prev.user, apiKey: newKey } : null,
    }));
    const fbUser = auth.currentUser;
    if (fbUser && fbUser.emailVerified && state.user?.authProvider === 'google') {
      const path = `users/${fbUser.uid}`;
      void updateDoc(doc(db, 'users', fbUser.uid), {
        apiKey: newKey,
        updatedAt: serverTimestamp(),
      }).catch((err) => {
        console.error('Failed to persist regenerated API key:', err);
        try {
          handleFirestoreError(err, OperationType.UPDATE, path);
        } catch {
          // Already logged structured error above
        }
      });
    }
    toast('New REST API v2 key generated.');
  }, [state.user?.authProvider, toast]);

  const createTicket = useCallback(
    (subject: string, category: SupportTicket['category'], orderId: string, message: string) => {
      const ticket: SupportTicket = {
        id: (state.tickets[0]?.id ?? 1000) + 1,
        subject: subject.trim(),
        category,
        orderId: orderId.trim() || undefined,
        status: 'Open',
        updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
        messages: [
          {
            sender: 'user',
            text: message.trim(),
            time: new Date().toISOString().slice(0, 16).replace('T', ' '),
          },
        ],
      };
      setState((prev) => ({ ...prev, tickets: [ticket, ...prev.tickets] }));
      toast(`Support ticket #${ticket.id} created.`);
    },
    [state.tickets, toast]
  );

  const replyTicket = useCallback(
    (ticketId: number, text: string) => {
      const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
      setState((prev) => ({
        ...prev,
        tickets: prev.tickets.map((t) =>
          t.id === ticketId
            ? {
                ...t,
                status: 'Open',
                updatedAt: now,
                messages: [...t.messages, { sender: 'user', text: text.trim(), time: now }],
              }
            : t
        ),
      }));
      toast('Reply posted to ticket.', 'info');
    },
    [toast]
  );

  const orderChildPanel = useCallback(
    (domain: string, currency: CurrencyCode, adminUsername: string) => {
      const monthlyPriceInr = 2100;
      if (!state.user) {
        setLoginModalOpen(true);
        return { ok: false, error: 'Please sign in first.' };
      }
      const randBytes = new Uint8Array(2);
      globalThis.crypto.getRandomValues(randBytes);
      const shortHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      let insufficient = false;
      const panel: ChildPanelOrder = {
        id: `CP-${shortHex}`,
        domain: domain.trim().toLowerCase().slice(0, 253),
        currency,
        adminUsername: adminUsername.trim().slice(0, 64),
        monthlyPriceInr,
        status: 'Deploying',
        createdAt: new Date().toISOString().slice(0, 10),
      };
      setState((prev) => {
        if (!prev.user || prev.user.balanceInr < monthlyPriceInr) {
          insufficient = true;
          return prev;
        }
        return {
          ...prev,
          childPanels: [panel, ...prev.childPanels],
          user: {
            ...prev.user,
            balanceInr: Math.round((prev.user.balanceInr - monthlyPriceInr) * 100) / 100,
          },
        };
      });
      if (insufficient) {
        return { ok: false, error: 'Insufficient balance. Please add funds first.' };
      }
      toast(`Child Panel ${panel.domain} queued for deployment.`);
      return { ok: true };
    },
    [state.user, toast]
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
      '/how-luvsmm-works': 'How PulseSMM Works | PulseSMM',
      '/tutorials': 'Tutorials | PulseSMM',
      '/indian-smm-panel-faq': 'FAQ | PulseSMM',
      '/pakistan-smm-panel': 'SMM Panel Pakistan | PulseSMM',
      '/smm-paneli': 'Global SMM Panel | PulseSMM',
    };
    document.title = TITLES[pathname] || (pathname.startsWith('/blog/') ? 'Guide | PulseSMM Blog' : TITLES['/']);
  }, [pathname]);

  const value: PanelContextValue = {
    pathname,
    searchParams,
    navigate,
    currency: state.currency,
    setCurrency,
    user: state.user,
    authReady,
    authLoading,
    orders: state.orders,
    deposits: state.deposits,
    tickets: state.tickets,
    childPanels: state.childPanels,
    loginModalOpen,
    setLoginModalOpen,
    loginWithGoogle,
    loginWithCredentials,
    registerUser,
    logout,
    placeOrder,
    placeMassOrders,
    requestRefill,
    cancelOrder,
    addDeposit,
    regenerateApiKey,
    createTicket,
    replyTicket,
    orderChildPanel,
    serverWallet,
    refreshServerWallet,
    toast,
    toasts,
  };

  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
};

export function usePanel() {
  const ctx = useContext(PanelContext);
  if (!ctx) throw new Error('usePanel must be used within PanelProvider');
  return ctx;
}
