import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { formatCooldownLabel, useActionCooldowns } from '../hooks/useActionCooldown';
import { auth } from '../lib/firebase';
import { formatCurrency } from '../utils/panelLogic';
import {
  calculateDepositBonusInr,
  formatCountdown,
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

const FUNDS_COOLDOWN_KEYS = ['qr_create', 'qr_verify_manual'] as const;

interface PaymentConfigResponse {
  famgatewayConfigured?: boolean;
  databaseConfigured?: boolean;
  durableWalletPersistence?: boolean;
  walletPersistenceMode?: string;
  qrMode?: 'famgateway' | 'unconfigured';
  qrTtlSeconds?: number;
  provider: string;
  currency: string;
  minAmountInr: number;
  maxAmountInr: number;
}

interface ActiveQrSession {
  sessionId: string;
  mode: 'famgateway';
  qrImageUrl: string;
  upiDeepLink?: string;
  checkoutUrl?: string;
  payableAmountInr?: number;
  amountInr: number;
  bonusRate: number;
  bonusInr: number;
  totalCreditInr: number;
  expiresAt: number;
  ttlSeconds: number;
  status: 'pending' | 'paid' | 'expired' | 'cancelled';
  paymentId?: string;
}

function getQrStorageKey(uid?: string): string {
  return uid ? `pulsesmm_active_qr_v1_${uid}` : 'pulsesmm_active_qr_v1_anon';
}

function loadSavedQrSession(uid?: string): ActiveQrSession | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = localStorage.getItem(getQrStorageKey(uid));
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
      mode: 'famgateway',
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
  const { user, currency, serverWallet, refreshServerWallet, toast } = usePanel();
  const [amountInr, setAmountInr] = useState<number>(1000);
  const [config, setConfig] = useState<PaymentConfigResponse | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [checkingNow, setCheckingNow] = useState(false);
  const [pollNote, setPollNote] = useState('');
  const [error, setError] = useState('');
  const [qrSession, setQrSession] = useState<ActiveQrSession | null>(() => loadSavedQrSession(user?.uid));
  const [remainingSeconds, setRemainingSeconds] = useState<number>(QR_SESSION_TTL_SECONDS);
  const pollTimerRef = useRef<number | null>(null);
  const inFlightCheckRef = useRef<{
    sessionId: string;
    startedAt: number;
    promise: Promise<'paid' | 'pending' | 'expired' | 'error'>;
  } | null>(null);
  const nextPollDelayMsRef = useRef<number>(4000);
  const creditedRefs = useRef<Set<string>>(new Set());
  const { getRemaining, consume, applyServerCooldown } = useActionCooldowns(FUNDS_COOLDOWN_KEYS);

  const qrCreateCooldown = getRemaining('qr_create');
  const qrVerifyCooldown = getRemaining('qr_verify_manual');

  // Re-scope saved QR session whenever signed-in UID changes
  useEffect(() => {
    setQrSession(loadSavedQrSession(user?.uid));
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;
    try {
      const storageKey = getQrStorageKey(user.uid);
      if (qrSession) {
        localStorage.setItem(storageKey, JSON.stringify(qrSession));
      } else {
        localStorage.removeItem(storageKey);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [qrSession, user?.uid]);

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
            databaseConfigured: false,
            durableWalletPersistence: false,
            qrMode: 'unconfigured',
            qrTtlSeconds: QR_SESSION_TTL_SECONDS,
            provider: 'unconfigured',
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
    let expiryChecked = false;

    const tick = () => {
      const secs = Math.max(0, Math.floor((qrSession.expiresAt - Date.now()) / 1000));
      setRemainingSeconds(secs);
      if (secs <= 0 && !expiryChecked) {
        expiryChecked = true;
        // Await final server-side verification before falling back to expired state in UI
        void (async () => {
          const outcome = await checkQrPaymentStatus(qrSession.sessionId, false);
          if (outcome !== 'paid') {
            setQrSession((prev) =>
              prev && prev.sessionId === qrSession.sessionId && prev.status === 'pending'
                ? { ...prev, status: 'expired' }
                : prev
            );
          }
        })();
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [qrSession?.sessionId, qrSession?.expiresAt, qrSession?.status]);

  const performSingleStatusFetch = async (
    sessionId: string,
    manualTrigger: boolean
  ): Promise<'paid' | 'pending' | 'expired' | 'error'> => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      if (manualTrigger) {
        setPollNote('Please sign in with Google to verify your payment status.');
      }
      return 'error';
    }

    try {
      const idToken = await fbUser.getIdToken();
      const res = await fetch(`/api/payments/qr/status/${encodeURIComponent(sessionId)}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) {
        if (res.status === 429) {
          const retryAfter = parseRetryAfterHeader(res.headers.get('Retry-After'), 10);
          nextPollDelayMsRef.current = Math.max(4000, Math.min(30_000, retryAfter * 1000));
          if (manualTrigger) {
            applyServerCooldown('qr_verify_manual', retryAfter);
            setPollNote(`Too many status checks. Please wait ${retryAfter}s and try again.`);
          }
          return 'error';
        }
        if (res.status === 404 || res.status === 403) {
          setQrSession((prev) =>
            prev && prev.sessionId === sessionId ? { ...prev, status: 'expired' } : prev
          );
          if (manualTrigger) {
            const errData = (await res.json().catch(() => ({}))) as { error?: string };
            setPollNote(errData.error || 'This QR session expired or is no longer active.');
          }
          return 'expired';
        }
        if (manualTrigger) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setPollNote(errData.error || `Unable to check payment status (HTTP ${res.status}).`);
        }
        return 'error';
      }

      nextPollDelayMsRef.current = 4000;
      const data = (await res.json()) as {
        status?: 'pending' | 'paid' | 'expired' | 'cancelled';
        alreadyCredited?: boolean;
        paymentId?: string;
        totalCreditInr?: number;
        gatewayStatus?: string;
        gatewayMessage?: string;
      };
      if (data.status === 'paid') {
        if (pollTimerRef.current) {
          window.clearTimeout(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        const paymentRef = (data.paymentId || sessionId).trim();
        setPollNote('');
        setQrSession((prev) =>
          prev && prev.sessionId === sessionId
            ? { ...prev, status: 'paid', paymentId: paymentRef }
            : prev
        );
        await refreshServerWallet();
        if (!creditedRefs.current.has(paymentRef)) {
          creditedRefs.current.add(paymentRef);
          toast(`Payment verified! Credited ₹${(data.totalCreditInr ?? 0).toFixed(2)} to your wallet.`);
        }
        return 'paid';
      } else if (data.status === 'expired') {
        setPollNote('');
        setQrSession((prev) =>
          prev && prev.sessionId === sessionId ? { ...prev, status: 'expired' } : prev
        );
        return 'expired';
      } else if (data.status === 'cancelled') {
        if (pollTimerRef.current) {
          window.clearTimeout(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        setPollNote(data.gatewayMessage || 'This QR payment session was cancelled.');
        setQrSession((prev) =>
          prev && prev.sessionId === sessionId ? { ...prev, status: 'cancelled' } : prev
        );
        return 'expired';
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
        return 'pending';
      }
    } catch {
      if (manualTrigger) {
        setPollNote('Network error while checking status. Please try again.');
      }
      return 'error';
    }
  };

  const checkQrPaymentStatus = async (
    sessionId: string,
    manualTrigger = false
  ): Promise<'paid' | 'pending' | 'expired' | 'error'> => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      if (manualTrigger) {
        setPollNote('Please sign in with Google to verify your payment status.');
      }
      return 'error';
    }

    if (manualTrigger) {
      const check = consume('qr_verify_manual');
      if (!check.allowed) {
        setPollNote(check.message || 'Please wait before checking payment status again.');
        return 'error';
      }
      setCheckingNow(true);
      setPollNote('');
    }

    try {
      const active = inFlightCheckRef.current;
      if (active && active.sessionId === sessionId) {
        if (!manualTrigger) {
          return await active.promise;
        }
        // User tapped "Verify Now" while a background check was already running:
        // wait for it cleanly without double-firing concurrently; if it returned pending/error
        // and had started before this manual tap, run one fresh check right after.
        const tapTime = Date.now();
        const priorOutcome = await active.promise;
        if (priorOutcome === 'paid' || priorOutcome === 'expired' || active.startedAt >= tapTime - 150) {
          return priorOutcome;
        }
      }

      const startedAt = Date.now();
      const promise = performSingleStatusFetch(sessionId, manualTrigger).finally(() => {
        if (inFlightCheckRef.current?.promise === promise) {
          inFlightCheckRef.current = null;
        }
      });
      inFlightCheckRef.current = { sessionId, startedAt, promise };
      return await promise;
    } finally {
      if (manualTrigger) {
        setCheckingNow(false);
      }
    }
  };

  // Automatically re-verify a recently expired QR session once on mount/UID change in case
  // payment settled slightly after the customer closed or timed out the screen.
  const autoCheckedExpiredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.uid || !qrSession || qrSession.mode !== 'famgateway' || qrSession.status !== 'expired') {
      return;
    }
    const within24Hours = Date.now() - qrSession.expiresAt < 24 * 60 * 60 * 1000;
    if (!within24Hours || autoCheckedExpiredRef.current === qrSession.sessionId) {
      return;
    }
    autoCheckedExpiredRef.current = qrSession.sessionId;
    void checkQrPaymentStatus(qrSession.sessionId, false);
  }, [user?.uid, qrSession?.sessionId, qrSession?.status, qrSession?.expiresAt, qrSession?.mode]);

  // Sequential single-flight auto-polling (waits for previous request to finish before scheduling next)
  useEffect(() => {
    if (pollTimerRef.current) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    if (!qrSession || qrSession.status !== 'pending' || qrSession.mode !== 'famgateway') {
      return;
    }

    let cancelled = false;
    let activeCycle = 0;
    nextPollDelayMsRef.current = 4000;
    const sessionId = qrSession.sessionId;

    const runPollCycle = async () => {
      const myCycle = ++activeCycle;
      if (cancelled) return;
      const outcome = await checkQrPaymentStatus(sessionId, false);
      if (cancelled || myCycle !== activeCycle || outcome === 'paid' || outcome === 'expired') {
        return;
      }
      if (pollTimerRef.current) {
        window.clearTimeout(pollTimerRef.current);
      }
      pollTimerRef.current = window.setTimeout(() => {
        void runPollCycle();
      }, nextPollDelayMsRef.current);
    };

    pollTimerRef.current = window.setTimeout(() => {
      void runPollCycle();
    }, 350);

    const handleVisibility = () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if (pollTimerRef.current) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      void runPollCycle();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (pollTimerRef.current) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [qrSession?.sessionId, qrSession?.mode, qrSession?.status]);

  const breakdown = calculateDepositBonusInr(amountInr);
  const validation = validateDepositAmountInr(amountInr);
  const qrReady = config?.qrMode === 'famgateway';
  const dbReady = Boolean(config?.databaseConfigured);
  const paymentsSafeAndReady = qrReady && dbReady;

  const handleGenerateQr = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setPollNote('');

    if (!validation.valid) {
      setError(validation.error || 'Enter a valid amount.');
      return;
    }

    if (!dbReady) {
      setError(
        'Database not connected yet (DATABASE_URL is missing). Live UPI QR generation is paused so customer deposits cannot vanish on page refresh.'
      );
      return;
    }

    if (!qrReady) {
      setError(
        'FamGateway is not configured yet. Set FAMGATEWAY_API_KEY in server environment variables to generate payment QR codes.'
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
        qrImageUrl?: string | null;
        upiDeepLink?: string | null;
        checkoutUrl?: string | null;
        payableAmountInr?: number;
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
      if (!res.ok || !data.sessionId || !data.expiresAt) {
        throw new Error(data.error || 'Could not generate QR code.');
      }

      let qrImageUrl = safeQrImageUrl(data.qrImageUrl) || '';
      const safeUpi = safeUpiUri(data.upiDeepLink) || undefined;
      const safeCheckout = safeHttpsUrl(data.checkoutUrl) || undefined;
      if (!qrImageUrl && safeUpi) {
        const QRCode = (await import('qrcode')).default;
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
        mode: 'famgateway',
        qrImageUrl,
        upiDeepLink: safeUpi,
        checkoutUrl: safeCheckout,
        payableAmountInr: data.payableAmountInr,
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

  const progressPct = qrSession
    ? Math.max(0, Math.min(100, (remainingSeconds / qrSession.ttlSeconds) * 100))
    : 100;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-center sm:items-center justify-between gap-3 text-center sm:text-left">
        <div>
          <h2 className="text-xl font-extrabold text-slate-900">Add Funds (0% Gateway Fee)</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Scan a timed FamGateway UPI QR code for automatic balance credits. Deposit ₹2,000+ for 3% bonus or ₹10,000+ for 5% bonus.
          </p>
        </div>
        <div className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-700 shrink-0">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>256-bit Secured</span>
        </div>
      </div>

      {!configLoading && !dbReady && (
        <div
          data-testid="missing-db-blocker"
          className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-900 flex items-start gap-2.5"
        >
          <Lock className="h-4 w-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-bold">Database Not Connected — Payments Paused for Safety</p>
            <p className="text-red-800 leading-relaxed">
              <code className="font-mono bg-red-100 px-1 rounded">DATABASE_URL</code> is not configured in this environment. To make sure real UPI deposits and orders never disappear on page refresh or redeploy, add your free Neon PostgreSQL <code className="font-mono bg-red-100 px-1 rounded">DATABASE_URL</code> and run <code className="font-mono bg-red-100 px-1 rounded">db/neon/schema.sql</code> first.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-medium text-red-700 flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* FAMGATEWAY UPI QR SCANNER */}
      <div className="anim-panel-enter rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-4">
        {!qrSession ? (
          <form onSubmit={handleGenerateQr} className="space-y-4">
            {!configLoading && !qrReady && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
                <Lock className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-bold">Connect FamGateway to accept live UPI QR payments</p>
                  <p className="text-amber-800">
                    Add <code className="font-mono bg-amber-100 px-1 rounded">FAMGATEWAY_API_KEY</code> in server environment variables for automatic UPI QR wallet credits.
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
                      className={`min-h-[54px] rounded-xl border px-3 py-2 text-center transition-colors cursor-pointer ${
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
                  inputMode="numeric"
                  min={MIN_DEPOSIT_INR}
                  max={MAX_DEPOSIT_INR}
                  step="1"
                  value={amountInr}
                  onChange={(e) => setAmountInr(Number(e.target.value) || 0)}
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm font-mono font-bold rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
                {!validation.valid ? (
                  <p className="mt-1 text-[11px] font-semibold text-red-600">
                    {validation.error}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Minimum deposit: ₹{MIN_DEPOSIT_INR}
                  </p>
                )}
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
              disabled={submitting || configLoading || !paymentsSafeAndReady || !validation.valid || qrCreateCooldown > 0}
              className="anim-press w-full min-h-[48px] inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-sm font-bold hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer tabular-nums"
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
                    {!dbReady && !configLoading
                      ? 'Configure DATABASE_URL to Enable Live UPI QR'
                      : formatCooldownLabel(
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
                    : qrSession.status === 'cancelled'
                      ? 'bg-slate-100 border-slate-200 text-slate-600'
                      : qrSession.status === 'expired'
                        ? 'bg-red-50 border-red-200 text-red-700'
                        : remainingSeconds <= 60
                          ? 'bg-amber-50 border-amber-200 text-amber-800'
                          : 'bg-violet-50 border-violet-200 text-violet-700'
                }`}
              >
                <Clock className="h-4 w-4" aria-hidden="true" />
                <span>
                  {qrSession.status === 'paid'
                    ? 'PAID'
                    : qrSession.status === 'cancelled'
                      ? 'CANCELLED'
                      : formatCountdown(remainingSeconds)}
                </span>
              </div>
            </div>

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
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
                >
                  Make Another Deposit
                </button>
              </div>
            ) : (
              <>
                {safeQrImageUrl(qrSession.qrImageUrl) && (
                  <div className="relative mx-auto w-56 sm:w-60 h-56 sm:h-60 rounded-2xl border-2 border-slate-200 bg-white p-3 flex items-center justify-center overflow-hidden">
                    <img
                      src={safeQrImageUrl(qrSession.qrImageUrl) || undefined}
                      alt={`UPI QR code to pay ₹${(qrSession.payableAmountInr ?? qrSession.amountInr).toFixed(2)}`}
                      width={220}
                      height={220}
                      decoding="async"
                      onError={() => {
                        const safeFallbackUpi = safeUpiUri(qrSession.upiDeepLink);
                        if (safeFallbackUpi && !qrSession.qrImageUrl.startsWith('data:')) {
                          void import('qrcode').then(({ default: QRCode }) =>
                            QRCode.toDataURL(safeFallbackUpi, {
                              width: 240,
                              margin: 2,
                              color: { dark: '#0f172a', light: '#ffffff' },
                            }).then((dataUrl) => {
                              setQrSession((prev) =>
                                prev && prev.sessionId === qrSession.sessionId
                                  ? { ...prev, qrImageUrl: dataUrl }
                                  : prev
                              );
                            })
                          );
                        }
                      }}
                      className={`w-full h-full object-contain ${
                        qrSession.status === 'expired' || qrSession.status === 'cancelled' ? 'opacity-20' : ''
                      }`}
                    />
                    {qrSession.status === 'expired' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/85 p-4 text-center space-y-2">
                        <AlertCircle className="h-7 w-7 text-red-600" aria-hidden="true" />
                        <div className="text-sm font-extrabold text-slate-900">QR Code Expired</div>
                        <p className="text-[11px] text-slate-600">Generate a fresh code to continue.</p>
                      </div>
                    )}
                    {qrSession.status === 'cancelled' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/85 p-4 text-center space-y-2">
                        <AlertCircle className="h-7 w-7 text-slate-600" aria-hidden="true" />
                        <div className="text-sm font-extrabold text-slate-900">Session Cancelled</div>
                        <p className="text-[11px] text-slate-600">Generate a fresh QR code to pay.</p>
                      </div>
                    )}
                  </div>
                )}

                <div className="text-center space-y-1 text-xs text-slate-500">
                  <div className="break-all">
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
                        className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition-colors"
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
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-bold hover:bg-slate-50 transition-colors"
                      >
                        <span>Open FamGateway Checkout</span>
                      </a>
                    )}
                    <div className="rounded-xl bg-violet-50 border border-violet-100 px-4 py-2.5 text-xs font-semibold text-violet-800 flex items-center justify-center gap-2 text-center">
                      <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                      <span>Waiting for FamGateway confirmation… Balance updates automatically.</span>
                    </div>
                    <button
                      type="button"
                      disabled={checkingNow || qrVerifyCooldown > 0}
                      onClick={() => void checkQrPaymentStatus(qrSession.sessionId, true)}
                      className="anim-press w-full min-h-[46px] inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer tabular-nums"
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

                {qrSession.status === 'expired' && (
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      disabled={checkingNow || qrVerifyCooldown > 0}
                      onClick={() => void checkQrPaymentStatus(qrSession.sessionId, true)}
                      className="anim-press w-full min-h-[46px] inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer tabular-nums"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${checkingNow ? 'animate-spin' : ''}`} aria-hidden="true" />
                      <span>
                        {checkingNow
                          ? 'Re-checking FamGateway…'
                          : formatCooldownLabel('Already Paid? Re-check Payment', qrVerifyCooldown)}
                      </span>
                    </button>
                    {pollNote && (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2 text-[11px] font-medium text-amber-900">
                        {pollNote}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  {qrSession.status === 'expired' ? (
                    <button
                      type="button"
                      onClick={() => setQrSession(null)}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Generate New QR</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setQrSession(null)}
                      className="w-full min-h-[44px] py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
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

      {/* Deposit History */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-bold text-slate-900">Deposit History</h3>
          {serverWallet?.durable && (
            <span className="text-[11px] font-semibold text-emerald-700">
              Verified Neon PostgreSQL Ledger
            </span>
          )}
        </div>

        {/* Mobile Deposit Cards */}
        <div className="md:hidden space-y-2.5">
          {(serverWallet?.ledger ?? []).map((item) => (
            <div key={item.transactionId} className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold text-slate-900 truncate">{item.transactionId}</span>
                <span className="font-bold text-emerald-700 shrink-0">Verified</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">FamGateway (UPI QR)</span>
                <span className="font-mono font-extrabold text-slate-900 text-sm tabular-nums">
                  {formatCurrency(item.verifiedAmountPaise / 100, currency)}
                  {item.bonusPaise > 0 && (
                    <span className="text-emerald-700 text-xs font-bold ml-1.5">
                      +{formatCurrency(item.bonusPaise / 100, currency)}
                    </span>
                  )}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 pt-1.5 border-t border-slate-100">
                <span className="font-mono truncate">{item.transactionReference}</span>
                <span className="shrink-0 tabular-nums">{item.verifiedAt.slice(0, 16).replace('T', ' ')}</span>
              </div>
            </div>
          ))}
          {(!serverWallet || serverWallet.ledger.length === 0) && (
            <div className="rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-500">
              No verified deposits recorded yet.
            </div>
          )}
        </div>

        {/* Desktop Deposit Table */}
        <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200">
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
              {(serverWallet?.ledger ?? []).map((item) => (
                <tr key={item.transactionId}>
                  <td className="py-3 px-4 font-mono font-bold text-slate-900">{item.transactionId}</td>
                  <td className="py-3 px-4 font-semibold text-slate-700">FamGateway (UPI QR)</td>
                  <td className="py-3 px-4 font-mono text-slate-500">{item.transactionReference}</td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                    {formatCurrency(item.verifiedAmountPaise / 100, currency)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-emerald-700 tabular-nums">
                    +{formatCurrency(item.bonusPaise / 100, currency)}
                  </td>
                  <td className="py-3 px-4 font-bold whitespace-nowrap">
                    <span className="text-emerald-700">Verified</span>
                  </td>
                  <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                    {item.verifiedAt.slice(0, 16).replace('T', ' ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {(!serverWallet || serverWallet.ledger.length === 0) && (
            <div className="p-8 text-center text-slate-500">No verified deposits recorded yet.</div>
          )}
        </div>
        <p className="mt-2.5 text-[11px] text-slate-500 leading-relaxed">
          Paid right before a QR code expired and do not see the credit after 5 minutes? Open a Support Ticket under{' '}
          <strong className="text-slate-700">Payment or wallet issue</strong> with your Session ID and UPI UTR reference so our team can verify and reconcile it manually.
        </p>
      </div>

      {/* Wallet Transaction History */}
      <div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-2 mb-3">
          <h3 className="text-sm font-bold text-slate-900">Wallet Transaction History</h3>
          <span className="text-[11px] text-slate-500">
            Deposits, order deductions &amp; manual adjustments
          </span>
        </div>

        {/* Mobile Transaction Cards */}
        <div className="md:hidden space-y-2.5">
          {(serverWallet?.transactions ?? []).map((tx) => {
            const isCredit = tx.deltaInr >= 0;
            const typeLabel =
              tx.txType === 'famgateway_deposit'
                ? 'Deposit'
                : tx.txType === 'order_charge'
                  ? 'Order Charge'
                  : tx.txType === 'child_panel_charge'
                    ? 'Child Panel'
                    : tx.txType === 'manual_adjustment_credit'
                      ? 'Support Credit'
                      : tx.txType === 'manual_adjustment_debit'
                        ? 'Support Debit'
                        : tx.txType.replace(/_/g, ' ');
            return (
              <div key={tx.txId} className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 capitalize">{typeLabel}</span>
                  <span className={`font-mono font-extrabold text-sm tabular-nums ${isCredit ? 'text-emerald-700' : 'text-red-700'}`}>
                    {isCredit ? '+' : '-'}
                    {formatCurrency(Math.abs(tx.deltaInr), currency)}
                  </span>
                </div>
                {tx.description && (
                  <div className="text-[11px] text-slate-600 line-clamp-2">{tx.description}</div>
                )}
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 pt-1.5 border-t border-slate-100 tabular-nums">
                  <span>Bal: <strong className="font-mono text-slate-800">{formatCurrency(tx.balanceAfterInr, currency)}</strong></span>
                  <span>{tx.createdAt.slice(0, 16).replace('T', ' ')}</span>
                </div>
              </div>
            );
          })}
          {(!serverWallet || !serverWallet.transactions || serverWallet.transactions.length === 0) && (
            <div className="rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-500">
              No wallet transactions recorded yet.
            </div>
          )}
        </div>

        {/* Desktop Transaction Table */}
        <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200">
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4">Reference</th>
                <th className="py-2.5 px-4">Description</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
                <th className="py-2.5 px-4 text-right">Balance After</th>
                <th className="py-2.5 px-4">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(serverWallet?.transactions ?? []).map((tx) => {
                const isCredit = tx.deltaInr >= 0;
                const typeLabel =
                  tx.txType === 'famgateway_deposit'
                    ? 'Deposit'
                    : tx.txType === 'order_charge'
                      ? 'Order Charge'
                      : tx.txType === 'child_panel_charge'
                        ? 'Child Panel'
                        : tx.txType === 'manual_adjustment_credit'
                          ? 'Support Credit'
                          : tx.txType === 'manual_adjustment_debit'
                            ? 'Support Debit'
                            : tx.txType.replace(/_/g, ' ');
                return (
                  <tr key={tx.txId}>
                    <td className="py-2.5 px-4 font-bold text-slate-800 whitespace-nowrap capitalize">
                      {typeLabel}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {tx.referenceId || tx.txId}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 max-w-xs truncate" title={tx.description}>
                      {tx.description}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                        isCredit ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {isCredit ? '+' : '-'}
                      {formatCurrency(Math.abs(tx.deltaInr), currency)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                      {formatCurrency(tx.balanceAfterInr, currency)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">
                      {tx.createdAt.slice(0, 16).replace('T', ' ')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {(!serverWallet || !serverWallet.transactions || serverWallet.transactions.length === 0) && (
            <div className="p-8 text-center text-slate-500">No wallet transactions recorded yet.</div>
          )}
        </div>
      </div>
    </div>
  );
};
