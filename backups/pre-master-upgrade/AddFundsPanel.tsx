import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wallet,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { formatCooldownLabel, useActionCooldowns } from '../hooks/useActionCooldown';
import { auth } from '../lib/firebase';
import type { WalletDeposit } from '../types/smm';
import { formatCurrency } from '../utils/panelLogic';
import {
  calculateDepositBonusInr,
  formatCountdown,
  isValidUtr,
  MAX_DEPOSIT_INR,
  MIN_DEPOSIT_INR,
  QR_SESSION_TTL_SECONDS,
  QUICK_DEPOSIT_AMOUNTS_INR,
  safeHttpsUrl,
  safeQrImageUrl,
  safeUpiUri,
  validateDepositAmountInr,
} from '../utils/paymentLogic';
import { parseRetryAfterHeader } from '../utils/rateLimitPolicy';

const FUNDS_COOLDOWN_KEYS = [
  'qr_create',
  'qr_verify_manual',
  'razorpay_checkout',
  'direct_upi_utr',
  'manual_deposit',
] as const;

interface PaymentConfigResponse {
  famgatewayConfigured?: boolean;
  configured: boolean;
  upiConfigured?: boolean;
  qrMode?: 'famgateway' | 'razorpay_qr' | 'direct_upi' | 'unconfigured';
  qrTtlSeconds?: number;
  provider: string;
  keyId: string | null;
  currency: string;
  minAmountInr: number;
  maxAmountInr: number;
}

interface ActiveQrSession {
  sessionId: string;
  mode: 'famgateway' | 'razorpay_qr' | 'direct_upi';
  qrImageUrl: string;
  upiDeepLink?: string;
  checkoutUrl?: string;
  payableAmountInr?: number;
  payeeName?: string;
  amountInr: number;
  bonusRate: number;
  bonusInr: number;
  totalCreditInr: number;
  expiresAt: number;
  ttlSeconds: number;
  status: 'pending' | 'paid' | 'expired';
  paymentId?: string;
}

interface RazorpayHandlerPayload {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  theme?: {
    color?: string;
  };
  modal?: {
    ondismiss?: () => void;
  };
  handler: (response: RazorpayHandlerPayload) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void };
  }
}

const MANUAL_METHODS: WalletDeposit['method'][] = [
  'UPI / Paytm QR',
  'PhonePe / GPay',
  'Binance Pay / USDT',
  'JazzCash / Easypaisa',
];

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

const ACTIVE_QR_STORAGE_KEY = 'pulsesmm_active_qr_v1';

function loadSavedQrSession(): ActiveQrSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ACTIVE_QR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveQrSession;
    if (!parsed || typeof parsed.sessionId !== 'string' || typeof parsed.expiresAt !== 'number') {
      return null;
    }
    const sanitizedQr = safeQrImageUrl(parsed.qrImageUrl);
    const sanitizedUpi = safeUpiUri(parsed.upiDeepLink);
    const sanitizedCheckout = safeHttpsUrl(parsed.checkoutUrl);
    const nextSession: ActiveQrSession = {
      ...parsed,
      qrImageUrl: sanitizedQr || '',
      upiDeepLink: sanitizedUpi || undefined,
      checkoutUrl: sanitizedCheckout || undefined,
      status: parsed.status === 'pending' && parsed.expiresAt < Date.now() ? 'expired' : parsed.status,
    };
    if (!nextSession.qrImageUrl && !nextSession.upiDeepLink && !nextSession.checkoutUrl) {
      return null;
    }
    return nextSession;
  } catch {
    return null;
  }
}

export const AddFundsPanel: React.FC = () => {
  const { user, currency, deposits, addDeposit } = usePanel();
  const [mode, setMode] = useState<'qr' | 'razorpay' | 'manual'>('qr');
  const [amountInr, setAmountInr] = useState<number>(1000);
  const [manualMethod, setManualMethod] = useState<WalletDeposit['method']>('UPI / Paytm QR');
  const [manualRef, setManualRef] = useState('');
  const [utrInput, setUtrInput] = useState('');
  const [config, setConfig] = useState<PaymentConfigResponse | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [checkingNow, setCheckingNow] = useState(false);
  const [pollNote, setPollNote] = useState('');
  const [error, setError] = useState('');
  const [qrSession, setQrSession] = useState<ActiveQrSession | null>(() => loadSavedQrSession());
  const [remainingSeconds, setRemainingSeconds] = useState<number>(QR_SESSION_TTL_SECONDS);
  const pollRef = useRef<number | null>(null);
  const depositsRef = useRef<WalletDeposit[]>(deposits);
  const creditedRefs = useRef<Set<string>>(new Set());
  const { getRemaining, consume, applyServerCooldown } = useActionCooldowns(FUNDS_COOLDOWN_KEYS);

  const qrCreateCooldown = getRemaining('qr_create');
  const qrVerifyCooldown = getRemaining('qr_verify_manual');
  const rzpCooldown = getRemaining('razorpay_checkout');
  const utrCooldown = getRemaining('direct_upi_utr');
  const manualCooldown = getRemaining('manual_deposit');

  useEffect(() => {
    depositsRef.current = deposits;
  }, [deposits]);

  useEffect(() => {
    try {
      if (qrSession) {
        localStorage.setItem(ACTIVE_QR_STORAGE_KEY, JSON.stringify(qrSession));
      } else {
        localStorage.removeItem(ACTIVE_QR_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [qrSession]);

  useEffect(() => {
    let active = true;
    const fetchConfig = async () => {
      try {
        const res = await fetch('/api/payments/config');
        if (!res.ok) throw new Error('Unable to load payment config.');
        const data = (await res.json()) as PaymentConfigResponse;
        if (active) setConfig(data);
      } catch {
        if (active) {
          setConfig({
            famgatewayConfigured: false,
            configured: false,
            upiConfigured: false,
            qrMode: 'unconfigured',
            qrTtlSeconds: QR_SESSION_TTL_SECONDS,
            provider: 'unconfigured',
            keyId: null,
            currency: 'INR',
            minAmountInr: MIN_DEPOSIT_INR,
            maxAmountInr: MAX_DEPOSIT_INR,
          });
        }
      } finally {
        if (active) setConfigLoading(false);
      }
    };
    void fetchConfig();
    return () => {
      active = false;
    };
  }, []);

  // Countdown timer for active QR scanner session
  useEffect(() => {
    if (!qrSession || qrSession.status !== 'pending') return;

    const tick = () => {
      const secs = Math.max(0, Math.floor((qrSession.expiresAt - Date.now()) / 1000));
      setRemainingSeconds(secs);
      if (secs <= 0) {
        setQrSession((prev) => (prev && prev.status === 'pending' ? { ...prev, status: 'expired' } : prev));
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [qrSession?.sessionId, qrSession?.expiresAt, qrSession?.status]);

  const checkQrPaymentStatus = async (
    sessionId: string,
    sessionMode: ActiveQrSession['mode'],
    fallbackAmountInr: number,
    manualTrigger = false
  ) => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      if (manualTrigger) {
        setPollNote('Please sign in with Google to verify your payment status.');
      }
      return;
    }
    if (manualTrigger) {
      const check = consume('qr_verify_manual');
      if (!check.allowed) {
        setPollNote(check.message || 'Please wait before checking payment status again.');
        return;
      }
      setCheckingNow(true);
      setPollNote('');
    }
    try {
      const idToken = await fbUser.getIdToken();
      const res = await fetch(`/api/payments/qr/status/${encodeURIComponent(sessionId)}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) {
        if (res.status === 429) {
          const retryAfter = parseRetryAfterHeader(res.headers.get('Retry-After'), 15);
          applyServerCooldown('qr_verify_manual', retryAfter);
          if (manualTrigger) {
            setPollNote(`Too many status checks. Please wait ${retryAfter}s and try again.`);
          }
          return;
        }
        if (manualTrigger) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setPollNote(errData.error || `Unable to check payment status (HTTP ${res.status}).`);
        }
        return;
      }
      const data = (await res.json()) as {
        status?: 'pending' | 'paid' | 'expired';
        alreadyCredited?: boolean;
        paymentId?: string;
        amountInr?: number;
        gatewayStatus?: string;
        gatewayMessage?: string;
      };
      if (data.status === 'paid') {
        if (pollRef.current) {
          window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
        const paymentRef = (data.paymentId || sessionId).trim();
        setPollNote('');
        setQrSession((prev) =>
          prev && prev.sessionId === sessionId
            ? { ...prev, status: 'paid', paymentId: paymentRef }
            : prev
        );
        const alreadyInDeposits = depositsRef.current.some(
          (d) => d.reference.trim().toLowerCase() === paymentRef.toLowerCase()
        );
        if (!alreadyInDeposits && !creditedRefs.current.has(paymentRef)) {
          creditedRefs.current.add(paymentRef);
          addDeposit(
            sessionMode === 'famgateway'
              ? 'FamGateway (UPI QR)'
              : 'Razorpay (UPI / Card / QR)',
            data.amountInr || fallbackAmountInr,
            paymentRef,
            'Completed'
          );
        }
      } else if (data.status === 'expired') {
        setPollNote('');
        setQrSession((prev) =>
          prev && prev.sessionId === sessionId ? { ...prev, status: 'expired' } : prev
        );
      } else {
        if (data.gatewayMessage) {
          setPollNote(data.gatewayMessage);
        } else if (manualTrigger) {
          const statusLabel =
            data.gatewayStatus && data.gatewayStatus !== 'unknown'
              ? ` (${data.gatewayStatus})`
              : '';
          setPollNote(
            `Still pending on FamGateway${statusLabel}. UPI confirmation can take a few seconds — we'll keep checking automatically.`
          );
        }
      }
    } catch {
      if (manualTrigger) {
        setPollNote('Network error while checking status. Please try again.');
      }
    } finally {
      if (manualTrigger) {
        setCheckingNow(false);
      }
    }
  };

  // Auto-poll server status when FamGateway or Razorpay Dynamic UPI QR is active
  useEffect(() => {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }

    const isAutoPollingMode =
      qrSession?.mode === 'famgateway' || qrSession?.mode === 'razorpay_qr';
    if (!qrSession || qrSession.status !== 'pending' || !isAutoPollingMode) {
      return;
    }

    const sessionId = qrSession.sessionId;
    const sessionMode = qrSession.mode;
    const fallbackAmt = qrSession.amountInr;

    const initialTimer = window.setTimeout(() => {
      void checkQrPaymentStatus(sessionId, sessionMode, fallbackAmt, false);
    }, 2000);

    pollRef.current = window.setInterval(() => {
      void checkQrPaymentStatus(sessionId, sessionMode, fallbackAmt, false);
    }, 3500);

    return () => {
      window.clearTimeout(initialTimer);
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [qrSession?.sessionId, qrSession?.mode, qrSession?.status, qrSession?.amountInr, addDeposit]);

  const breakdown = calculateDepositBonusInr(amountInr);
  const validation = validateDepositAmountInr(amountInr);
  const qrMode = config?.qrMode || 'unconfigured';
  const qrReady = qrMode === 'famgateway' || qrMode === 'razorpay_qr' || qrMode === 'direct_upi';

  const handleGenerateQr = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setPollNote('');
    setUtrInput('');

    if (!validation.valid) {
      setError(validation.error || 'Enter a valid amount.');
      return;
    }

    if (!qrReady) {
      setError(
        'FamGateway is not configured yet. Add FAMGATEWAY_API_KEY in Settings → Secrets for automatic UPI QR balance credits.'
      );
      return;
    }

    const fbUser = auth.currentUser;
    if (!fbUser) {
      setError('Please sign in with Google to generate a verified payment QR code.');
      return;
    }

    const check = consume('qr_create');
    if (!check.allowed) {
      setError(check.message || 'Please wait before generating another QR code.');
      return;
    }

    setSubmitting(true);
    try {
      const idToken = await fbUser.getIdToken();
      const res = await fetch('/api/payments/qr/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ amountInr: breakdown.amountInr }),
      });
      const data = (await res.json()) as {
        sessionId?: string;
        mode?: 'famgateway' | 'razorpay_qr' | 'direct_upi';
        qrImageUrl?: string | null;
        upiDeepLink?: string | null;
        checkoutUrl?: string | null;
        payableAmountInr?: number;
        payeeName?: string;
        amountInr?: number;
        bonusRate?: number;
        bonusInr?: number;
        totalCreditInr?: number;
        expiresAt?: number;
        error?: string;
      };
      if (res.status === 429) {
        const retryAfter = parseRetryAfterHeader(res.headers.get('Retry-After'), 15);
        applyServerCooldown('qr_create', retryAfter);
        throw new Error(data.error || `Too many QR requests. Please wait ${retryAfter}s and try again.`);
      }
      if (!res.ok || !data.sessionId || !data.mode || !data.expiresAt) {
        throw new Error(data.error || 'Could not generate QR code.');
      }

      let qrImageUrl = safeQrImageUrl(data.qrImageUrl) || '';
      const safeUpi = safeUpiUri(data.upiDeepLink) || undefined;
      const safeCheckout = safeHttpsUrl(data.checkoutUrl) || undefined;
      if (!qrImageUrl && safeUpi) {
        qrImageUrl = await QRCode.toDataURL(safeUpi, {
          width: 240,
          margin: 2,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
      }

      if (!qrImageUrl && !safeCheckout) {
        throw new Error('Could not render QR image. Please try again.');
      }

      const ttlSeconds = Math.max(1, Math.floor((data.expiresAt - Date.now()) / 1000));
      setRemainingSeconds(ttlSeconds);
      setQrSession({
        sessionId: data.sessionId,
        mode: data.mode,
        qrImageUrl,
        upiDeepLink: safeUpi,
        checkoutUrl: safeCheckout,
        payableAmountInr: data.payableAmountInr,
        payeeName: data.payeeName,
        amountInr: data.amountInr ?? breakdown.amountInr,
        bonusRate: data.bonusRate ?? breakdown.bonusRate,
        bonusInr: data.bonusInr ?? breakdown.bonusInr,
        totalCreditInr: data.totalCreditInr ?? breakdown.totalCreditInr,
        expiresAt: data.expiresAt,
        ttlSeconds,
        status: 'pending',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start QR payment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDirectUpiUtrSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!qrSession) return;
    if (!isValidUtr(utrInput)) {
      setError('Enter a valid 8–22 character alphanumeric UTR / transaction reference ID.');
      return;
    }
    const check = consume('direct_upi_utr');
    if (!check.allowed) {
      setError(check.message || 'Please wait before submitting another UTR.');
      return;
    }
    addDeposit('UPI / Paytm QR', qrSession.amountInr, utrInput.trim().toUpperCase(), 'Pending');
    setUtrInput('');
    setQrSession(null);
  };

  const handleRazorpayCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!validation.valid) {
      setError(validation.error || 'Enter a valid amount.');
      return;
    }

    if (!config?.configured || !config.keyId) {
      setError(
        'Live Razorpay payments are not enabled yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings → Secrets.'
      );
      return;
    }

    const fbUser = auth.currentUser;
    if (!fbUser) {
      setError('Please sign in with Google to make a verified Razorpay payment.');
      return;
    }

    const check = consume('razorpay_checkout');
    if (!check.allowed) {
      setError(check.message || 'Please wait before starting another checkout.');
      return;
    }

    setSubmitting(true);
    try {
      const idToken = await fbUser.getIdToken();
      const loaded = await loadRazorpayCheckoutScript();
      if (!loaded || !window.Razorpay) {
        throw new Error('Could not load Razorpay Checkout. Check your internet connection and try again.');
      }

      const orderRes = await fetch('/api/payments/razorpay/order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ amountInr: breakdown.amountInr }),
      });
      const orderData = (await orderRes.json()) as {
        orderId?: string;
        amountPaise?: number;
        currency?: string;
        keyId?: string;
        error?: string;
      };
      if (orderRes.status === 429) {
        const retryAfter = parseRetryAfterHeader(orderRes.headers.get('Retry-After'), 15);
        applyServerCooldown('razorpay_checkout', retryAfter);
        throw new Error(orderData.error || `Too many checkout requests. Please wait ${retryAfter}s and try again.`);
      }
      if (!orderRes.ok || !orderData.orderId || !orderData.keyId || !orderData.amountPaise) {
        throw new Error(orderData.error || 'Failed to start payment checkout.');
      }

      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amountPaise,
        currency: orderData.currency || 'INR',
        name: 'PulseSMM',
        description: `Wallet top-up (${formatCurrency(breakdown.amountInr, 'INR')})`,
        order_id: orderData.orderId,
        prefill: {
          name: user?.username || fbUser.displayName || '',
          email: user?.email || fbUser.email || '',
          contact: user?.whatsapp || '',
        },
        theme: { color: '#7c3aed' },
        modal: {
          ondismiss: () => {
            setSubmitting(false);
          },
        },
        handler: async (paymentResponse) => {
          try {
            const verifyRes = await fetch('/api/payments/razorpay/verify', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify(paymentResponse),
            });
            const verifyData = (await verifyRes.json()) as {
              verified?: boolean;
              paymentId?: string;
              amountInr?: number;
              error?: string;
            };
            if (verifyRes.status === 429) {
              const retryAfter = parseRetryAfterHeader(verifyRes.headers.get('Retry-After'), 15);
              applyServerCooldown('razorpay_checkout', retryAfter);
            }
            if (!verifyRes.ok || !verifyData.verified) {
              setError(verifyData.error || 'Payment verification failed.');
              return;
            }
            addDeposit(
              'Razorpay (UPI / Card / QR)',
              verifyData.amountInr || breakdown.amountInr,
              verifyData.paymentId || paymentResponse.razorpay_payment_id,
              'Completed'
            );
            setError('');
          } catch {
            setError('Network error while verifying your payment. Please contact support with your payment ID.');
          } finally {
            setSubmitting(false);
          }
        },
      });

      rzp.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start checkout.');
      setSubmitting(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!validation.valid) {
      setError(validation.error || 'Enter a valid amount.');
      return;
    }
    if (manualRef.trim().length < 6) {
      setError('Enter your transaction / UTR reference ID (at least 6 characters).');
      return;
    }
    const check = consume('manual_deposit');
    if (!check.allowed) {
      setError(check.message || 'Please wait before submitting another manual deposit.');
      return;
    }

    addDeposit(manualMethod, breakdown.amountInr, manualRef.trim(), 'Pending');
    setManualRef('');
  };

  const progressPct = qrSession
    ? Math.max(0, Math.min(100, (remainingSeconds / qrSession.ttlSeconds) * 100))
    : 100;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold text-slate-900">Add Funds (0% Gateway Fee)</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Scan a timed FamGateway UPI QR code for automatic balance credits. Deposit ₹2,000+ for 3% bonus or ₹10,000+ for 5% bonus.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 shrink-0">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>256-bit Secured</span>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50 p-1 gap-1">
        <button
          type="button"
          onClick={() => {
            setMode('qr');
            setError('');
          }}
          className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
            mode === 'qr' ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
          <span>UPI QR Scanner</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('razorpay');
            setError('');
          }}
          className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
            mode === 'razorpay' ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Card / Checkout</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('manual');
            setError('');
          }}
          className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
            mode === 'manual' ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Manual Transfer</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-medium text-red-700 flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* TAB 1: TIMED UPI QR SCANNER */}
      {mode === 'qr' && (
        <div key="tab-qr" className="anim-panel-enter rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-4">
          {!qrSession ? (
            <form onSubmit={handleGenerateQr} className="space-y-4">
              {!configLoading && !qrReady && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
                  <Lock className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-bold">Connect FamGateway to accept live UPI QR payments</p>
                    <p className="text-amber-800">
                      Add <code className="font-mono bg-amber-100 px-1 rounded">FAMGATEWAY_API_KEY</code> in{' '}
                      <strong>Settings → Secrets</strong> for <strong>automatic instant balance credits</strong>.
                      Optional alternatives: Razorpay keys or direct <code className="font-mono bg-amber-100 px-1 rounded">UPI_ID</code> (UTR review).
                    </p>
                  </div>
                </div>
              )}

              {!configLoading && qrMode === 'famgateway' && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs font-semibold text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>FamGateway connected — balance credits automatically after payment verification.</span>
                </div>
              )}

              <div>
                <div className="text-xs font-bold text-slate-700 mb-2">Choose Amount (INR)</div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {QUICK_DEPOSIT_AMOUNTS_INR.map((amt) => {
                    const info = calculateDepositBonusInr(amt);
                    const selected = amountInr === amt;
                    return (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setAmountInr(amt)}
                        className={`rounded-xl border px-3 py-2.5 text-center transition-colors cursor-pointer ${
                          selected
                            ? 'border-violet-600 bg-violet-600 text-white shadow-xs'
                            : 'border-slate-200 bg-white text-slate-800 hover:border-violet-300'
                        }`}
                      >
                        <div className="text-sm font-extrabold font-mono tabular-nums">
                          ₹{amt.toLocaleString('en-IN')}
                        </div>
                        {info.bonusRate > 0 ? (
                          <div
                            className={`text-[10px] font-bold mt-0.5 ${
                              selected ? 'text-violet-100' : 'text-emerald-700'
                            }`}
                          >
                            +{info.bonusRate}% Bonus
                          </div>
                        ) : (
                          <div className={`text-[10px] mt-0.5 ${selected ? 'text-violet-100' : 'text-slate-400'}`}>
                            5:00 Timer
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                <div className="md:col-span-5">
                  <label htmlFor="qr-amount" className="block text-xs font-bold text-slate-700 mb-1.5">
                    Custom Amount (INR ₹)
                  </label>
                  <input
                    id="qr-amount"
                    type="number"
                    min={MIN_DEPOSIT_INR}
                    max={MAX_DEPOSIT_INR}
                    step="1"
                    value={amountInr}
                    onChange={(e) => setAmountInr(Number(e.target.value) || 0)}
                    className="w-full px-3.5 py-2.5 text-sm font-mono font-bold rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                </div>
                <div className="md:col-span-7 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-600 pb-1">
                  <span className="inline-flex items-center gap-1.5">
                    <Smartphone className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                    PhonePe / GPay / Paytm / BHIM
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                    {formatCountdown(config?.qrTtlSeconds || QR_SESSION_TTL_SECONDS)} payment window
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between text-slate-600">
                  <span>Deposit Amount</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    ₹{breakdown.amountInr.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Bonus Credit {breakdown.bonusRate > 0 ? `(${breakdown.bonusRate}%)` : ''}</span>
                  <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                    +₹{breakdown.bonusInr.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Gateway Fee</span>
                  <span className="font-mono font-semibold text-slate-900">₹0.00</span>
                </div>
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-sm font-extrabold">
                  <span className="text-slate-900">Total Wallet Credit</span>
                  <span className="font-mono text-violet-700 tabular-nums">
                    ₹{breakdown.totalCreditInr.toFixed(2)}
                  </span>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || configLoading || !qrReady || !validation.valid || qrCreateCooldown > 0}
                className="anim-press w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer tabular-nums"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Generating QR Scanner...</span>
                  </>
                ) : (
                  <>
                    <QrCode className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {formatCooldownLabel(
                        `Generate ₹${breakdown.amountInr.toFixed(2)} QR Code (5:00 Timer)`,
                        qrCreateCooldown
                      )}
                    </span>
                  </>
                )}
              </button>
              {qrCreateCooldown > 0 && (
                <p className="text-[11px] text-amber-700 text-center tabular-nums">
                  QR cooldown active — wait {qrCreateCooldown}s before creating another QR code.
                </p>
              )}

              {user?.authProvider !== 'google' && (
                <p className="text-[11px] text-center text-slate-500">
                  Sign in with Google to generate a verified payment QR session tied to your account.
                </p>
              )}
            </form>
          ) : (
            /* ACTIVE QR SCANNER CARD */
            <div key={qrSession.sessionId} className="anim-panel-enter rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 max-w-lg mx-auto space-y-5">
              {/* Header + Timer */}
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Scan &amp; Pay Exact Amount
                  </div>
                  <div className="text-2xl font-extrabold font-mono text-violet-700 tabular-nums">
                    ₹{(qrSession.payableAmountInr ?? qrSession.amountInr).toFixed(2)}
                  </div>
                </div>
                <div
                  data-testid="qr-timer"
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-mono text-sm font-extrabold tabular-nums border ${
                    qrSession.status === 'paid'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : qrSession.status === 'expired'
                        ? 'bg-red-50 border-red-200 text-red-700'
                        : remainingSeconds <= 60
                          ? 'bg-amber-50 border-amber-200 text-amber-800'
                          : 'bg-violet-50 border-violet-200 text-violet-700'
                  }`}
                >
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  <span>{qrSession.status === 'paid' ? 'PAID' : formatCountdown(remainingSeconds)}</span>
                </div>
              </div>

              {/* Countdown Progress Bar */}
              {qrSession.status === 'pending' && (
                <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-1000 ${
                      remainingSeconds <= 60 ? 'bg-amber-500' : 'bg-violet-600'
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}

              {/* PAID STATE */}
              {qrSession.status === 'paid' ? (
                <div className="py-8 text-center space-y-3">
                  <span className="h-14 w-14 rounded-2xl bg-emerald-100 text-emerald-700 mx-auto flex items-center justify-center">
                    <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
                  </span>
                  <h3 className="text-lg font-extrabold text-slate-900">Payment Verified &amp; Credited</h3>
                  <p className="text-xs text-slate-600">
                    Added <strong className="font-mono text-emerald-700">₹{qrSession.totalCreditInr.toFixed(2)}</strong> to your wallet balance.
                    {qrSession.paymentId ? ` Payment ID: ${qrSession.paymentId}` : ''}
                  </p>
                  <button
                    type="button"
                    onClick={() => setQrSession(null)}
                    className="px-5 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
                  >
                    Make Another Deposit
                  </button>
                </div>
              ) : (
                <>
                  {/* QR Image Container */}
                  {safeQrImageUrl(qrSession.qrImageUrl) && (
                    <div className="relative mx-auto w-60 h-60 rounded-2xl border-2 border-slate-200 bg-white p-3 flex items-center justify-center overflow-hidden">
                      <img
                        src={safeQrImageUrl(qrSession.qrImageUrl) || undefined}
                        alt={`UPI QR code to pay ₹${(qrSession.payableAmountInr ?? qrSession.amountInr).toFixed(2)}`}
                        onError={() => {
                          const safeFallbackUpi = safeUpiUri(qrSession.upiDeepLink);
                          if (safeFallbackUpi && !qrSession.qrImageUrl.startsWith('data:')) {
                            void QRCode.toDataURL(safeFallbackUpi, {
                              width: 240,
                              margin: 2,
                              color: { dark: '#0f172a', light: '#ffffff' },
                            }).then((dataUrl) => {
                              setQrSession((prev) =>
                                prev && prev.sessionId === qrSession.sessionId
                                  ? { ...prev, qrImageUrl: dataUrl }
                                  : prev
                              );
                            });
                          }
                        }}
                        className={`w-full h-full object-contain ${
                          qrSession.status === 'expired' ? 'opacity-20 blur-xs' : ''
                        }`}
                      />
                      {qrSession.status === 'expired' && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 p-4 text-center space-y-2">
                          <AlertCircle className="h-7 w-7 text-red-600" aria-hidden="true" />
                          <div className="text-sm font-extrabold text-slate-900">QR Code Expired</div>
                          <p className="text-[11px] text-slate-600">Generate a fresh code to continue.</p>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="text-center space-y-1 text-xs text-slate-500">
                    <div>
                      Session ID: <span className="font-mono font-bold text-slate-800">{qrSession.sessionId}</span>
                    </div>
                    {qrSession.bonusInr > 0 && (
                      <div className="text-emerald-700 font-semibold">
                        Includes +₹{qrSession.bonusInr.toFixed(2)} bonus (₹{qrSession.totalCreditInr.toFixed(2)} total credit)
                      </div>
                    )}
                  </div>

                  {qrSession.status === 'pending' && qrSession.mode === 'famgateway' && (
                    <div className="space-y-2.5">
                      {safeUpiUri(qrSession.upiDeepLink) && (
                        <a
                          href={safeUpiUri(qrSession.upiDeepLink) || undefined}
                          className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition-colors"
                        >
                          <Smartphone className="h-4 w-4" aria-hidden="true" />
                          <span>Open UPI App (PhonePe / GPay / Paytm)</span>
                        </a>
                      )}
                      {safeHttpsUrl(qrSession.checkoutUrl) && (
                        <a
                          href={safeHttpsUrl(qrSession.checkoutUrl) || undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full inline-flex items-center justify-center gap-2 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-bold hover:bg-slate-50 transition-colors"
                        >
                          <span>Open FamGateway Checkout</span>
                        </a>
                      )}
                      <div className="rounded-xl bg-violet-50 border border-violet-100 px-4 py-2.5 text-xs font-semibold text-violet-800 flex items-center justify-center gap-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        <span>Waiting for FamGateway confirmation… Balance updates automatically.</span>
                      </div>
                      <button
                        type="button"
                        disabled={checkingNow || qrVerifyCooldown > 0}
                        onClick={() =>
                          void checkQrPaymentStatus(
                            qrSession.sessionId,
                            qrSession.mode,
                            qrSession.amountInr,
                            true
                          )
                        }
                        className="anim-press w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer tabular-nums"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${checkingNow ? 'animate-spin' : ''}`} aria-hidden="true" />
                        <span>
                          {checkingNow
                            ? 'Checking FamGateway…'
                            : formatCooldownLabel("I've Paid — Verify Now", qrVerifyCooldown)}
                        </span>
                      </button>
                      {pollNote && (
                        <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2 text-[11px] font-medium text-amber-900">
                          {pollNote}
                        </div>
                      )}
                    </div>
                  )}

                  {qrSession.status === 'pending' && qrSession.mode === 'razorpay_qr' && (
                    <div className="rounded-xl bg-violet-50 border border-violet-100 px-4 py-2.5 text-xs font-semibold text-violet-800 flex items-center justify-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>Waiting for payment confirmation… Balance updates automatically.</span>
                    </div>
                  )}

                  {qrSession.status === 'pending' && qrSession.mode === 'direct_upi' && (
                    <form onSubmit={handleDirectUpiUtrSubmit} className="space-y-3 pt-2 border-t border-slate-100">
                      {safeUpiUri(qrSession.upiDeepLink) && (
                        <a
                          href={safeUpiUri(qrSession.upiDeepLink) || undefined}
                          className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition-colors"
                        >
                          <Smartphone className="h-4 w-4" aria-hidden="true" />
                          <span>Open UPI App (PhonePe / GPay / Paytm)</span>
                        </a>
                      )}
                      <div>
                        <label htmlFor="qr-utr" className="block text-xs font-bold text-slate-700 mb-1">
                          After paying, enter your 12-digit UTR number
                        </label>
                        <div className="flex gap-2">
                          <input
                            id="qr-utr"
                            type="text"
                            value={utrInput}
                            onChange={(e) => setUtrInput(e.target.value)}
                            placeholder="e.g. 432198765432"
                            className="flex-1 px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
                          />
                          <button
                            type="submit"
                            disabled={utrCooldown > 0}
                            className="anim-press px-4 py-2 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
                          >
                            {formatCooldownLabel('Submit UTR', utrCooldown)}
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">
                          Direct UPI transfers are recorded as <strong>Pending</strong> until verified.
                        </p>
                      </div>
                    </form>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    {qrSession.status === 'expired' ? (
                      <button
                        type="button"
                        onClick={() => setQrSession(null)}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Generate New QR</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setQrSession(null)}
                        className="w-full py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel / Change Amount
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: RAZORPAY CHECKOUT */}
      {mode === 'razorpay' && (
        <form
          key="tab-razorpay"
          onSubmit={handleRazorpayCheckout}
          className="anim-panel-enter rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-4"
        >
          {!configLoading && !config?.configured && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
              <Lock className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-bold">Optional: Razorpay for Card &amp; Netbanking</p>
                <p className="text-amber-800">
                  FamGateway powers the <strong>UPI QR Scanner</strong> tab. To also accept cards and netbanking here, add{' '}
                  <code className="font-mono bg-amber-100 px-1 rounded">RAZORPAY_KEY_ID</code> and{' '}
                  <code className="font-mono bg-amber-100 px-1 rounded">RAZORPAY_KEY_SECRET</code> in{' '}
                  <strong>Settings → Secrets</strong>.
                </p>
              </div>
            </div>
          )}

          <div>
            <div className="text-xs font-bold text-slate-700 mb-2">Choose Amount (INR)</div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {QUICK_DEPOSIT_AMOUNTS_INR.map((amt) => {
                const info = calculateDepositBonusInr(amt);
                const selected = amountInr === amt;
                return (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmountInr(amt)}
                    className={`rounded-xl border px-3 py-2.5 text-center transition-colors cursor-pointer ${
                      selected
                        ? 'border-violet-600 bg-violet-600 text-white shadow-xs'
                        : 'border-slate-200 bg-white text-slate-800 hover:border-violet-300'
                    }`}
                  >
                    <div className="text-sm font-extrabold font-mono tabular-nums">₹{amt.toLocaleString('en-IN')}</div>
                    {info.bonusRate > 0 ? (
                      <div className={`text-[10px] font-bold mt-0.5 ${selected ? 'text-violet-100' : 'text-emerald-700'}`}>
                        +{info.bonusRate}% Bonus
                      </div>
                    ) : (
                      <div className={`text-[10px] mt-0.5 ${selected ? 'text-violet-100' : 'text-slate-400'}`}>
                        Instant
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-5">
              <label htmlFor="rzp-amount" className="block text-xs font-bold text-slate-700 mb-1.5">
                Custom Amount (INR ₹)
              </label>
              <input
                id="rzp-amount"
                type="number"
                min={MIN_DEPOSIT_INR}
                max={MAX_DEPOSIT_INR}
                step="1"
                value={amountInr}
                onChange={(e) => setAmountInr(Number(e.target.value) || 0)}
                className="w-full px-3.5 py-2.5 text-sm font-mono font-bold rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>

            <div className="md:col-span-7 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-600 pb-1">
              <span className="inline-flex items-center gap-1.5">
                <Smartphone className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                UPI / PhonePe / GPay / Paytm QR
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CreditCard className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                Visa / Mastercard / RuPay
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-violet-600" aria-hidden="true" />
                Netbanking &amp; Wallets
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between text-slate-600">
              <span>Deposit Amount</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                ₹{breakdown.amountInr.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Bonus Credit {breakdown.bonusRate > 0 ? `(${breakdown.bonusRate}%)` : ''}</span>
              <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                +₹{breakdown.bonusInr.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Gateway Fee</span>
              <span className="font-mono font-semibold text-slate-900">₹0.00</span>
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-sm font-extrabold">
              <span className="text-slate-900">Total Wallet Credit</span>
              <span className="font-mono text-violet-700 tabular-nums">
                ₹{breakdown.totalCreditInr.toFixed(2)}
              </span>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || configLoading || !config?.configured || !validation.valid || rzpCooldown > 0}
            className="anim-press w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer tabular-nums"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Opening Razorpay Checkout...</span>
              </>
            ) : (
              <>
                <Lock className="h-4 w-4" aria-hidden="true" />
                <span>
                  {formatCooldownLabel(
                    `Pay ₹${breakdown.amountInr.toFixed(2)} Securely with Razorpay`,
                    rzpCooldown
                  )}
                </span>
              </>
            )}
          </button>
          {rzpCooldown > 0 && (
            <p className="text-[11px] text-amber-700 text-center tabular-nums">
              Checkout cooldown active — wait {rzpCooldown}s before starting another payment.
            </p>
          )}

          {user?.authProvider !== 'google' && (
            <p className="text-[11px] text-center text-slate-500">
              Live Razorpay checkout requires signing in with Google so your payment is tied to a verified account.
            </p>
          )}
        </form>
      )}

      {/* TAB 3: MANUAL TRANSFER (UTR) */}
      {mode === 'manual' && (
        <form
          key="tab-manual"
          onSubmit={handleManualSubmit}
          className="anim-panel-enter grid grid-cols-1 md:grid-cols-12 gap-5 rounded-2xl border border-slate-200 bg-slate-50 p-5 sm:p-6"
        >
          <div className="md:col-span-12 text-xs text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-start gap-2.5">
            <Clock className="h-4 w-4 text-violet-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Submit your external transfer reference below (for Binance Pay / USDT, JazzCash / Easypaisa, or direct UPI). Manual submissions stay marked <strong>Pending</strong> until verified.
            </span>
          </div>
          <div className="md:col-span-5">
            <label htmlFor="fund-method" className="block text-xs font-bold text-slate-700 mb-1.5">
              Payment Method
            </label>
            <select
              id="fund-method"
              value={manualMethod}
              onChange={(e) => setManualMethod(e.target.value as WalletDeposit['method'])}
              className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 bg-white"
            >
              {MANUAL_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <label htmlFor="fund-amt" className="block text-xs font-bold text-slate-700 mb-1.5">
              Amount (INR ₹)
            </label>
            <input
              id="fund-amt"
              type="number"
              min={MIN_DEPOSIT_INR}
              max={MAX_DEPOSIT_INR}
              value={amountInr}
              onChange={(e) => setAmountInr(Number(e.target.value) || 0)}
              className="w-full px-3 py-2.5 text-sm font-mono rounded-xl border border-slate-200 bg-white"
            />
          </div>
          <div className="md:col-span-4">
            <label htmlFor="fund-ref" className="block text-xs font-bold text-slate-700 mb-1.5">
              UTR / Transaction Reference *
            </label>
            <input
              id="fund-ref"
              type="text"
              value={manualRef}
              onChange={(e) => setManualRef(e.target.value)}
              placeholder="Enter UTR / TxHash"
              className="w-full px-3 py-2.5 text-sm font-mono rounded-xl border border-slate-200 bg-white"
            />
          </div>

          <div className="md:col-span-12 flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-200">
            <div className="text-xs text-slate-600">
              Expected Credit After Approval:{' '}
              <strong className="font-mono text-violet-700">₹{breakdown.totalCreditInr.toFixed(2)}</strong>
            </div>
            <button
              type="submit"
              disabled={manualCooldown > 0}
              className="anim-press px-6 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
            >
              {formatCooldownLabel('Submit for Verification', manualCooldown)}
            </button>
          </div>
          {manualCooldown > 0 && (
            <p className="md:col-span-12 text-[11px] text-amber-700 text-right tabular-nums -mt-2">
              Manual submission cooldown active — wait {manualCooldown}s before submitting again.
            </p>
          )}
        </form>
      )}

      {/* Deposit History */}
      <div>
        <h3 className="text-sm font-bold text-slate-900 mb-3">Deposit History</h3>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200">
                <th className="py-2.5 px-4">ID</th>
                <th className="py-2.5 px-4">Method</th>
                <th className="py-2.5 px-4">Reference</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
                <th className="py-2.5 px-4 text-right">Bonus</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {deposits.map((d) => (
                <tr key={d.id}>
                  <td className="py-3 px-4 font-mono font-bold text-slate-900">{d.id}</td>
                  <td className="py-3 px-4 font-semibold text-slate-700">{d.method}</td>
                  <td className="py-3 px-4 font-mono text-slate-500">{d.reference}</td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                    {formatCurrency(d.amountInr, currency)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-emerald-700 tabular-nums">
                    +{formatCurrency(d.bonusInr, currency)}
                  </td>
                  <td className="py-3 px-4 font-bold whitespace-nowrap">
                    <span className={d.status === 'Completed' ? 'text-emerald-700' : 'text-amber-700'}>
                      {d.status === 'Completed' ? 'Verified' : 'Pending'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-slate-500 whitespace-nowrap">{d.createdAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {deposits.length === 0 && (
            <div className="p-8 text-center text-slate-500">No deposits recorded yet.</div>
          )}
        </div>
      </div>
    </div>
  );
};
