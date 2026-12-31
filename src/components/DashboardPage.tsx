import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertCircle,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  LifeBuoy,
  ListOrdered,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { formatCooldownLabel, useActionCooldowns } from '../hooks/useActionCooldown';
import { GoogleSignInButton } from './GoogleSignInButton';
import { AddFundsPanel } from './AddFundsPanel';
import { AnimatedInteger, InstagramLogo, MoneyAmount, PlatformMark } from './BrandIcons';
import { DeliveryCurvePicker } from './DeliveryCurvePicker';
import { OrderGrowthGraph } from './OrderGrowthGraph';
import { OfferPrice } from './OfferPrice';
import type {
  CurrencyCode,
  CustomerOrderGraphPoint,
  OrderStatus,
  OrderStatusHistoryItem,
  SmmOrder,
  SupportTicket,
} from '../types/smm';
import { getDeliveryCurveProfile, type DeliveryCurveKey } from '../utils/batchPlanner';
import {
  calculateCompareAtOriginalPrice,
  calculateMinimumOrderCost,
  calculateOrderCharge,
  calculateOrderProgress,
  countTicketsByBucket,
  CURRENCY_RATES,
  filterTicketsByBucket,
  formatCurrency,
  getEffectiveMinQuantity,
  getServicePricingSummary,
  maskApiKey,
  type TicketTabBucket,
  validateNewOrder,
} from '../utils/panelLogic';
import { safeHttpsUrl } from '../utils/paymentLogic';

type DashTab = 'new' | 'orders' | 'funds' | 'tickets' | 'child' | 'account';
const VALID_TABS = new Set<DashTab>(['new', 'orders', 'funds', 'tickets', 'child', 'account']);
const TAB_ORDER: Record<DashTab, number> = {
  new: 0,
  funds: 1,
  orders: 2,
  tickets: 3,
  child: 4,
  account: 5,
};

const SIGNED_OUT_TAB_META: Record<
  DashTab,
  { badge: string; title: string; subtitle: string; icon: React.ComponentType<{ className?: string }> }
> = {
  new: {
    badge: 'New Order',
    title: 'Place an Instagram Order',
    subtitle: 'Sign in with Google to launch views, likes, comments, or reposts with live local pricing.',
    icon: PlusCircle,
  },
  funds: {
    badge: 'Add Funds',
    title: 'Add Funds via UPI QR',
    subtitle: 'Sign in with Google to deposit ₹ safely with 0% gateway fee and instant wallet credits.',
    icon: Wallet,
  },
  orders: {
    badge: 'Orders History',
    title: 'Track Your Live Orders',
    subtitle: 'Sign in with Google to view delivery progress, growth graph, refill warranty, and complete order history.',
    icon: ListOrdered,
  },
  tickets: {
    badge: 'Support',
    title: '24/7 Support Desk',
    subtitle: 'Sign in with Google to open a ticket or get help with any order or deposit.',
    icon: MessageSquare,
  },
  child: {
    badge: 'Child Panel',
    title: 'Launch Your Reseller Panel',
    subtitle: 'Sign in with Google to deploy your own white-label SMM storefront.',
    icon: Globe,
  },
  account: {
    badge: 'API & Account',
    title: 'Manage API & Account',
    subtitle: 'Sign in with Google to access your REST API v2 key and wallet settings.',
    icon: KeyRound,
  },
};

const DASHBOARD_COOLDOWN_KEYS = [
  'api_key_regenerate',
  'new_order',
  'order_refill',
  'order_cancel',
  'ticket_create',
  'ticket_reply',
  'child_panel',
  'auth_google',
] as const;

const ORDER_STATUS_TABS: ('All' | OrderStatus)[] = [
  'All',
  'Pending',
  'Processing',
  'In Progress',
  'Completed',
  'Partial',
  'Cancelled',
  'Failed',
];

export const DashboardPage: React.FC = () => {
  const {
    user,
    authReady,
    currency,
    setCurrency,
    orders,
    tickets,
    childPanels,
    catalogServices,
    notifications,
    dismissNotifications,
    syncingOrders,
    syncMyOrders,
    fetchOrderDetails,
    searchParams,
    loginWithGoogle,
    authLoading,
    walletLoading,
    serverWallet,
    navigate,
    logout,
    placeOrder,
    requestRefill,
    regenerateApiKey,
    createTicket,
    replyTicket,
    closeTicket,
    markClosedTicketsSeen,
    dismissClosedTicket,
    orderChildPanel,
    toast,
  } = usePanel();
  const [googleError, setGoogleError] = useState('');

  const rawTabParam = searchParams.get('tab') as DashTab | null;
  const initialTab: DashTab = rawTabParam && VALID_TABS.has(rawTabParam) ? rawTabParam : 'new';
  const [tab, setTab] = useState<DashTab>(initialTab);
  const prevTabRef = useRef<DashTab>(initialTab);
  const tabAnimRef = useRef<string>('anim-panel-enter');
  const [signOutModalOpen, setSignOutModalOpen] = useState(false);
  const panelSectionRef = useRef<HTMLElement | null>(null);

  if (prevTabRef.current !== tab) {
    tabAnimRef.current =
      TAB_ORDER[tab] > TAB_ORDER[prevTabRef.current] ? 'anim-view-forward' : 'anim-view-back';
    prevTabRef.current = tab;
  }

  const scrollToPanel = () => {
    if (typeof window === 'undefined' || window.innerWidth < 1024) return;
    window.requestAnimationFrame(() => {
      panelSectionRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
    });
  };

  const selectTab = (nextTab: DashTab, options?: { scroll?: boolean }) => {
    setTab(nextTab);
    navigate(`/dashboard?tab=${nextTab}`, { scrollToTop: false });
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      if (window.scrollY > 120) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    } else if (options?.scroll || nextTab === 'funds') {
      scrollToPanel();
    }
  };

  // New Order State
  const initialServiceId = Number(searchParams.get('service')) || catalogServices[0]?.id || 2068;
  const [serviceId, setServiceId] = useState(initialServiceId);
  const selectedService = useMemo(
    () => catalogServices.find((s) => s.id === serviceId) ?? catalogServices[0],
    [catalogServices, serviceId]
  );
  const [orderLink, setOrderLink] = useState(searchParams.get('link') || '');
  const [orderQty, setOrderQty] = useState<number>(
    Math.max(getEffectiveMinQuantity(selectedService), Number(searchParams.get('qty')) || getEffectiveMinQuantity(selectedService))
  );
  const [orderQtyRaw, setOrderQtyRaw] = useState<string>(() =>
    String(
      Math.max(
        getEffectiveMinQuantity(selectedService),
        Number(searchParams.get('qty')) || getEffectiveMinQuantity(selectedService)
      )
    )
  );
  const [qtyShakeKey, setQtyShakeKey] = useState(0);
  const [deliveryCurve, setDeliveryCurve] = useState<DeliveryCurveKey>('natural');
  const [orderError, setOrderError] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);

  // Orders Filter & Tracking Modal
  const [statusFilter, setStatusFilter] = useState<'All' | OrderStatus>('All');
  const [orderSearch, setOrderSearch] = useState('');
  const [actingOrderId, setActingOrderId] = useState<number | null>(null);
  const [detailOrder, setDetailOrder] = useState<SmmOrder | null>(null);
  const [detailHistory, setDetailHistory] = useState<OrderStatusHistoryItem[]>([]);
  const [detailGraphPoints, setDetailGraphPoints] = useState<CustomerOrderGraphPoint[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  // Tickets
  const [tSubject, setTSubject] = useState('');
  const [tCategory, setTCategory] = useState<SupportTicket['category']>('Order delayed');
  const [tOrderId, setTOrderId] = useState('');
  const [tMessage, setTMessage] = useState('');
  const [activeTicketId, setActiveTicketId] = useState<number>(tickets[0]?.id ?? 0);
  const [ticketBoxTab, setTicketBoxTab] = useState<TicketTabBucket>('open');
  const [historySearch, setHistorySearch] = useState('');
  const [lastClosedTicketId, setLastClosedTicketId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState('');
  const [submittingTicket, setSubmittingTicket] = useState(false);
  const [submittingReply, setSubmittingReply] = useState(false);
  const [closingTicketId, setClosingTicketId] = useState<number | null>(null);
  const [dismissingTicketId, setDismissingTicketId] = useState<number | null>(null);
  const seenClosedSentRef = useRef<Set<number>>(new Set());

  // Child Panel
  const [cpDomain, setCpDomain] = useState('');
  const [cpCurrency, setCpCurrency] = useState<CurrencyCode>('INR');
  const [cpAdmin, setCpAdmin] = useState('');
  const [cpError, setCpError] = useState('');
  const [submittingChild, setSubmittingChild] = useState(false);

  const [apiKeyCopied, setApiKeyCopied] = useState(false);
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [apiKeyJustRotated, setApiKeyJustRotated] = useState(false);
  const [rotatingApiKey, setRotatingApiKey] = useState(false);
  const [servicePickerOpen, setServicePickerOpen] = useState(false);
  const [serviceSearch, setServiceSearch] = useState('');
  const servicePickerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const lastAutoSyncRef = useRef<number>(0);
  const lastDetailSyncRef = useRef<Record<number, number>>({});
  const { getRemaining, consume, applyServerCooldown } = useActionCooldowns(DASHBOARD_COOLDOWN_KEYS);

  const hasOpenOrders = useMemo(
    () => orders.some((o) => o.status !== 'Completed' && o.status !== 'Cancelled' && o.status !== 'Failed'),
    [orders]
  );

  const filteredPickerServices = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    if (!q) return catalogServices;
    return catalogServices.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        String(s.id).includes(q) ||
        s.category.toLowerCase().includes(q)
    );
  }, [catalogServices, serviceSearch]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!servicePickerOpen) {
      setServiceSearch('');
      return;
    }
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-service-picker-sheet="true"]')) return;
      if (servicePickerRef.current && !servicePickerRef.current.contains(e.target as Node)) {
        setServicePickerOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setServicePickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [servicePickerOpen]);

  useEffect(() => {
    if (!signOutModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSignOutModalOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [signOutModalOpen]);

  useEffect(() => {
    const t = searchParams.get('tab') as DashTab | null;
    if (t && VALID_TABS.has(t)) {
      setTab(t);
    }
    const sid = Number(searchParams.get('service'));
    const hasQtyParam = Boolean(searchParams.get('qty'));
    if (sid && catalogServices.some((s) => s.id === sid)) {
      if (sid !== serviceId) {
        setServiceId(sid);
        if (!hasQtyParam) {
          const targetSvc = catalogServices.find((s) => s.id === sid);
          const nextMin = getEffectiveMinQuantity(targetSvc);
          setOrderQty(nextMin);
          setOrderQtyRaw(String(nextMin));
        }
      }
    } else if (catalogServices.length > 0 && !catalogServices.some((s) => s.id === serviceId)) {
      const nextMin = getEffectiveMinQuantity(catalogServices[0]);
      setServiceId(catalogServices[0].id);
      setOrderQty(nextMin);
      setOrderQtyRaw(String(nextMin));
    }
  }, [searchParams, catalogServices, serviceId]);

  useEffect(() => {
    if (!detailOrder) return;
    const latest = orders.find((o) => o.id === detailOrder.id);
    if (
      latest &&
      (latest.status !== detailOrder.status ||
        latest.remains !== detailOrder.remains ||
        latest.completedQuantity !== detailOrder.completedQuantity ||
        latest.startCount !== detailOrder.startCount ||
        latest.lastSyncedAt !== detailOrder.lastSyncedAt ||
        latest.lastSyncError !== detailOrder.lastSyncError)
    ) {
      setDetailOrder(latest);
    }
  }, [orders, detailOrder]);

  useEffect(() => {
    if (!authReady || !user || tab !== 'orders' || !hasOpenOrders) return;
    const runSilentSync = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastAutoSyncRef.current < 30_000) return;
      lastAutoSyncRef.current = now;
      void syncMyOrders(undefined, { silent: true });
    };
    runSilentSync();
    const timer = window.setInterval(runSilentSync, 45_000);
    return () => window.clearInterval(timer);
  }, [authReady, user, tab, hasOpenOrders, syncMyOrders]);

  const authGoogleCooldown = getRemaining('auth_google');
  const orderCooldown = getRemaining('new_order');
  const refillCooldown = getRemaining('order_refill');
  const ticketCooldown = getRemaining('ticket_create');
  const replyCooldown = getRemaining('ticket_reply');
  const childCooldown = getRemaining('child_panel');
  const apiKeyCooldown = getRemaining('api_key_regenerate');

  if (!authReady) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 py-24 text-center">
        <div className="rounded-3xl border border-slate-200 bg-white p-10 space-y-3">
          <Loader2 className="h-8 w-8 text-violet-600 animate-spin mx-auto" aria-hidden="true" />
          <div className="text-sm font-bold text-slate-800">Restoring your verified session &amp; wallet...</div>
        </div>
      </div>
    );
  }

  if (!user) {
    const handleGoogleSignIn = async () => {
      const check = consume('auth_google');
      if (!check.allowed) {
        setGoogleError(check.message || 'Please wait before trying Google sign-in again.');
        return;
      }
      setGoogleError('');
      const res = await loginWithGoogle();
      if (!res.ok) {
        setGoogleError(res.error || 'Unable to sign in with Google.');
      }
    };

    const tabMeta = SIGNED_OUT_TAB_META[tab];
    const TabIcon = tabMeta.icon;

    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-4 pb-24 lg:py-16">
        <div
          key={`signed-out-${tab}`}
          className={`${tabAnimRef.current} rounded-3xl overflow-hidden shadow-lg shadow-slate-950/10 border border-slate-200/80 grid grid-cols-1 md:grid-cols-12`}
        >
          {/* Sign-In Card FIRST on mobile so CTA is always visible above the fold */}
          <div className="order-1 md:order-2 md:col-span-7 bg-white p-6 sm:p-10 flex flex-col justify-center space-y-4 sm:space-y-5 text-center md:text-left">
            <div className="inline-flex items-center justify-center md:justify-start gap-2 text-xs font-bold text-violet-700">
              <span className="h-8 w-8 rounded-xl bg-violet-100 text-violet-700 inline-flex items-center justify-center">
                <TabIcon className="h-4 w-4" aria-hidden="true" />
              </span>
              <span>{tabMeta.badge}</span>
            </div>
            <div className="space-y-1.5">
              <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900">
                {tabMeta.title}
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                {tabMeta.subtitle}
              </p>
            </div>
            {googleError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700 text-left">
                {googleError}
              </div>
            )}
            <div className="max-w-xs mx-auto md:mx-0 w-full space-y-2.5 pt-1">
              <GoogleSignInButton
                label="Continue with Google"
                loading={authLoading}
                cooldownSeconds={authGoogleCooldown}
                onClick={handleGoogleSignIn}
              />
              <button
                type="button"
                onClick={() => navigate('/signup')}
                className="anim-press w-full px-5 py-2.5 rounded-xl border border-slate-200 text-slate-800 text-sm font-bold hover:bg-slate-50 cursor-pointer"
              >
                Create Account
              </button>
            </div>
          </div>

          <div className="order-2 md:order-1 md:col-span-5 surface-dark-hero p-5 sm:p-8 text-white flex flex-col justify-between gap-4 sm:gap-6 text-center md:text-left">
            <div className="space-y-2.5 sm:space-y-4 flex flex-col items-center md:items-start">
              <div className="inline-flex p-2 rounded-2xl bg-white/10 border border-white/15">
                <InstagramLogo size={34} title="Instagram" className="rounded-xl" />
              </div>
              <h2 className="text-lg sm:text-2xl font-extrabold leading-tight">
                Live Instagram Rates
              </h2>
              <p className="text-xs text-slate-300 leading-relaxed max-w-xs md:max-w-none">
                {catalogServices.length} active Instagram services with transparent{' '}
                <span>{CURRENCY_RATES[currency].symbol}</span> pricing and instant UPI QR deposits.
              </p>
            </div>
            <div className="space-y-2 text-xs text-slate-200 text-left">
              {catalogServices.slice(0, 3).map((s) => {
                const sPricing = getServicePricingSummary(s);
                return (
                <div key={s.id} className="surface-glass-dark rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{s.name}</div>
                    <div className="text-[10px] text-violet-200 tabular-nums">
                      #{s.id} · Min {s.min.toLocaleString()} · 50% OFF
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <span className="line-through text-[10px] text-slate-400 mr-1">
                      {formatCurrency(sPricing.originalMinOrderPriceInr, currency)}
                    </span>
                    <span className="font-mono text-xs font-extrabold text-white">
                      {formatCurrency(sPricing.minOrderPriceInr, currency)}
                    </span>
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const orderCharge = selectedService
    ? calculateOrderCharge(selectedService.ratePer1kInr, orderQty, 1)
    : 0;

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedService) {
      setOrderError('No active campaign services are available right now.');
      return;
    }
    const minRequired = getEffectiveMinQuantity(selectedService);
    if (!Number.isFinite(orderQty) || !Number.isInteger(orderQty) || orderQty < minRequired) {
      setQtyShakeKey((k) => k + 1);
      setOrderError(
        `Minimum order for this service is ${minRequired.toLocaleString()}. Please enter ${minRequired.toLocaleString()} or more.`
      );
      return;
    }
    const validation = validateNewOrder(selectedService, orderLink, orderQty, user.balanceInr, false, 1);
    if (!validation.valid) {
      setOrderError(validation.error || 'Invalid order details.');
      return;
    }
    const check = consume('new_order');
    if (!check.allowed) {
      setOrderError(check.message || 'Please wait before placing another order.');
      return;
    }
    setSubmittingOrder(true);
    try {
      const res = await placeOrder({
        service: selectedService,
        link: orderLink,
        quantity: orderQty,
        deliveryCurve: selectedService.type === 'Default' ? deliveryCurve : undefined,
      });
      if (!res.ok) {
        setOrderError(res.error || 'Unable to place order.');
        return;
      }
      setOrderError('');
      setOrderLink('');
      selectTab('orders');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const deferredOrderSearch = useDeferredValue(orderSearch);
  const visibleOrders = useMemo(
    () =>
      orders.filter((o) => {
        if (statusFilter !== 'All' && o.status !== statusFilter) return false;
        if (deferredOrderSearch.trim()) {
          const q = deferredOrderSearch.trim().toLowerCase();
          return `${o.id} ${o.serviceName} ${o.link} ${o.platform}`.toLowerCase().includes(q);
        }
        return true;
      }),
    [orders, statusFilter, deferredOrderSearch]
  );

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tSubject.trim() || !tMessage.trim()) {
      toast('Please fill both subject and message.', 'error');
      return;
    }
    const check = consume('ticket_create');
    if (!check.allowed) {
      toast(check.message || 'Please wait before creating another ticket.', 'error');
      return;
    }
    setSubmittingTicket(true);
    try {
      const res = await createTicket(tSubject, tCategory, tOrderId, tMessage);
      if (res.ok) {
        setTSubject('');
        setTOrderId('');
        setTMessage('');
        setTicketBoxTab('open');
        if (res.ticketId) setActiveTicketId(res.ticketId);
      }
    } finally {
      setSubmittingTicket(false);
    }
  };

  const handleOrderChildPanel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cpDomain.trim())) {
      setCpError('Enter a valid domain name (e.g. mysmmpanel.com).');
      return;
    }
    if (cpAdmin.trim().length < 3) {
      setCpError('Admin username must be at least 3 characters.');
      return;
    }
    const check = consume('child_panel');
    if (!check.allowed) {
      setCpError(check.message || 'Please wait before deploying another child panel.');
      return;
    }
    setSubmittingChild(true);
    try {
      const res = await orderChildPanel(cpDomain, cpCurrency, cpAdmin);
      if (!res.ok) {
        setCpError(res.error || 'Could not order child panel.');
        return;
      }
      setCpError('');
      setCpDomain('');
      setCpAdmin('');
    } finally {
      setSubmittingChild(false);
    }
  };

  const handleRefillClick = async (orderId: number) => {
    const check = consume('order_refill');
    if (!check.allowed) {
      toast(check.message || 'Please wait before requesting another refill.', 'error');
      return;
    }
    setActingOrderId(orderId);
    try {
      await requestRefill(orderId);
    } finally {
      setActingOrderId(null);
    }
  };

  const handleOpenOrderDetails = async (order: SmmOrder, skipAutoSync = false) => {
    setDetailOrder(order);
    setDetailHistory([]);
    setDetailGraphPoints([]);
    setDetailError('');
    setDetailLoading(true);
    try {
      const isOpen = order.status !== 'Completed' && order.status !== 'Cancelled' && order.status !== 'Failed';
      const now = Date.now();
      if (!skipAutoSync && isOpen && now - (lastDetailSyncRef.current[order.id] ?? 0) >= 20_000) {
        lastDetailSyncRef.current[order.id] = now;
        await syncMyOrders(order.id, { silent: true });
      }
      const res = await fetchOrderDetails(order.id);
      if (res.ok && res.order) {
        setDetailOrder(res.order);
        setDetailHistory(res.history ?? []);
        setDetailGraphPoints(res.graphPoints ?? []);
      } else {
        setDetailError(res.error || 'Could not load order tracking history.');
      }
    } finally {
      setDetailLoading(false);
    }
  };

  const handleGetHelpForOrder = (order: SmmOrder) => {
    const suggestedCategory: SupportTicket['category'] =
      order.status === 'Failed'
        ? 'Order not starting'
        : order.status === 'Partial'
          ? 'Order partially completed'
          : order.status === 'Completed'
            ? 'Order marked completed but issue remains'
            : 'Order delayed';
    setTCategory(suggestedCategory);
    setTOrderId(String(order.id));
    setTSubject(`Help with Order #${order.id}`);
    setDetailOrder(null);
    selectTab('tickets');
  };

  const handleReplyTicket = async (ticketId: number) => {
    if (!replyText.trim()) return;
    const check = consume('ticket_reply');
    if (!check.allowed) {
      toast(check.message || 'Please wait before sending another reply.', 'error');
      return;
    }
    setSubmittingReply(true);
    try {
      const res = await replyTicket(ticketId, replyText);
      if (res.ok) setReplyText('');
    } finally {
      setSubmittingReply(false);
    }
  };

  const handleCloseTicket = async (ticketId: number) => {
    setClosingTicketId(ticketId);
    try {
      const res = await closeTicket(ticketId);
      if (res.ok) {
        setLastClosedTicketId(ticketId);
      }
    } finally {
      setClosingTicketId(null);
    }
  };

  const handleDismissClosedTicket = async (ticketId: number) => {
    setDismissingTicketId(ticketId);
    try {
      const res = await dismissClosedTicket(ticketId);
      if (res.ok && lastClosedTicketId === ticketId) {
        setLastClosedTicketId(null);
      }
    } finally {
      setDismissingTicketId(null);
    }
  };

  const handleCopyApiKey = () => {
    navigator.clipboard?.writeText(user.apiKey).catch(() => {});
    setApiKeyCopied(true);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setApiKeyCopied(false), 1500);
    toast('API key copied to clipboard.', 'info');
  };

  const handleRegenerateApiKey = async () => {
    const check = consume('api_key_regenerate');
    if (!check.allowed) {
      toast(check.message || 'Please wait before regenerating your API key again.', 'error');
      return;
    }
    setRotatingApiKey(true);
    try {
      const res = await regenerateApiKey();
      if (!res.ok) {
        if (res.retryAfterSeconds) {
          applyServerCooldown('api_key_regenerate', res.retryAfterSeconds);
        }
        return;
      }
      setApiKeyVisible(false);
      setApiKeyJustRotated(true);
    } finally {
      setRotatingApiKey(false);
    }
  };

  const handleReorder = (order: SmmOrder) => {
    const exists = catalogServices.some((s) => s.id === order.serviceId);
    if (exists) {
      setServiceId(order.serviceId);
    }
    setOrderLink(order.link);
    const reorderSvc = catalogServices.find((s) => s.id === order.serviceId) ?? catalogServices[0];
    const safeQty = Math.max(getEffectiveMinQuantity(reorderSvc), order.quantity);
    setOrderQty(safeQty);
    setOrderQtyRaw(String(safeQty));
    setDeliveryCurve(order.deliveryCurve ?? 'natural');
    selectTab('new');
    toast(`Loaded Order #${order.id} into New Order form.`, 'info');
  };

  const completedOrdersCount = orders.filter((o) => o.status === 'Completed').length;
  const completionRate = orders.length > 0 ? Math.round((completedOrdersCount / orders.length) * 100) : null;
  const closedNoticeTickets = useMemo(() => tickets.filter((t) => t.status === 'Closed'), [tickets]);
  const ticketCounts = useMemo(() => countTicketsByBucket(tickets), [tickets]);
  const bucketTickets = useMemo(() => filterTicketsByBucket(tickets, ticketBoxTab), [tickets, ticketBoxTab]);
  const visibleTickets = useMemo(() => {
    const q = historySearch.trim().toLowerCase().replace(/^#/, '');
    if (!q || ticketBoxTab !== 'history') return bucketTickets;
    return bucketTickets.filter(
      (t) =>
        String(t.id).includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        (t.orderId || '').toLowerCase().includes(q)
    );
  }, [bucketTickets, historySearch, ticketBoxTab]);
  const activeTicket = visibleTickets.find((t) => t.id === activeTicketId) ?? visibleTickets[0] ?? null;

  useEffect(() => {
    if (tab !== 'tickets') return;
    const unseenIds = closedNoticeTickets
      .filter((t) => !t.customerSeenClosedAt && !seenClosedSentRef.current.has(t.id))
      .map((t) => t.id);
    if (unseenIds.length === 0) return;
    for (const id of unseenIds) seenClosedSentRef.current.add(id);
    void markClosedTicketsSeen(unseenIds);
  }, [closedNoticeTickets, markClosedTicketsSeen, tab]);
  const effectiveMinQty = getEffectiveMinQuantity(selectedService);
  const minOrderCost = selectedService
    ? calculateMinimumOrderCost(selectedService.ratePer1kInr, selectedService.min)
    : 0;
  const parsedQtyValidInt = Number.isFinite(orderQty) && Number.isInteger(orderQty) && orderQty > 0;
  const qtyBelowMin = Boolean(selectedService && (!parsedQtyValidInt || orderQty < effectiveMinQty));
  const qtyAboveMax = Boolean(selectedService && parsedQtyValidInt && orderQty > selectedService.max);
  const qtyInvalid = qtyBelowMin || qtyAboveMax;
  const projectedBalance = Math.max(0, user.balanceInr - orderCharge);
  const insufficientForOrder = selectedService ? !qtyInvalid && orderCharge > user.balanceInr : false;
  const setQuantityValue = (next: number) => {
    setOrderQty(next);
    setOrderQtyRaw(String(next));
    if (orderError && next >= effectiveMinQty) setOrderError('');
  };
  const qtyPresets = selectedService
    ? Array.from(
        new Set(
          [effectiveMinQty, 100, 250, 500, 1000, 2500, 5000, 10000].filter(
            (q) => q >= effectiveMinQty && q <= selectedService.max
          )
        )
      )
        .sort((a, b) => a - b)
        .slice(0, 6)
    : [];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 pb-24 lg:py-8 space-y-4 lg:space-y-6">
      {/* Compact Mobile Wallet Header (replaces tall hero on phones so content sits immediately above the fold) */}
      <div className="lg:hidden surface-dark-hero rounded-2xl p-4 text-white shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {safeHttpsUrl(user.photoURL) ? (
              <img
                src={safeHttpsUrl(user.photoURL) || undefined}
                alt={user.username}
                width={36}
                height={36}
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-9 w-9 rounded-xl object-cover border border-white/20 shrink-0"
              />
            ) : (
              <InstagramLogo size={32} title="Instagram" className="rounded-lg shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-violet-200 leading-none">Balance</div>
              <div className="mt-0.5 flex items-center gap-1.5">
                {walletLoading && !serverWallet ? (
                  <span className="text-base font-extrabold text-white">Loading…</span>
                ) : (
                  <MoneyAmount
                    amountInr={user.balanceInr}
                    currency={currency}
                    countUp={false}
                    className="text-xl leading-none font-extrabold text-white"
                    symbolClassName="text-violet-200"
                  />
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => selectTab('funds')}
              className="anim-press min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white text-xs font-bold shadow-sm cursor-pointer whitespace-nowrap"
            >
              <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
              <span>+ Funds</span>
            </button>
            <button
              type="button"
              onClick={() => setSignOutModalOpen(true)}
              className="anim-press h-11 w-11 rounded-xl surface-glass-dark text-slate-200 hover:text-red-300 inline-flex items-center justify-center cursor-pointer"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between text-[11px] text-violet-100/90 pt-2 border-t border-white/10 tabular-nums">
          <span className="truncate font-semibold">{user.username}</span>
          <span className="flex items-center gap-2.5 shrink-0">
            <span>{user.totalOrders} orders</span>
            <span aria-hidden="true">·</span>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
              aria-label="Mobile dashboard display currency"
              className="min-h-[32px] text-xs font-bold text-white bg-transparent focus:outline-none cursor-pointer [&>option]:text-slate-900"
            >
              {(Object.keys(CURRENCY_RATES) as CurrencyCode[]).map((c) => (
                <option key={c} value={c}>{CURRENCY_RATES[c].label}</option>
              ))}
            </select>
          </span>
        </div>
      </div>

      {/* Desktop Dark Obsidian Command Hero & KPI Bar */}
      <div className="hidden lg:block anim-rise-in surface-dark-hero rounded-3xl p-7 text-white shadow-xl shadow-slate-950/15 space-y-6">
        <div className="flex flex-col md:flex-row items-center justify-between gap-5 text-center md:text-left">
          <div className="flex flex-col md:flex-row items-center gap-3.5 md:gap-4 min-w-0">
            {safeHttpsUrl(user.photoURL) ? (
              <img
                src={safeHttpsUrl(user.photoURL) || undefined}
                alt={user.username}
                width={56}
                height={56}
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-14 w-14 md:h-12 md:w-12 rounded-2xl object-cover border border-white/20 shrink-0 shadow-md"
              />
            ) : (
              <div className="p-2 rounded-2xl bg-white/10 border border-white/15 shrink-0">
                <InstagramLogo size={34} title="Instagram" className="rounded-lg" />
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-violet-200">Welcome back</div>
              <div className="text-xl sm:text-2xl font-extrabold text-white truncate">{user.username}</div>
              <div className="flex items-center justify-center md:justify-start gap-3 mt-0.5 text-xs text-slate-300">
                <span>Tier: <strong className="text-white">{user.tier}</strong></span>
                <span aria-hidden="true">·</span>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                  aria-label="Dashboard display currency"
                  className="text-xs font-bold text-violet-200 bg-transparent focus:outline-none cursor-pointer [&>option]:text-slate-900"
                >
                  {(Object.keys(CURRENCY_RATES) as CurrencyCode[]).map((c) => (
                    <option key={c} value={c}>{CURRENCY_RATES[c].label}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center md:justify-end gap-2.5 shrink-0 w-full md:w-auto">
            <button
              type="button"
              onClick={() => selectTab('funds', { scroll: true })}
              className="anim-press anim-btn-shimmer flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white text-xs sm:text-sm font-bold shadow-lg shadow-violet-900/40 hover:from-violet-400 hover:to-fuchsia-400 cursor-pointer whitespace-nowrap"
            >
              <Wallet className="h-4 w-4" aria-hidden="true" />
              <span>+ Add Funds</span>
            </button>
            <button
              type="button"
              onClick={() => setSignOutModalOpen(true)}
              className="anim-press h-10 px-3.5 rounded-xl surface-glass-dark text-slate-200 hover:text-red-300 hover:border-red-400/40 inline-flex items-center justify-center gap-1.5 text-xs font-bold shrink-0 cursor-pointer"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
              <span className="sm:hidden">Sign out</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          <div className="rounded-2xl bg-gradient-to-br from-white/15 to-white/5 border border-white/20 p-5 text-center sm:text-left">
            <div className="flex items-center justify-center sm:justify-between text-xs font-semibold text-violet-200 gap-2">
              <span className="inline-flex items-center gap-1.5">
                <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Wallet Balance</span>
              </span>
              {walletLoading && !serverWallet && <Loader2 className="h-3.5 w-3.5 animate-spin text-white" />}
            </div>
            <div data-testid="dash-balance" className="mt-2">
              {walletLoading && !serverWallet ? (
                <span className="text-2xl font-extrabold text-white">Loading…</span>
              ) : (
                <MoneyAmount
                  amountInr={user.balanceInr}
                  currency={currency}
                  startFromZero
                  durationMs={850}
                  className="text-3xl leading-tight font-extrabold text-white"
                  symbolClassName="text-violet-200"
                />
              )}
            </div>
            <div className="text-[11px] text-violet-200 mt-1.5">0% fee on UPI QR deposits</div>
          </div>

          <div className="surface-glass-dark rounded-2xl p-5 text-center sm:text-left">
            <div className="text-xs font-semibold text-slate-300">Total Spent</div>
            <div className="mt-2">
              <MoneyAmount
                amountInr={user.spentMonthInr}
                currency={currency}
                decimals={2}
                startFromZero
                durationMs={800}
                className="text-[28px] leading-tight font-extrabold text-white"
                symbolClassName="text-slate-300"
              />
            </div>
            <div className="text-[11px] text-slate-300 mt-1.5">Active account spend</div>
          </div>

          <div className="surface-glass-dark rounded-2xl p-5 text-center sm:text-left">
            <div className="text-xs font-semibold text-slate-300">Total Orders</div>
            <div data-testid="dash-total-orders" className="text-[28px] leading-tight font-extrabold text-white mt-2">
              <AnimatedInteger value={user.totalOrders} startFromZero durationMs={720} />
            </div>
            <div className="text-[11px] text-slate-300 mt-1.5 tabular-nums">
              {completionRate !== null
                ? `${completionRate}% completed (${completedOrdersCount}/${orders.length})`
                : `${orders.length} records loaded`}
            </div>
          </div>
        </div>
      </div>

      {/* Unread Failure / Refund Notifications */}
      {notifications.some((n) => !n.isRead) && (
        <div
          role="region"
          aria-label="Order notifications"
          className="rounded-2xl border border-amber-200 bg-amber-50/90 p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
        >
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-extrabold text-amber-900">
              <AlertCircle className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>Order &amp; Wallet Updates</span>
            </div>
            <ul className="space-y-1 text-xs text-amber-900">
              {notifications
                .filter((n) => !n.isRead)
                .slice(0, 4)
                .map((n) => (
                  <li key={n.id}>
                    <span className="font-mono font-bold">Order #{n.orderId}</span> · {n.message}
                  </li>
                ))}
            </ul>
          </div>
          <button
            type="button"
            onClick={() => void dismissNotifications()}
            className="px-3.5 py-1.5 rounded-lg border border-amber-300 bg-white text-xs font-bold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Dismiss Alerts
          </button>
        </div>
      )}

      {/* Main Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-start">
        {/* Compact Horizontal Scrollable Tab Strip (Mobile) + Full Sidebar (Desktop) */}
        <aside className="lg:col-span-3 surface-elevated rounded-2xl lg:rounded-3xl border border-slate-200/80 p-1.5 lg:p-3 flex lg:block gap-1.5 lg:space-y-1 overflow-x-auto no-scrollbar snap-x">
          {(
            [
              { id: 'new', label: 'New Order', shortLabel: 'Order', icon: PlusCircle },
              { id: 'funds', label: 'Add Funds', shortLabel: 'Funds', icon: Wallet },
              { id: 'orders', label: 'Orders History', shortLabel: 'Orders', icon: ListOrdered },
              { id: 'tickets', label: 'Support Tickets', shortLabel: 'Support', icon: MessageSquare },
              { id: 'child', label: 'Child Panel', shortLabel: 'Panel', icon: Globe },
              { id: 'account', label: 'API & Account', shortLabel: 'API', icon: KeyRound },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectTab(item.id, { scroll: true })}
                className={`anim-press snap-start shrink-0 lg:w-full min-h-[42px] px-3.5 lg:px-4 py-2 lg:py-3 rounded-xl lg:rounded-2xl flex items-center justify-center lg:justify-between gap-1.5 lg:gap-2 text-xs lg:text-sm font-bold cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-violet-50 hover:text-violet-700 bg-slate-50/80 lg:bg-transparent'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 lg:gap-3">
                  <Icon className="h-3.5 w-3.5 lg:h-4 lg:w-4 shrink-0" />
                  <span className="lg:hidden">{item.shortLabel}</span>
                  <span className="hidden lg:inline">{item.label}</span>
                </span>
                {item.id === 'orders' && orders.length > 0 && (
                  <span className={`hidden lg:inline text-[11px] font-mono tabular-nums ${active ? 'text-violet-200' : 'text-slate-400'}`}>
                    {orders.length}
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        {/* Active Panel */}
        <section
          ref={panelSectionRef}
          id="dashboard-panel"
          className="lg:col-span-9 scroll-mt-20 surface-elevated rounded-2xl lg:rounded-3xl border border-slate-200/80 p-4 sm:p-7"
        >
          <div key={tab} className={tabAnimRef.current}>
          {/* NEW ORDER */}
          {tab === 'new' && (
            !selectedService ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center space-y-2">
                <div className="text-sm font-bold text-slate-900">No active services in catalog</div>
                <p className="text-xs text-slate-600">
                  An administrator needs to enable at least one advertising or traffic campaign service.
                </p>
              </div>
            ) : (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              <form onSubmit={(e) => void handlePlaceOrder(e)} className="xl:col-span-8 space-y-5">
                <div className="flex flex-col sm:flex-row items-center sm:items-start text-center sm:text-left gap-3 pb-1">
                  <PlatformMark platform={selectedService.platform} size={38} className="mt-0.5 shadow-sm" />
                  <div>
                    <h2 className="text-xl font-extrabold text-slate-900">Place New Instagram Order</h2>
                    <p className="text-xs text-slate-500 mt-0.5">Tap the service dropdown below to choose and launch.</p>
                  </div>
                </div>

                {orderError && (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">
                    {orderError}
                  </div>
                )}

                <div ref={servicePickerRef} className="relative space-y-2">
                  <label htmlFor="ord-service-trigger" className="block text-xs font-bold text-slate-700">
                    Select Instagram Service
                  </label>

                  {/* Compact Mobile-First Dropdown Trigger */}
                  <button
                    id="ord-service-trigger"
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded={servicePickerOpen}
                    onClick={() => setServicePickerOpen((prev) => !prev)}
                    className={`anim-press w-full text-left rounded-2xl border p-3.5 sm:p-4 flex items-center justify-between gap-3 cursor-pointer ${
                      servicePickerOpen
                        ? 'border-violet-500 bg-gradient-to-br from-violet-50 via-white to-fuchsia-50/40 ring-2 ring-violet-500/20 shadow-md'
                        : 'border-slate-200 bg-white hover:border-violet-300 shadow-xs'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <PlatformMark platform={selectedService.platform} size={32} className="shadow-xs shrink-0" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-mono font-bold text-violet-700">
                          <span>#{selectedService.id}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-sans font-semibold text-slate-500 tabular-nums">
                            Min {selectedService.min.toLocaleString()} ·{' '}
                            <span className="line-through text-slate-400">
                              {formatCurrency(calculateCompareAtOriginalPrice(selectedService.ratePer1kInr), currency)}
                            </span>{' '}
                            {formatCurrency(selectedService.ratePer1kInr, currency)} / 1k
                          </span>
                        </div>
                        <div className="text-sm font-extrabold text-slate-900 truncate mt-0.5">
                          {selectedService.name}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <div className="text-right">
                        <div className="text-[10px] font-semibold text-slate-500">Starts at</div>
                        <OfferPrice
                          priceInr={minOrderCost}
                          currency={currency}
                          size="sm"
                          layout="stacked"
                          align="right"
                          priceClassName="text-violet-700"
                        />
                      </div>
                      <span
                        className={`h-8 w-8 rounded-xl inline-flex items-center justify-center transition-colors ${
                          servicePickerOpen ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        <ChevronDown
                          className={`h-4 w-4 transition-transform duration-200 ${servicePickerOpen ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                      </span>
                    </div>
                  </button>

                  {/* Desktop Dropdown */}
                  {servicePickerOpen && (
                    <div
                      role="listbox"
                      aria-label="Instagram services"
                      className="hidden sm:block anim-panel-enter sm:absolute sm:inset-x-0 sm:top-full sm:mt-2 sm:z-30 rounded-2xl border border-violet-200/90 bg-white shadow-2xl shadow-slate-950/20 p-2.5 space-y-2 max-h-[60vh] overflow-y-auto overscroll-contain"
                    >
                      <div className="px-2 pt-0.5 pb-1 flex items-center justify-between text-[11px] font-bold text-slate-500">
                        <span>{catalogServices.length} Active Instagram Services · 50% OFF</span>
                        <button
                          type="button"
                          onClick={() => setServicePickerOpen(false)}
                          className="text-violet-700 hover:underline cursor-pointer px-2 py-1"
                        >
                          Close
                        </button>
                      </div>
                      {catalogServices.map((s) => {
                        const active = s.id === selectedService.id;
                        const sMin = getEffectiveMinQuantity(s);
                        const sPricing = getServicePricingSummary(s);
                        return (
                          <button
                            key={s.id}
                            type="button"
                            role="option"
                            aria-selected={active}
                            onClick={() => {
                              setServiceId(s.id);
                              setQuantityValue(sMin);
                              setServicePickerOpen(false);
                            }}
                            className={`anim-press w-full text-left rounded-2xl border p-3.5 flex flex-col justify-between gap-2 cursor-pointer ${
                              active
                                ? 'border-violet-500 bg-gradient-to-br from-violet-50 via-white to-fuchsia-50/40 ring-2 ring-violet-500/20 shadow-xs'
                                : 'border-slate-200/90 bg-slate-50/70 hover:bg-white hover:border-violet-300'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold text-violet-700">
                                <InstagramLogo size={16} title="" />
                                <span>#{s.id}</span>
                                {active && (
                                  <span className="ml-1 inline-flex items-center justify-center h-4 w-4 rounded-full bg-violet-600 text-white">
                                    <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                  </span>
                                )}
                              </span>
                              <OfferPrice
                                priceInr={sPricing.minOrderPriceInr}
                                currency={currency}
                                size="sm"
                                layout="inline"
                                align="right"
                                suffix={`min ${s.min.toLocaleString()}`}
                                priceClassName="text-violet-700"
                              />
                            </div>
                            <div className="text-sm font-bold text-slate-900 leading-snug">
                              {s.name}
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 tabular-nums pt-1 border-t border-slate-200/60">
                              <span>
                                Rate:{' '}
                                <span className="line-through text-slate-400">
                                  {formatCurrency(sPricing.originalRatePer1kInr, currency)}
                                </span>{' '}
                                <strong className="text-slate-900">
                                  {formatCurrency(sPricing.ratePer1kInr, currency)}
                                </strong>{' '}
                                / 1k
                              </span>
                              <span className="font-semibold text-violet-700">
                                {active ? 'Selected' : 'Select'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Mobile Edge-to-Edge Portaled Bottom Sheet */}
                  {servicePickerOpen &&
                    typeof document !== 'undefined' &&
                    createPortal(
                      <div
                        className="sm:hidden fixed inset-0 z-50 flex items-end bg-slate-950/60 backdrop-blur-[2px] anim-backdrop-enter"
                        onClick={() => setServicePickerOpen(false)}
                      >
                        <div
                          role="listbox"
                          aria-label="Choose Instagram service"
                          data-service-picker-sheet="true"
                          onClick={(e) => e.stopPropagation()}
                          className="anim-sheet-up w-full rounded-t-3xl bg-white border-t border-slate-200 shadow-2xl flex flex-col max-h-[85vh] overflow-hidden"
                        >
                          <div className="shrink-0 px-4 pt-2.5 pb-3 border-b border-slate-100 bg-white space-y-3">
                            <div className="mx-auto h-1.5 w-12 rounded-full bg-slate-200" aria-hidden="true" />
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <h3 className="text-base font-extrabold text-slate-900">Choose Service</h3>
                                <p className="text-xs text-slate-500">
                                  {catalogServices.length} Instagram services · 50% OFF active
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setServicePickerOpen(false)}
                                aria-label="Close service picker"
                                className="h-11 w-11 shrink-0 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 cursor-pointer"
                              >
                                <X className="h-5 w-5" aria-hidden="true" />
                              </button>
                            </div>
                            <div className="relative">
                              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                              <input
                                type="search"
                                value={serviceSearch}
                                onChange={(e) => setServiceSearch(e.target.value)}
                                placeholder="Search by name, #ID, or category..."
                                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-9 py-2 text-sm text-slate-900 focus:outline-none focus:border-violet-500 focus:bg-white"
                              />
                              {serviceSearch && (
                                <button
                                  type="button"
                                  onClick={() => setServiceSearch('')}
                                  aria-label="Clear search"
                                  className="absolute right-1.5 top-1/2 -translate-y-1/2 h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                                >
                                  <X className="h-4 w-4" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="flex-1 overflow-y-auto overscroll-contain p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-2.5">
                            {filteredPickerServices.length === 0 ? (
                              <div className="py-10 text-center space-y-2">
                                <p className="text-sm font-semibold text-slate-600">No matching services found</p>
                                <button
                                  type="button"
                                  onClick={() => setServiceSearch('')}
                                  className="min-h-[44px] px-4 rounded-xl bg-violet-50 text-violet-700 text-sm font-bold cursor-pointer"
                                >
                                  Show all services
                                </button>
                              </div>
                            ) : (
                              filteredPickerServices.map((s) => {
                                const active = s.id === selectedService.id;
                                const sMin = getEffectiveMinQuantity(s);
                                const sPricing = getServicePricingSummary(s);
                                return (
                                  <button
                                    key={s.id}
                                    type="button"
                                    role="option"
                                    aria-selected={active}
                                    onClick={() => {
                                      setServiceId(s.id);
                                      setQuantityValue(sMin);
                                      setServicePickerOpen(false);
                                    }}
                                    className={`anim-press w-full min-h-[76px] text-left rounded-2xl border p-4 flex flex-col justify-between gap-2.5 cursor-pointer ${
                                      active
                                        ? 'border-violet-500 bg-gradient-to-br from-violet-50 via-white to-fuchsia-50/40 ring-2 ring-violet-500/20 shadow-sm'
                                        : 'border-slate-200 bg-slate-50/70 active:bg-violet-50/40'
                                    }`}
                                  >
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="min-w-0">
                                        <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-violet-700">
                                          <InstagramLogo size={16} title="" />
                                          <span>#{s.id}</span>
                                          <span aria-hidden="true" className="text-slate-300">·</span>
                                          <span className="font-sans font-semibold text-slate-500">{s.avgTime}</span>
                                          {active && (
                                            <span className="ml-1 inline-flex items-center justify-center h-4 w-4 rounded-full bg-violet-600 text-white">
                                              <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                            </span>
                                          )}
                                        </div>
                                        <div className="text-sm font-bold text-slate-900 leading-snug mt-1">
                                          {s.name}
                                        </div>
                                      </div>
                                      <div className="shrink-0 text-right">
                                        <div className="text-[11px] font-semibold text-slate-500">Starts at</div>
                                        <OfferPrice
                                          priceInr={sPricing.minOrderPriceInr}
                                          currency={currency}
                                          size="sm"
                                          layout="stacked"
                                          align="right"
                                          priceClassName="text-violet-700"
                                        />
                                      </div>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 text-xs text-slate-600 tabular-nums pt-2 border-t border-slate-200/70">
                                      <span>
                                        <span className="font-semibold text-slate-800">
                                          {formatCurrency(sPricing.ratePer1kInr, currency)}
                                        </span>{' '}
                                        / 1k · Min {s.min.toLocaleString()}
                                      </span>
                                      <span className="font-bold text-violet-700">
                                        {active ? 'Selected' : 'Tap to select'}
                                      </span>
                                    </div>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>
                      </div>,
                      document.body
                    )}
                </div>

                {/* Highly Visible Minimum Order Cost Summary */}
                <div className="grid grid-cols-3 gap-2 sm:gap-3 rounded-2xl bg-violet-50/90 border border-violet-200/90 p-3 sm:p-3.5 text-center sm:text-left">
                  <div>
                    <div className="text-[10px] font-bold text-violet-700">
                      Starts At ({selectedService.min.toLocaleString()} min)
                    </div>
                    <div className="mt-0.5">
                      <OfferPrice
                        priceInr={minOrderCost}
                        currency={currency}
                        size="sm"
                        layout="inline"
                        showPercentLabel={false}
                        priceClassName="text-violet-800"
                      />
                    </div>
                  </div>
                  <div className="border-x border-violet-200/70 px-2">
                    <div className="text-[10px] font-bold text-slate-500">
                      Price / 1,000
                    </div>
                    <div className="mt-0.5">
                      <OfferPrice
                        priceInr={selectedService.ratePer1kInr}
                        currency={currency}
                        size="sm"
                        layout="inline"
                        showPercentLabel={false}
                        priceClassName="text-slate-900"
                      />
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold text-emerald-700">
                      Launch Offer
                    </div>
                    <div className="text-xs sm:text-sm font-extrabold text-emerald-700 tabular-nums mt-0.5">
                      50% OFF Applied
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="ord-link" className="block text-xs font-bold text-slate-700 mb-1.5">
                    Target Instagram Link
                  </label>
                  <input
                    id="ord-link"
                    type="url"
                    maxLength={512}
                    value={orderLink}
                    onChange={(e) => setOrderLink(e.target.value)}
                    placeholder="https://www.instagram.com/reel/... or /p/..."
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                </div>

                <div className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="ord-qty" className="flex items-center justify-between text-xs font-bold text-slate-700 mb-1.5">
                        <span>Quantity</span>
                        <span className="text-[11px] font-semibold text-violet-700 tabular-nums">
                          Min {effectiveMinQty.toLocaleString()} · Max {selectedService.max.toLocaleString()}
                        </span>
                      </label>
                      <input
                        id="ord-qty"
                        type="number"
                        inputMode="numeric"
                        min={effectiveMinQty}
                        max={selectedService.max}
                        step={1}
                        aria-invalid={qtyInvalid}
                        aria-describedby={qtyInvalid ? 'ord-qty-error' : undefined}
                        value={orderQtyRaw}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setOrderQtyRaw(raw);
                          if (raw.trim() === '') {
                            setOrderQty(0);
                            return;
                          }
                          const parsed = Number(raw);
                          setOrderQty(Number.isFinite(parsed) ? parsed : 0);
                          if (orderError && parsed >= effectiveMinQty) setOrderError('');
                        }}
                        className={`w-full min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm money-font font-bold rounded-xl border bg-white focus:outline-none focus:ring-2 transition-colors ${
                          qtyInvalid
                            ? 'border-red-400 text-red-700 bg-red-50/40 focus:ring-red-400'
                            : 'border-slate-200 text-slate-900 focus:ring-violet-500'
                        }`}
                      />
                    </div>
                    <div className="rounded-xl bg-violet-50/80 border border-violet-200/80 px-4 py-2.5 flex flex-col justify-center">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-violet-700">Order Charge</span>
                        <OfferPrice
                          priceInr={orderCharge}
                          currency={currency}
                          size="md"
                          layout="inline"
                          align="right"
                          priceClassName="text-violet-800"
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] mt-0.5">
                        <span className={insufficientForOrder ? 'text-red-700 font-semibold' : 'text-slate-500'}>
                          {insufficientForOrder ? 'Insufficient wallet balance' : 'Balance after order'}
                        </span>
                        {insufficientForOrder ? (
                          <button
                            type="button"
                            onClick={() => selectTab('funds', { scroll: true })}
                            className="min-h-[36px] font-bold text-violet-700 hover:underline cursor-pointer"
                          >
                            Add Funds
                          </button>
                        ) : (
                          <MoneyAmount
                            amountInr={projectedBalance}
                            currency={currency}
                            countUp={false}
                            className="font-bold text-slate-700"
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Live Minimum / Maximum Requirement Banner */}
                  {qtyBelowMin && (
                    <div
                      key={`min-err-${qtyShakeKey}`}
                      id="ord-qty-error"
                      role="alert"
                      className="anim-shake rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-red-800"
                    >
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <AlertCircle className="h-4 w-4 text-red-600 shrink-0" aria-hidden="true" />
                        <span>
                          Minimum order required: <strong className="money-font">{effectiveMinQty.toLocaleString()}</strong> (Minimum amount: <strong className="money-font">{formatCurrency(minOrderCost, currency)}</strong>). You cannot order under {effectiveMinQty.toLocaleString()}.
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setQuantityValue(effectiveMinQty)}
                        className="anim-press self-start sm:self-auto min-h-[40px] px-3.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Set to {effectiveMinQty.toLocaleString()}
                      </button>
                    </div>
                  )}

                  {qtyAboveMax && (
                    <div
                      id="ord-qty-error"
                      role="alert"
                      className="anim-panel-enter rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-red-800"
                    >
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <AlertCircle className="h-4 w-4 text-red-600 shrink-0" aria-hidden="true" />
                        <span>
                          Maximum quantity is <strong className="money-font">{selectedService.max.toLocaleString()}</strong>.
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setQuantityValue(selectedService.max)}
                        className="anim-press self-start sm:self-auto min-h-[40px] px-3.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Set to Max
                      </button>
                    </div>
                  )}

                  {qtyPresets.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold text-slate-500 mr-1">Quick qty:</span>
                      {qtyPresets.map((preset) => {
                        const label =
                          preset === effectiveMinQty
                            ? `Min (${preset.toLocaleString()})`
                            : preset >= 1000
                              ? `${preset / 1000}K`
                              : preset.toLocaleString();
                        const active = orderQty === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setQuantityValue(preset)}
                            className={`anim-press min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold border tabular-nums cursor-pointer ${
                              active
                                ? 'bg-violet-600 border-violet-600 text-white shadow-xs'
                                : 'bg-white border-slate-200 text-slate-700 hover:border-violet-300 hover:text-violet-700'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {selectedService.type === 'Default' && (
                  <DeliveryCurvePicker
                    value={deliveryCurve}
                    onChange={setDeliveryCurve}
                    quantity={orderQty}
                    serviceMinQty={effectiveMinQty}
                    curveMinQty={selectedService.curveMinQty}
                  />
                )}

                <button
                  type="submit"
                  disabled={submittingOrder || orderCooldown > 0 || qtyInvalid || insufficientForOrder}
                  className={`anim-press w-full min-h-[48px] py-3.5 rounded-2xl text-white text-sm font-bold cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums inline-flex items-center justify-center gap-2 ${
                    !qtyInvalid && !insufficientForOrder && !submittingOrder && orderCooldown === 0
                      ? 'anim-btn-shimmer bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 shadow-lg shadow-violet-600/20'
                      : 'bg-slate-400'
                  }`}
                >
                  {submittingOrder && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>
                    {submittingOrder
                      ? 'Submitting Order...'
                      : qtyBelowMin
                        ? `Minimum ${effectiveMinQty.toLocaleString()} Required`
                        : qtyAboveMax
                          ? `Maximum ${selectedService.max.toLocaleString()} Allowed`
                          : insufficientForOrder
                            ? 'Insufficient Balance — Add Funds'
                            : formatCooldownLabel(`Submit Order (${formatCurrency(orderCharge, currency)})`, orderCooldown)}
                  </span>
                </button>
                {orderCooldown > 0 && (
                  <p className="text-[11px] text-amber-700 text-center tabular-nums">
                    Order limit reached — wait {orderCooldown}s before submitting another order.
                  </p>
                )}
              </form>

              <div className="xl:col-span-4 rounded-xl border border-slate-200 bg-slate-50 p-5 space-y-3 text-xs">
                <div className="flex items-center gap-2.5 pb-1">
                  <InstagramLogo size={24} title="Instagram" />
                  <div className="font-bold text-slate-900 text-sm">Service Specifications</div>
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-200/70">
                  <span className="text-slate-500">Service ID</span>
                  <span className="font-mono font-bold text-slate-900">#{selectedService.id}</span>
                </div>
                <div className="flex justify-between items-center py-1.5 border-b border-slate-200/70">
                  <span className="text-slate-500">Price / 1,000</span>
                  <OfferPrice
                    priceInr={selectedService.ratePer1kInr}
                    currency={currency}
                    size="sm"
                    layout="inline"
                    align="right"
                    showPercentLabel={false}
                    priceClassName="text-slate-900"
                  />
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-200/70">
                  <span className="text-slate-500">Minimum Order</span>
                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                    {selectedService.min.toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between items-center py-2 px-2.5 -mx-1 rounded-lg bg-violet-50 border border-violet-200/80">
                  <span className="font-bold text-violet-800">Starts At (Min)</span>
                  <OfferPrice
                    priceInr={minOrderCost}
                    currency={currency}
                    size="sm"
                    layout="stacked"
                    align="right"
                    priceClassName="text-violet-800"
                  />
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-200/70">
                  <span className="text-slate-500">Start Time</span>
                  <span className="font-semibold text-slate-900">{selectedService.startTime}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-200/70">
                  <span className="text-slate-500">Speed</span>
                  <span className="font-semibold text-slate-900">{selectedService.speed}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-200/70">
                  <span className="text-slate-500">Warranty</span>
                  <span className="font-semibold text-emerald-700">{selectedService.refillLabel}</span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-slate-500">Avg Completion</span>
                  <span className="font-semibold text-slate-900">{selectedService.avgTime}</span>
                </div>
                <p className="text-slate-600 leading-relaxed pt-2">{selectedService.description}</p>
              </div>
            </div>
            )
          )}

          {/* ORDERS HISTORY */}
          {tab === 'orders' && (
            <div className="space-y-4 sm:space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h2 className="text-xl font-extrabold text-slate-900">Orders History</h2>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <input
                    type="search"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    placeholder="Search order ID, link, service..."
                    aria-label="Search orders"
                    className="min-h-[44px] px-3.5 py-2 text-base sm:text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500 flex-1 sm:w-64"
                  />
                  <button
                    type="button"
                    disabled={syncingOrders}
                    onClick={() => void syncMyOrders()}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingOrders ? 'animate-spin' : ''}`} />
                    <span>{syncingOrders ? 'Syncing...' : 'Sync Status'}</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                {ORDER_STATUS_TABS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatusFilter(s)}
                    className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                      statusFilter === s ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>

              {/* Mobile Card View (zero horizontal scrolling, large thumb targets) */}
              <div className="md:hidden space-y-3">
                {visibleOrders.map((o) => {
                  const rowProgress = calculateOrderProgress({
                    quantity: o.quantity,
                    remains: o.remains,
                    status: o.status,
                    dispatchStatus: o.dispatchStatus,
                  });
                  const statusTone =
                    o.status === 'Completed'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : o.status === 'Cancelled' || o.status === 'Failed'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : o.status === 'Partial'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-violet-50 text-violet-700 border-violet-200';
                  return (
                    <div key={o.id} className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-mono text-xs font-extrabold text-slate-900">
                          <InstagramLogo size={16} title="" />
                          <span>#{o.id}</span>
                        </span>
                        <span className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${statusTone}`}>
                          {o.status}
                        </span>
                      </div>

                      <div className="space-y-1">
                        <div className="text-sm font-bold text-slate-900 leading-snug">{o.serviceName}</div>
                        <div className="text-xs text-slate-500 truncate">{o.link}</div>
                        {o.deliveryCurve && (
                          <div className="text-[10px] font-semibold text-violet-700">
                            Chart: {getDeliveryCurveProfile(o.deliveryCurve).shortLabel}
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 border border-slate-100 p-2.5 text-xs">
                        <div>
                          <div className="text-[10px] font-semibold text-slate-500">Charge</div>
                          <MoneyAmount
                            amountInr={o.chargeInr}
                            currency={currency}
                            countUp={false}
                            className="font-extrabold text-violet-700 text-sm"
                          />
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] font-semibold text-slate-500">Qty / Rem</div>
                          <div className="font-mono font-bold text-slate-900 tabular-nums">
                            {o.quantity.toLocaleString()} / {rowProgress.remainingQuantity.toLocaleString()}
                          </div>
                        </div>
                      </div>

                      {rowProgress.progressPercent !== null ? (
                        <div className="flex items-center gap-2">
                          <div className="h-2 flex-1 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                o.status === 'Completed'
                                  ? 'bg-emerald-500'
                                  : o.status === 'Failed' || o.status === 'Cancelled'
                                    ? 'bg-red-400'
                                    : 'bg-violet-600'
                              }`}
                              style={{ width: `${rowProgress.progressPercent}%` }}
                            />
                          </div>
                          <span className="text-[11px] font-mono font-bold text-slate-600 tabular-nums shrink-0">
                            {rowProgress.progressPercent}%
                          </span>
                        </div>
                      ) : (
                        <div className="text-[11px] font-medium text-slate-500">
                          Awaiting live provider sync
                        </div>
                      )}

                      {o.failureReason && (
                        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-[11px] font-medium text-red-800">
                          {o.failureReason}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void handleOpenOrderDetails(o)}
                          className="anim-press min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-violet-50 border border-violet-200 text-violet-700 text-xs font-bold hover:bg-violet-100 cursor-pointer"
                        >
                          <Activity className="h-3.5 w-3.5" />
                          <span>View Graph</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReorder(o)}
                          className="anim-press min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-slate-100 text-slate-800 text-xs font-bold hover:bg-violet-100 hover:text-violet-700 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Reorder</span>
                        </button>
                        {o.refillAllowed && !o.refillRequested && (o.status === 'Completed' || o.status === 'Partial') && (
                          <button
                            type="button"
                            disabled={actingOrderId === o.id || refillCooldown > 0}
                            onClick={() => void handleRefillClick(o.id)}
                            className="anim-press min-h-[44px] inline-flex items-center justify-center px-3 rounded-xl bg-emerald-50 text-emerald-700 text-xs font-bold hover:bg-emerald-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed tabular-nums"
                          >
                            {formatCooldownLabel('Refill', refillCooldown)}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleGetHelpForOrder(o)}
                          className={`anim-press min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-violet-50 text-violet-700 text-xs font-bold hover:bg-violet-100 cursor-pointer ${
                            !(o.refillAllowed && !o.refillRequested && (o.status === 'Completed' || o.status === 'Partial'))
                              ? 'col-span-2'
                              : ''
                          }`}
                        >
                          <LifeBuoy className="h-3.5 w-3.5" />
                          <span>Get Help</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
                {visibleOrders.length === 0 && (
                  <div className="rounded-xl border border-slate-200 p-8 text-center text-xs text-slate-500">
                    No matching orders found.
                  </div>
                )}
              </div>

              {/* Desktop Orders Table */}
              <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200">
                      <th className="py-3 px-4">ID</th>
                      <th className="py-3 px-4">Service &amp; Link</th>
                      <th className="py-3 px-4 text-right">Charge</th>
                      <th className="py-3 px-4 text-right">Qty / Rem</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleOrders.map((o) => {
                      const rowProgress = calculateOrderProgress({
                        quantity: o.quantity,
                        remains: o.remains,
                        status: o.status,
                        dispatchStatus: o.dispatchStatus,
                      });
                      return (
                      <tr key={o.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                          <div>#{o.id}</div>
                        </td>
                        <td className="py-3 px-4 max-w-xs">
                          <div className="flex items-center gap-2">
                            <InstagramLogo size={15} title="" />
                            <div className="font-semibold text-slate-900 truncate">{o.serviceName}</div>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5 pl-[23px] flex items-center gap-2">
                            <span className="truncate">{o.link}</span>
                            {o.deliveryCurve && (
                              <span className="text-[10px] font-semibold text-violet-700 shrink-0">
                                · {getDeliveryCurveProfile(o.deliveryCurve).shortLabel}
                              </span>
                            )}
                          </div>
                          {rowProgress.progressPercent !== null ? (
                            <div className="mt-1.5 pl-[23px] flex items-center gap-2">
                              <div className="h-1.5 flex-1 max-w-[140px] rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className={`anim-progress-bar h-full rounded-full ${
                                    o.status === 'Completed'
                                      ? 'bg-emerald-500'
                                      : o.status === 'Failed' || o.status === 'Cancelled'
                                        ? 'bg-red-400'
                                        : 'bg-violet-600'
                                  }`}
                                  style={{ width: `${rowProgress.progressPercent}%` }}
                                />
                              </div>
                              <span className="text-[10px] font-mono font-bold text-slate-500 tabular-nums">
                                {rowProgress.progressPercent}%
                              </span>
                            </div>
                          ) : (
                            <div className="mt-1 pl-[23px] text-[10px] font-medium text-slate-400">
                              Awaiting live provider sync
                            </div>
                          )}
                          {o.failureReason && (
                            <div className="text-[11px] text-red-700 mt-0.5 pl-[23px] truncate" title={o.failureReason}>
                              {o.failureReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <MoneyAmount
                            amountInr={o.chargeInr}
                            currency={currency}
                            countUp={false}
                            className="font-extrabold text-violet-700"
                          />
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                          <div>
                            {o.quantity.toLocaleString()} / {rowProgress.remainingQuantity.toLocaleString()}
                          </div>
                          {rowProgress.reliable && rowProgress.completedQuantity !== null && rowProgress.completedQuantity > 0 && (
                            <div className="text-[10px] font-sans text-emerald-700">
                              {o.status === 'Completed'
                                ? `${rowProgress.completedQuantity.toLocaleString()} completed`
                                : `${rowProgress.completedQuantity.toLocaleString()} sent so far`}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 font-bold whitespace-nowrap">
                          <span
                            className={
                              o.status === 'Completed'
                                ? 'text-emerald-700'
                                : o.status === 'Cancelled' || o.status === 'Failed'
                                  ? 'text-red-700'
                                  : o.status === 'Partial'
                                    ? 'text-amber-700'
                                    : 'text-violet-700'
                            }
                          >
                            {o.status}
                          </span>
                          {o.refillRequested && (
                            <span className="block text-[10px] text-emerald-600">Refill active</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => void handleOpenOrderDetails(o)}
                            className="anim-press inline-flex items-center gap-1 px-2.5 py-1 rounded bg-violet-50 border border-violet-200 text-violet-700 font-bold hover:bg-violet-100 cursor-pointer"
                          >
                            <Activity className="h-3 w-3" />
                            <span>Graph &amp; Details</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReorder(o)}
                            className="anim-press inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-100 text-slate-700 font-bold hover:bg-violet-100 hover:text-violet-700 cursor-pointer"
                            title="Order again with same link and quantity"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Reorder</span>
                          </button>
                          {o.refillAllowed && !o.refillRequested && (o.status === 'Completed' || o.status === 'Partial') && (
                            <button
                              type="button"
                              disabled={actingOrderId === o.id || refillCooldown > 0}
                              onClick={() => void handleRefillClick(o.id)}
                              className="anim-press px-2.5 py-1 rounded bg-emerald-50 text-emerald-700 font-bold hover:bg-emerald-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed tabular-nums"
                            >
                              {formatCooldownLabel('Refill', refillCooldown)}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleGetHelpForOrder(o)}
                            className="anim-press inline-flex items-center gap-1 px-2.5 py-1 rounded bg-violet-50 text-violet-700 font-bold hover:bg-violet-100 cursor-pointer"
                          >
                            <LifeBuoy className="h-3 w-3" />
                            <span>Get Help</span>
                          </button>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
                {visibleOrders.length === 0 && (
                  <div className="p-8 text-center text-slate-500">No matching orders found.</div>
                )}
              </div>
            </div>
          )}

          {/* ADD FUNDS */}
          {tab === 'funds' && <AddFundsPanel />}

          {/* SUPPORT TICKETS */}
          {tab === 'tickets' && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              <form onSubmit={(e) => void handleCreateTicket(e)} className="xl:col-span-5 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
                <h2 className="text-base font-extrabold text-slate-900">Open New Ticket</h2>
                <input
                  type="text"
                  value={tSubject}
                  onChange={(e) => setTSubject(e.target.value)}
                  placeholder="Subject"
                  aria-label="Ticket subject"
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 bg-white"
                />
                <select
                  value={tCategory}
                  onChange={(e) => setTCategory(e.target.value as SupportTicket['category'])}
                  aria-label="Ticket category"
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 bg-white"
                >
                  <option value="Order not starting">Order not starting</option>
                  <option value="Order delayed">Order delayed</option>
                  <option value="Order partially completed">Order partially completed</option>
                  <option value="Order marked completed but issue remains">Order marked completed but issue remains</option>
                  <option value="Incorrect order information">Incorrect order information</option>
                  <option value="Payment or wallet issue">Payment or wallet issue</option>
                  <option value="Refill Request">Refill Request</option>
                  <option value="API Support">API Support</option>
                  <option value="Child Panel">Child Panel</option>
                  <option value="Other">Other</option>
                </select>
                <input
                  type="text"
                  value={tOrderId}
                  onChange={(e) => setTOrderId(e.target.value)}
                  placeholder="Order ID (optional)"
                  aria-label="Related order ID"
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm font-mono rounded-xl border border-slate-200 bg-white"
                />
                <textarea
                  rows={4}
                  value={tMessage}
                  onChange={(e) => setTMessage(e.target.value)}
                  placeholder="Describe your request..."
                  aria-label="Ticket message"
                  className="w-full px-3 py-2.5 text-base sm:text-sm rounded-xl border border-slate-200 bg-white"
                />
                <button
                  type="submit"
                  disabled={submittingTicket || ticketCooldown > 0}
                  className="anim-press w-full min-h-[44px] py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
                >
                  {submittingTicket ? 'Submitting...' : formatCooldownLabel('Submit Ticket', ticketCooldown)}
                </button>
                {ticketCooldown > 0 && (
                  <p className="text-[11px] text-amber-700 text-center tabular-nums">
                    Ticket cooldown active — wait {ticketCooldown}s before opening another ticket.
                  </p>
                )}
              </form>

              <div className="xl:col-span-7 space-y-4">
                {closedNoticeTickets.length > 0 && (
                  <div className="rounded-xl border border-slate-300 bg-slate-50 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                        <Lock className="h-3.5 w-3.5 text-slate-700" aria-hidden="true" />
                        <span>Closed &amp; Locked Ticket Update (One-Time View)</span>
                      </span>
                      <span className="text-[11px] font-semibold text-slate-500">
                        Auto-clears from your view after this visit
                      </span>
                    </div>
                    <div className="space-y-2">
                      {closedNoticeTickets.map((ct) => {
                        const lastMsg = ct.messages[ct.messages.length - 1];
                        return (
                          <div
                            key={ct.id}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 flex flex-wrap items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="inline-flex items-center gap-1 font-mono font-bold text-slate-900">
                                  <Lock className="h-3 w-3 text-slate-500" aria-hidden="true" />
                                  <span>#{ct.id}</span>
                                </span>
                                <span className="font-bold text-slate-900 truncate">{ct.subject}</span>
                              </div>
                              {lastMsg && (
                                <p className="text-[11px] text-slate-600 truncate">
                                  {lastMsg.sender === 'support' ? 'Support: ' : 'Last note: '}
                                  {lastMsg.text}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={dismissingTicketId === ct.id}
                              onClick={() => void handleDismissClosedTicket(ct.id)}
                              className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800 cursor-pointer disabled:opacity-60 whitespace-nowrap"
                            >
                              {dismissingTicketId === ct.id ? 'Clearing...' : 'Got it, Clear'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div role="tablist" aria-label="Ticket views" className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 p-1">
                    {(
                      [
                        { id: 'open', label: 'Open', count: ticketCounts.open },
                        { id: 'resolved', label: 'Resolved', count: ticketCounts.resolved },
                        { id: 'history', label: 'History', count: ticketCounts.history },
                      ] as const
                    ).map((bucket) => (
                      <button
                        key={bucket.id}
                        type="button"
                        role="tab"
                        aria-selected={ticketBoxTab === bucket.id}
                        onClick={() => setTicketBoxTab(bucket.id)}
                        className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer tabular-nums ${
                          ticketBoxTab === bucket.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {bucket.label} ({bucket.count})
                      </button>
                    ))}
                  </div>
                  {lastClosedTicketId !== null && ticketBoxTab !== 'history' && (
                    <button
                      type="button"
                      onClick={() => {
                        setTicketBoxTab('history');
                        setActiveTicketId(lastClosedTicketId);
                      }}
                      className="text-xs font-bold text-violet-700 hover:text-violet-800 cursor-pointer"
                    >
                      Ticket #{lastClosedTicketId} locked — view once →
                    </button>
                  )}
                </div>

                {ticketBoxTab === 'history' && bucketTickets.length > 0 && (
                  <input
                    type="search"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Find closed ticket by unique # number or subject..."
                    aria-label="Search ticket history"
                    className="w-full min-h-[40px] px-3 py-1.5 text-base sm:text-xs rounded-xl border border-slate-200 bg-white"
                  />
                )}

                {visibleTickets.length > 0 && (
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                    {visibleTickets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setActiveTicketId(t.id)}
                        className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer border inline-flex items-center gap-1.5 ${
                          activeTicket?.id === t.id
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {(t.status === 'Closed' || t.isLocked) && (
                          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        )}
                        <span className="font-mono">#{t.id}</span> · {t.status}
                      </button>
                    ))}
                  </div>
                )}

                {activeTicket ? (
                  <div className="rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-violet-700">
                          <span className="font-mono font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">
                            Ticket #{activeTicket.id}
                          </span>
                          <span>
                            {activeTicket.category} {activeTicket.orderId ? `· Order #${activeTicket.orderId}` : ''}
                          </span>
                        </div>
                        <h3 className="text-base font-extrabold text-slate-900 mt-1 break-words">{activeTicket.subject}</h3>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                            activeTicket.status === 'Closed' || activeTicket.isLocked
                              ? 'bg-slate-100 text-slate-700 border border-slate-300'
                              : activeTicket.status === 'Resolved' || activeTicket.status === 'Answered'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-violet-50 text-violet-700 border border-violet-200'
                          }`}
                        >
                          {(activeTicket.status === 'Closed' || activeTicket.isLocked) && (
                            <Lock className="h-3 w-3 text-slate-500" aria-hidden="true" />
                          )}
                          <span>{activeTicket.status === 'Closed' ? 'Closed & Locked' : activeTicket.status}</span>
                        </span>
                        {activeTicket.status !== 'Closed' && !activeTicket.isLocked ? (
                          <button
                            type="button"
                            disabled={closingTicketId === activeTicket.id}
                            onClick={() => void handleCloseTicket(activeTicket.id)}
                            aria-label={`Close ticket #${activeTicket.id}`}
                            className="anim-press min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:border-red-300 hover:bg-red-50 hover:text-red-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap inline-flex items-center gap-1.5"
                          >
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            <span>{closingTicketId === activeTicket.id ? 'Closing...' : 'Close & Lock'}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={dismissingTicketId === activeTicket.id}
                            onClick={() => void handleDismissClosedTicket(activeTicket.id)}
                            aria-label={`Clear closed ticket #${activeTicket.id}`}
                            className="anim-press min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-60 whitespace-nowrap"
                          >
                            {dismissingTicketId === activeTicket.id ? 'Clearing...' : 'Clear from View'}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
                      {activeTicket.messages.map((m, i) => (
                        <div
                          key={i}
                          className={`rounded-xl p-3 text-xs ${
                            m.sender === 'support' ? 'bg-violet-50 text-slate-800 border border-violet-100' : 'bg-slate-50 text-slate-800 border border-slate-200'
                          }`}
                        >
                          <div className="font-bold text-[11px] mb-1">
                            {m.sender === 'support' ? 'PulseSMM Support Desk' : user.username} · {m.time}
                          </div>
                          <p>{m.text}</p>
                        </div>
                      ))}
                    </div>
                    {activeTicket.status === 'Closed' || activeTicket.isLocked ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 flex items-center gap-2">
                        <Lock className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                        <span>
                          Closed &amp; Locked under <span className="font-mono font-bold text-slate-800">#{activeTicket.id}</span> — it cannot be reopened and will auto-delete from your side after this view.
                        </span>
                      </div>
                    ) : (
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          placeholder="Write a reply..."
                          className="flex-1 min-h-[44px] px-3 py-2 text-base sm:text-xs rounded-xl border border-slate-200"
                        />
                        <button
                          type="button"
                          disabled={submittingReply || replyCooldown > 0}
                          onClick={() => void handleReplyTicket(activeTicket.id)}
                          className="anim-press min-h-[44px] px-4 py-2 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums whitespace-nowrap"
                        >
                          {submittingReply ? 'Sending...' : formatCooldownLabel('Send', replyCooldown)}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 p-8 text-center text-xs text-slate-500 space-y-2">
                    <p>
                      {ticketBoxTab === 'open'
                        ? 'No open support tickets right now.'
                        : ticketBoxTab === 'resolved'
                          ? 'No resolved tickets yet.'
                          : historySearch.trim()
                            ? `No closed tickets matched "${historySearch.trim()}".`
                            : 'No closed tickets in History yet.'}
                    </p>
                    {ticketBoxTab !== 'history' && ticketCounts.history > 0 && (
                      <button
                        type="button"
                        onClick={() => setTicketBoxTab('history')}
                        className="text-xs font-bold text-violet-700 hover:text-violet-800 cursor-pointer"
                      >
                        View {ticketCounts.history} closed ticket{ticketCounts.history === 1 ? '' : 's'} in History →
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* CHILD PANEL */}
          {tab === 'child' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-extrabold text-slate-900">Launch Your White-Label Child Panel</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Run your own independent SMM reseller storefront synced automatically to PulseSMM API nodes.
                </p>
              </div>
              <form onSubmit={(e) => void handleOrderChildPanel(e)} className="grid grid-cols-1 md:grid-cols-3 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
                {cpError && (
                  <div className="md:col-span-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">
                    {cpError}
                  </div>
                )}
                <div>
                  <label htmlFor="cp-domain" className="block text-xs font-bold text-slate-700 mb-1">Domain Name</label>
                  <input
                    id="cp-domain"
                    type="text"
                    maxLength={253}
                    value={cpDomain}
                    onChange={(e) => setCpDomain(e.target.value)}
                    placeholder="mybrandpanel.com"
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 bg-white"
                  />
                </div>
                <div>
                  <label htmlFor="cp-admin" className="block text-xs font-bold text-slate-700 mb-1">Admin Username</label>
                  <input
                    id="cp-admin"
                    type="text"
                    value={cpAdmin}
                    onChange={(e) => setCpAdmin(e.target.value)}
                    placeholder="admin_owner"
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 bg-white"
                  />
                </div>
                <div>
                  <label htmlFor="cp-curr" className="block text-xs font-bold text-slate-700 mb-1">Storefront Currency</label>
                  <select
                    id="cp-curr"
                    value={cpCurrency}
                    onChange={(e) => setCpCurrency(e.target.value as CurrencyCode)}
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 bg-white"
                  >
                    {(Object.keys(CURRENCY_RATES) as CurrencyCode[]).map((c) => (
                      <option key={c} value={c}>{CURRENCY_RATES[c].label}</option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-3 flex flex-col items-end gap-1.5">
                  <button
                    type="submit"
                    disabled={submittingChild || childCooldown > 0}
                    className="anim-press w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
                  >
                    {submittingChild
                      ? 'Deploying...'
                      : formatCooldownLabel(`Deploy Child Panel (${formatCurrency(2100, currency)}/mo)`, childCooldown)}
                  </button>
                  {childCooldown > 0 && (
                    <p className="text-[11px] text-amber-700 tabular-nums">
                      Cooldown active — wait {childCooldown}s before deploying another panel.
                    </p>
                  )}
                </div>
              </form>

              {childPanels.length > 0 && (
                <div className="space-y-2">
                  {childPanels.map((cp) => (
                    <div key={cp.id} className="rounded-xl border border-slate-200 p-4 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-bold text-slate-900 text-sm">{cp.domain}</div>
                        <div className="text-slate-500 mt-0.5">Admin: {cp.adminUsername} · Currency: {cp.currency}</div>
                      </div>
                      <span className="font-bold text-emerald-700">{cp.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* API & ACCOUNT */}
          {tab === 'account' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-extrabold text-slate-900">API Key &amp; Account Settings</h2>
                <p className="text-xs text-slate-500 mt-0.5">Keep your secret API key confidential—it authorizes automated orders from your balance.</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2 text-xs font-bold text-slate-800">
                    <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                    <span>Secret REST API v2 Key</span>
                  </div>
                  <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                    Hidden by default · Limit: 2 rotations / 60s
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <code
                    key={apiKeyVisible ? 'shown' : 'hidden'}
                    data-testid="api-key-display"
                    className="anim-key-reveal flex-1 min-w-[220px] px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 font-mono text-xs text-slate-100 tracking-wide select-all overflow-x-auto"
                  >
                    {apiKeyVisible ? user.apiKey : maskApiKey(user.apiKey)}
                  </code>
                  <button
                    type="button"
                    onClick={() => setApiKeyVisible((prev) => !prev)}
                    aria-pressed={apiKeyVisible}
                    aria-label={apiKeyVisible ? 'Hide API key' : 'Reveal API key'}
                    className="anim-press min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {apiKeyVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    <span>{apiKeyVisible ? 'Hide' : 'Reveal'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyApiKey}
                    className="anim-press min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {apiKeyCopied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{apiKeyCopied ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={rotatingApiKey || apiKeyCooldown > 0}
                    onClick={() => void handleRegenerateApiKey()}
                    className="anim-press min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-violet-600 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed tabular-nums"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${rotatingApiKey ? 'animate-spin' : ''}`} />
                    <span>
                      {rotatingApiKey
                        ? 'Rotating...'
                        : formatCooldownLabel('Regenerate', apiKeyCooldown)}
                    </span>
                  </button>
                </div>

                {apiKeyJustRotated && (
                  <p className="text-[11px] font-semibold text-emerald-700">
                    New key generated and automatically masked. Click Copy to save it or Reveal to inspect it once.
                  </p>
                )}

                {apiKeyCooldown > 0 && (
                  <p className="text-[11px] text-amber-700 tabular-nums">
                    Rate limit active ({apiKeyCooldown}s remaining) — key creation is capped at 2 rotations per minute to protect your integrations.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="text-xs text-slate-500">Full Name</div>
                  <div className="font-bold text-slate-900 mt-0.5">{user.firstName} {user.lastName}</div>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="text-xs text-slate-500">Email Address</div>
                  <div className="font-bold text-slate-900 mt-0.5">{user.email}</div>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="text-xs text-slate-500">WhatsApp</div>
                  <div className="font-bold text-slate-900 font-mono mt-0.5">{user.whatsapp || 'Not added'}</div>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="text-xs text-slate-500">Reseller Tier</div>
                  <div className="font-bold text-violet-700 mt-0.5">{user.tier}</div>
                </div>
              </div>
            </div>
          )}
          </div>
        </section>
      </div>

      {/* Order Details & Tracking Modal */}
      {detailOrder && (() => {
        const progress = calculateOrderProgress({
          quantity: detailOrder.quantity,
          remains: detailOrder.remains,
          status: detailOrder.status,
          dispatchStatus: detailOrder.dispatchStatus,
        });
        const completedQty = progress.completedQuantity;
        const remainingQty = progress.remainingQuantity;
        const pct = progress.progressPercent;
        return (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 lg:backdrop-blur-xs p-0 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="order-detail-title"
            onClick={() => setDetailOrder(null)}
          >
            <div
              className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4 sticky top-0 bg-white">
                <div>
                  <div className="text-xs font-mono font-bold text-violet-700">
                    Order #{detailOrder.id} · {detailOrder.platform}
                  </div>
                  <h3 id="order-detail-title" className="text-base sm:text-lg font-extrabold text-slate-900 mt-0.5">
                    {detailOrder.serviceName}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailOrder(null)}
                  className="h-11 w-11 inline-flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
                  aria-label="Close order details modal"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="p-6 space-y-5 text-xs">
                {/* Progress Bar */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-extrabold text-sm ${
                        detailOrder.status === 'Completed'
                          ? 'text-emerald-700'
                          : detailOrder.status === 'Cancelled' || detailOrder.status === 'Failed'
                            ? 'text-red-700'
                            : detailOrder.status === 'Partial'
                              ? 'text-amber-700'
                              : 'text-violet-700'
                      }`}
                    >
                      {detailOrder.status}
                    </span>
                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                      {pct !== null
                        ? detailOrder.status === 'Completed'
                          ? '100% Provider Completed'
                          : `${pct}% Progress`
                        : 'Awaiting live provider update'}
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        detailOrder.status === 'Completed'
                          ? 'bg-emerald-500'
                          : detailOrder.status === 'Failed' || detailOrder.status === 'Cancelled'
                            ? 'bg-red-500'
                            : 'bg-violet-600'
                      }`}
                      style={{ width: `${pct ?? 0}%` }}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 text-center font-mono">
                    <div className="rounded-lg bg-white border border-slate-200 p-2">
                      <div className="text-[10px] font-sans text-slate-500">Ordered</div>
                      <div className="font-bold text-slate-900 tabular-nums">{detailOrder.quantity.toLocaleString()}</div>
                    </div>
                    <div className="rounded-lg bg-white border border-slate-200 p-2">
                      <div className="text-[10px] font-sans text-slate-500">
                        {detailOrder.status === 'Completed' ? 'Reported Complete' : 'Completed'}
                      </div>
                      <div className="font-bold text-emerald-700 tabular-nums">
                        {completedQty !== null ? completedQty.toLocaleString() : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white border border-slate-200 p-2">
                      <div className="text-[10px] font-sans text-slate-500">Remaining</div>
                      <div className="font-bold text-slate-900 tabular-nums">{remainingQty.toLocaleString()}</div>
                    </div>
                  </div>
                  {detailOrder.status === 'Completed' && (
                    <p className="text-[11px] text-slate-600 pt-1">
                      Upstream marked this order complete. If counts have not updated on Instagram yet, please allow a few minutes or tap Get Help below.
                    </p>
                  )}
                </div>

                {/* Key Info Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl bg-slate-50 p-3">
                    <div className="text-slate-500">Purchase Price</div>
                    <div className="font-mono font-bold text-violet-700 text-sm mt-0.5 tabular-nums">
                      {formatCurrency(detailOrder.chargeInr, currency)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <div className="text-slate-500">Start Count</div>
                    <div className="font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
                      {detailOrder.startCount.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3 col-span-2 sm:col-span-1">
                    <div className="text-slate-500">Placed Date</div>
                    <div className="font-semibold text-slate-900 mt-0.5">
                      {detailOrder.createdAt.slice(0, 16).replace('T', ' ')}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3 col-span-2">
                    <div className="text-slate-500">Target Link</div>
                    <div className="font-mono text-slate-800 break-all mt-0.5">{detailOrder.link}</div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <div className="text-slate-500 flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      <span>Est. Completion</span>
                    </div>
                    {detailOrder.estimatedCompletion ? (
                      <>
                        <div className="font-semibold text-slate-900 mt-0.5">{detailOrder.estimatedCompletion}</div>
                        <div className="text-[10px] text-slate-500 mt-0.5">Estimate, not a guarantee</div>
                      </>
                    ) : (
                      <div className="text-slate-500 mt-0.5">Estimated completion time unavailable.</div>
                    )}
                  </div>
                  {detailOrder.deliveryCurve && (
                    <div className="rounded-xl bg-violet-50 border border-violet-100 p-3 col-span-2 sm:col-span-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-violet-700 font-semibold">Delivery Chart</div>
                        <div className="font-bold text-slate-900 mt-0.5">
                          {getDeliveryCurveProfile(detailOrder.deliveryCurve).label}
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold text-violet-700 tabular-nums">
                        {getDeliveryCurveProfile(detailOrder.deliveryCurve).durationLabel}
                      </span>
                    </div>
                  )}
                </div>

                {/* Live / Completed Order Growth Graph */}
                <OrderGrowthGraph
                  order={detailOrder}
                  points={detailGraphPoints}
                  loading={detailLoading && detailGraphPoints.length === 0}
                />

                {/* Sync / Failure Notice */}
                {(detailOrder.failureReason || detailOrder.lastSyncError || detailOrder.lastSyncedAt) && (
                  <div
                    className={`rounded-xl border px-4 py-3 space-y-1 ${
                      detailOrder.failureReason || detailOrder.lastSyncError
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}
                  >
                    {detailOrder.lastSyncedAt && (
                      <div className="text-[11px] font-semibold">
                        Last status check: {detailOrder.lastSyncedAt.slice(0, 16).replace('T', ' ')}
                      </div>
                    )}
                    {detailOrder.failureReason && (
                      <div className="font-semibold">{detailOrder.failureReason}</div>
                    )}
                    {detailOrder.lastSyncError && (
                      <div className="text-[11px]">{detailOrder.lastSyncError}</div>
                    )}
                  </div>
                )}

                {/* Order Status History Timeline */}
                <div className="space-y-2">
                  <div className="font-bold text-slate-900 text-sm">Order Status History</div>
                  {detailLoading ? (
                    <div className="py-4 text-center text-slate-500 inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                      <span>Loading tracking timeline…</span>
                    </div>
                  ) : detailError ? (
                    <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-red-700">
                      {detailError}
                    </div>
                  ) : detailHistory.length === 0 ? (
                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-slate-500">
                      No status changes logged yet.
                    </div>
                  ) : (
                    <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                      {detailHistory.map((h) => (
                        <div key={h.id} className="px-4 py-2.5 flex items-start justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="font-bold text-slate-900">
                              {h.previousStatus ? `${h.previousStatus} → ${h.nextStatus}` : h.nextStatus}
                            </div>
                            {h.note && <div className="text-slate-600">{h.note}</div>}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 whitespace-nowrap shrink-0">
                            {h.createdAt.slice(0, 16).replace('T', ' ')}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={syncingOrders}
                    onClick={async () => {
                      lastDetailSyncRef.current[detailOrder.id] = Date.now();
                      await syncMyOrders(detailOrder.id);
                      await handleOpenOrderDetails(detailOrder, true);
                    }}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 text-slate-700 font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingOrders ? 'animate-spin' : ''}`} />
                    <span>Refresh Status</span>
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleGetHelpForOrder(detailOrder)}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 text-white font-bold hover:bg-violet-700 cursor-pointer"
                    >
                      <LifeBuoy className="h-3.5 w-3.5" />
                      <span>Create Support Ticket</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailOrder(null)}
                      className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Sign-Out Confirmation Modal */}
      {signOutModalOpen && (
        <div
          className="anim-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 lg:backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="signout-modal-title"
          onClick={() => setSignOutModalOpen(false)}
        >
          <div
            className="anim-modal-enter w-full max-w-sm rounded-3xl bg-white border border-slate-200 shadow-2xl p-6 text-center space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto h-12 w-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center border border-red-100">
              <LogOut className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h2 id="signout-modal-title" className="text-lg font-extrabold text-slate-900">
                Sign out of PulseSMM?
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Are you sure you want to sign out of <strong className="text-slate-900">{user.username}</strong>? You can sign back in anytime.
              </p>
            </div>
            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setSignOutModalOpen(false)}
                className="anim-press min-h-[44px] flex-1 px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-bold hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setSignOutModalOpen(false);
                  void logout();
                }}
                className="anim-press min-h-[44px] flex-1 px-4 py-2.5 rounded-xl bg-red-600 text-white text-sm font-bold hover:bg-red-700 cursor-pointer"
              >
                Yes, Sign Out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
