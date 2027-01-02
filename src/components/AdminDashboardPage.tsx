import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCopy,
  Clock,
  CreditCard,
  Database,
  DollarSign,
  ExternalLink,
  FileText,
  FlaskConical,
  History,
  Inbox,
  Layers,
  ListOrdered,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import {
  auth,
  clearGmailAccessToken,
  connectGmailSendPermission,
  getCachedGmailAccessToken,
  getCachedGmailEmail,
} from '../lib/firebase';
import { usePanel } from '../context/PanelContext';
import {
  ADMIN_PERMISSION_GROUPS,
  ADMIN_PERMISSION_LIST,
  ADMIN_ROLE_PRESETS,
  ALL_STAFF_PERMISSIONS,
  canAccessAdminTab,
  getAllowedTabsForAdmin,
  getPermissionShortLabel,
  hasAdminPermission,
  resolveEffectivePermissions,
  type AdminPermission,
} from '../utils/adminPermissions';
import { GoogleSignInButton } from './GoogleSignInButton';
import type {
  AdminAuditLog,
  AdminCustomerSummary,
  AdminOrderLookupResult,
  AdminPaymentLedgerRow,
  AdminPaymentSessionRow,
  AdminStaffMember,
  BusinessExpenseCategory,
  BusinessExpenseRecord,
  ContactInquiry,
  GatewayHealthDiagnostics,
  ManualAdjustmentRecord,
  OrderBatchRecord,
  OrderDispatchStatus,
  OrderStatus,
  OrderStatusHistoryItem,
  PaymentTelemetrySummary,
  PlatformKey,
  ProviderCurrency,
  ServiceKind,
  SmmOrder,
  SmmService,
  SupportTicket,
} from '../types/smm';
import { createSeededRng, getDeliveryCurveProfile, planOrderBatches } from '../utils/batchPlanner';
import {
  countTicketsByBucket,
  filterTicketsByBucket,
  type TicketTabBucket,
} from '../utils/panelLogic';

type AdminTab =
  | 'overview'
  | 'orders'
  | 'customers'
  | 'payments'
  | 'tickets'
  | 'catalog'
  | 'staff';

interface AdminOverviewData {
  stats: {
    totalUsers: number;
    totalWalletLiabilityInr: number;
    totalDepositsInr: number;
    totalOrderSpendingInr: number;
    totalOrders: number;
    pendingOrders: number;
    failedOrders: number;
    totalRevenueInr: number;
    totalProviderCostInr: number;
    grossMarginInr: number;
    promoBonusesInr: number;
    manualAdjustmentCreditsInr: number;
    manualAdjustmentDebitsInr: number;
    manualAdjustmentsNetInr: number;
    gatewayFeesInr: number;
    providerTopupsInr: number;
    otherExpensesInr: number;
    netProfitInr: number;
    openTickets: number;
    newInquiries: number;
    unpaidQrSessions?: number;
    schemaWarning?: string;
  };
  providerConfigured: boolean;
  providerBalance: { balance: number; currency: string } | null;
  providerError: string | null;
  famgatewayConfigured: boolean;
  databaseConfigured: boolean;
  cronConfigured?: boolean;
  fxRates?: { USD: number; EUR: number };
  canonicalAppUrl: string;
  ownerEmail: string;
  role: 'owner' | 'staff';
}

function generateIdempotencyKey(prefix = 'adj'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

interface UpstreamProviderService {
  service: number;
  name: string;
  type: string;
  category: string;
  rate: number;
  min: number;
  max: number;
  refill: boolean;
  cancel: boolean;
}

export type AdminTabGroup = 'analytics' | 'operations' | 'finance' | 'support' | 'admin';

export interface AdminTabItem {
  id: AdminTab;
  label: string;
  shortLabel?: string;
  icon: React.FC<{ className?: string }>;
  group: AdminTabGroup;
  description: string;
}

const ADMIN_TAB_GROUPS: { key: AdminTabGroup; title: string }[] = [
  { key: 'analytics', title: 'Analytics' },
  { key: 'operations', title: 'Fulfillment & Services' },
  { key: 'finance', title: 'Financials & Ledger' },
  { key: 'support', title: 'Customer Support' },
  { key: 'admin', title: 'Access & Governance' },
];

const ADMIN_TABS: AdminTabItem[] = [
  { id: 'overview', label: 'Overview & KPIs', shortLabel: 'Overview', icon: BarChart3, group: 'analytics', description: 'Real-time profit metrics, deposits, and system health' },
  { id: 'orders', label: 'Orders & Sync', shortLabel: 'Orders', icon: ListOrdered, group: 'operations', description: 'Provider order routing, status sync, and retries' },
  { id: 'catalog', label: 'Catalog & Provider', shortLabel: 'Catalog', icon: Layers, group: 'operations', description: 'Service rates, markups, and batch test suite' },
  { id: 'payments', label: 'Payments & Ledger', shortLabel: 'Payments', icon: Wallet, group: 'finance', description: 'UPI QR sessions, reconciliation, and audit ledger' },
  { id: 'tickets', label: 'Tickets & Inquiries', shortLabel: 'Support', icon: MessageSquare, group: 'support', description: 'Customer tickets, inquiries, and staff resolution' },
  { id: 'customers', label: 'Customers & Wallets', shortLabel: 'Customers', icon: Users, group: 'admin', description: 'User accounts, balances, and manual adjustments' },
  { id: 'staff', label: 'Staff & Audit Logs', shortLabel: 'Staff & Audit', icon: ShieldCheck, group: 'admin', description: 'Team access, role governance, and security audit' },
];

const PLATFORM_OPTIONS: Exclude<PlatformKey, 'All'>[] = [
  'Instagram',
  'Telegram',
  'Facebook',
  'TikTok',
  'Twitter / X',
  'LinkedIn',
  'Spotify',
  'WhatsApp',
  'Snapchat',
  'Discord',
  'Reddit',
  'Pinterest',
  'Other',
];

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function orderStatusStyle(status: OrderStatus): string {
  switch (status) {
    case 'Completed':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'In Progress':
    case 'Processing':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'Partial':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'Cancelled':
    case 'Failed':
      return 'bg-red-50 text-red-700 border-red-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export const AdminDashboardPage: React.FC = () => {
  const { user, authReady, authLoading, isAdmin, adminRole, loginWithGoogle, navigate, refreshCatalog, toast } =
    usePanel();

  const [tab, setTab] = useState<AdminTab>('overview');
  const [sessionState, setSessionState] = useState<'checking' | 'authorized' | 'forbidden' | 'unauth'>('checking');
  const [sessionEmail, setSessionEmail] = useState('');
  const [sessionOtpEmail, setSessionOtpEmail] = useState('');
  const [sessionRole, setSessionRole] = useState<'owner' | 'staff'>('staff');
  const [sessionPermissions, setSessionPermissions] = useState<AdminPermission[]>(ALL_STAFF_PERMISSIONS);
  const [ownerEmail, setOwnerEmail] = useState('');
  const [googleError, setGoogleError] = useState('');
  const [gmailConnectedEmail, setGmailConnectedEmail] = useState<string | null>(() => getCachedGmailEmail());
  const [connectingGmail, setConnectingGmail] = useState(false);

  // Data states
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [orders, setOrders] = useState<SmmOrder[]>([]);
  const [providerConfigured, setProviderConfigured] = useState(false);
  const [customers, setCustomers] = useState<AdminCustomerSummary[]>([]);
  const [sessions, setSessions] = useState<AdminPaymentSessionRow[]>([]);
  const [ledger, setLedger] = useState<AdminPaymentLedgerRow[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [inquiries, setInquiries] = useState<ContactInquiry[]>([]);
  const [catalog, setCatalog] = useState<SmmService[]>([]);
  const [staff, setStaff] = useState<AdminStaffMember[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);
  const [expenses, setExpenses] = useState<BusinessExpenseRecord[]>([]);
  const [manualAdjustments, setManualAdjustments] = useState<ManualAdjustmentRecord[]>([]);
  const [fxRates, setFxRates] = useState<{ USD: number; EUR: number }>({ USD: 84, EUR: 91 });
  const [loadingTab, setLoadingTab] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Batch Test All Active Services
  const [batchTestLink, setBatchTestLink] = useState('https://www.instagram.com/reel/abc/');
  const [batchTesting, setBatchTesting] = useState(false);
  const [batchTestResult, setBatchTestResult] = useState<{
    link: string;
    totalTested: number;
    successCount: number;
    failCount: number;
    totalTestCostInr: number;
    results: Array<{
      serviceId: number;
      name: string;
      providerServiceId: number | null;
      minQty: number;
      customerRatePer1kInr: number;
      testCostInr: number;
      ok: boolean;
      providerOrderId?: string;
      error?: string;
    }>;
  } | null>(null);
  const [batchTestModalOpen, setBatchTestModalOpen] = useState(false);

  const handleRunBatchTest = async () => {
    if (!batchTestLink.trim()) {
      toast('Please enter a valid Instagram or target link for testing.', 'error');
      return;
    }
    setBatchTesting(true);
    try {
      const res = await adminFetch<any>('catalog', {
        method: 'POST',
        body: JSON.stringify({ action: 'test_all_services', link: batchTestLink }),
      });
      setBatchTestResult(res);
      setBatchTestModalOpen(true);
      toast(`Batch test complete: ${res.successCount} succeeded, ${res.failCount} failed.`, res.failCount === 0 ? 'success' : 'error');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to run batch service test.', 'error');
    } finally {
      setBatchTesting(false);
    }
  };

  // Business Expense Form
  const [expCategory, setExpCategory] = useState<BusinessExpenseCategory>('gateway_fee');
  const [expAmount, setExpAmount] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expRef, setExpRef] = useState('');
  const [savingExpense, setSavingExpense] = useState(false);

  // Orders controls
  const [orderQuery, setOrderQuery] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState<'All' | OrderStatus>('All');
  const [syncingBatch, setSyncingBatch] = useState(false);
  const [actingOrderId, setActingOrderId] = useState<number | null>(null);
  const [editingOrder, setEditingOrder] = useState<SmmOrder | null>(null);
  const [editStatus, setEditStatus] = useState<OrderStatus>('Pending');
  const [editDispatchStatus, setEditDispatchStatus] = useState<OrderDispatchStatus>('pending_dispatch');
  const [editProviderOrderId, setEditProviderOrderId] = useState('');
  const [editProviderCostInr, setEditProviderCostInr] = useState('0');
  const [editFailureReason, setEditFailureReason] = useState('');
  const [savingOrderEdit, setSavingOrderEdit] = useState(false);
  const [historyOrder, setHistoryOrder] = useState<SmmOrder | null>(null);
  const [historyItems, setHistoryItems] = useState<OrderStatusHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [processingBatches, setProcessingBatches] = useState(false);
  const [batchModalOrder, setBatchModalOrder] = useState<SmmOrder | null>(null);
  const [orderBatches, setOrderBatches] = useState<OrderBatchRecord[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [batchActionId, setBatchActionId] = useState<number | 'cancel_all' | null>(null);

  // Customers adjustment
  const [customerQuery, setCustomerQuery] = useState('');
  const [adjustUid, setAdjustUid] = useState('');
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustOrderId, setAdjustOrderId] = useState('');
  const [adjustTicketId, setAdjustTicketId] = useState('');
  const [adjustIdempotencyKey, setAdjustIdempotencyKey] = useState(() => generateIdempotencyKey('cust'));
  const [adjustConfirmed, setAdjustConfirmed] = useState(false);
  const [adjustingWallet, setAdjustingWallet] = useState(false);
  const [confirmFundsModal, setConfirmFundsModal] = useState<{
    uid: string;
    email: string | null;
    currentBalanceInr: number | null;
    amountInr: number;
    reason: string;
    orderId: number | null;
    ticketId: number | null;
    idempotencyKey: string;
    doubleChecked: boolean;
  } | null>(null);

  // Reusable OTP confirmation modal (required for adding funds & verifying payments)
  const [otpModal, setOtpModal] = useState<{
    purpose: 'add_funds' | 'refund_order' | 'verify_payment' | 'verify_all_payments';
    title: string;
    summary: string;
    requestBody: Record<string, unknown>;
    challengeId: string;
    maskedEmail: string;
    delivery: 'gmail' | 'email' | 'preview';
    previewOtp?: string;
    code: string;
    expiresAtMs: number;
    cooldownUntilMs: number;
    sending: boolean;
    submitting: boolean;
    error: string;
    execute: (otpChallengeId: string, otpCode: string) => Promise<void>;
  } | null>(null);
  const [otpNowMs, setOtpNowMs] = useState(() => Date.now());

  // Inline Manual Adjustment Modal (from Orders, Tickets, or QR Sessions)
  const [adjModal, setAdjModal] = useState<{
    uid: string;
    orderId?: number;
    ticketId?: number;
    sessionId?: string;
    amount: string;
    reason: string;
    idempotencyKey: string;
    confirmed: boolean;
    step: 'form' | 'confirm';
    submitting: boolean;
  } | null>(null);

  // Payments subtab & reconciliation
  const [loadError, setLoadError] = useState<string>('');
  const [paymentSubTab, setPaymentSubTab] = useState<'ledger' | 'sessions'>('ledger');
  const [paymentQuery, setPaymentQuery] = useState('');
  const [recheckingSessionId, setRecheckingSessionId] = useState<string | null>(null);
  const [recheckingAllPayments, setRecheckingAllPayments] = useState(false);
  const [cancellingSessionId, setCancellingSessionId] = useState<string | null>(null);
  const [cancelModalSession, setCancelModalSession] = useState<AdminPaymentSessionRow | null>(null);
  const [lastPaymentDiag, setLastPaymentDiag] = useState<{
    sessionId: string;
    outcome: string;
    gatewayStatus: string;
    message: string;
  } | null>(null);
  const [paymentTelemetry, setPaymentTelemetry] = useState<PaymentTelemetrySummary | null>(null);
  const [canonicalWebhookUrl, setCanonicalWebhookUrl] = useState<string>('');
  const [famgatewayConfiguredFlag, setFamgatewayConfiguredFlag] = useState<boolean | null>(null);
  const [diagnostics, setDiagnostics] = useState<GatewayHealthDiagnostics | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string>('');
  const [runningHealthTest, setRunningHealthTest] = useState(false);
  const [lookupOrderId, setLookupOrderId] = useState('');
  const [lookupResult, setLookupResult] = useState<AdminOrderLookupResult | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [lookingUpOrder, setLookingUpOrder] = useState(false);

  // Tickets & Inquiries
  const [supportSubTab, setSupportSubTab] = useState<'tickets' | 'inquiries'>('tickets');
  const [adminTicketBucket, setAdminTicketBucket] = useState<TicketTabBucket>('open');
  const [adminTicketHistorySearch, setAdminTicketHistorySearch] = useState('');
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [ticketDetails, setTicketDetails] = useState<{
    wallet: { uid: string; balanceInr: number; spentInr: number; totalDepositedInr: number; totalOrders: number };
    linkedOrder: SmmOrder | null;
    orderHistory: OrderStatusHistoryItem[];
  } | null>(null);
  const [loadingTicketDetails, setLoadingTicketDetails] = useState(false);
  const [ticketReplyText, setTicketReplyText] = useState('');
  const [ticketReplyStatus, setTicketReplyStatus] = useState<SupportTicket['status']>('Under Review');
  const [sendingReply, setSendingReply] = useState(false);
  const [closingAdminTicketId, setClosingAdminTicketId] = useState<number | null>(null);
  const [deletingAdminTicketId, setDeletingAdminTicketId] = useState<number | null>(null);
  const [ticketInternalNote, setTicketInternalNote] = useState('');
  const [savingInternalNote, setSavingInternalNote] = useState(false);
  const [inquiryNotes, setInquiryNotes] = useState<Record<number, string>>({});
  const [inquiryStatuses, setInquiryStatuses] = useState<Record<number, ContactInquiry['status']>>({});
  const [savingInquiryId, setSavingInquiryId] = useState<number | null>(null);

  // Catalog & Provider
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'active' | 'legacy'>('all');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogFormOpen, setCatalogFormOpen] = useState(false);
  const [catalogFormMode, setCatalogFormMode] = useState<'add' | 'edit'>('add');
  const [matchPlanIdToProvider, setMatchPlanIdToProvider] = useState(true);
  const [catServiceId, setCatServiceId] = useState('9002');
  const [catProviderId, setCatProviderId] = useState('');
  const [catProviderName, setCatProviderName] = useState('upstream');
  const [catProviderCurrency, setCatProviderCurrency] = useState<ProviderCurrency>('USD');
  const [catPlatform, setCatPlatform] = useState<Exclude<PlatformKey, 'All'>>('Instagram');
  const [catCategory, setCatCategory] = useState('Instagram Comments & Engagement');
  const [catName, setCatName] = useState('');
  const [catType, setCatType] = useState<'Default' | 'Custom Comments' | 'Drip-feed'>('Default');
  const [catKind, setCatKind] = useState<ServiceKind>('ad_campaign');
  const [catProviderRate, setCatProviderRate] = useState('120');
  const [catMarkup, setCatMarkup] = useState('35');
  const [catCustomerRate, setCatCustomerRate] = useState('162');
  const [catMin, setCatMin] = useState('100');
  const [catMax, setCatMax] = useState('100000');
  const [catStartTime, setCatStartTime] = useState('0 - 2 hours');
  const [catSpeed, setCatSpeed] = useState('Automated');
  const [catAvgTime, setCatAvgTime] = useState('1 - 6 hours');
  const [catRefill, setCatRefill] = useState(false);
  const [catRefillLabel, setCatRefillLabel] = useState('Guaranteed Delivery');
  const [catCancel, setCatCancel] = useState(false);
  const [catDescription, setCatDescription] = useState('');
  const [catActive, setCatActive] = useState(true);
  const [catAutoBatchEnabled, setCatAutoBatchEnabled] = useState(false);
  const [catBatchSize, setCatBatchSize] = useState('200');
  const [catBatchInterval, setCatBatchInterval] = useState('15');
  const [catBatchJitter, setCatBatchJitter] = useState('15');
  const [catBatchMinQuantity, setCatBatchMinQuantity] = useState('');
  const [savingService, setSavingService] = useState(false);
  const [togglingServiceId, setTogglingServiceId] = useState<number | null>(null);
  const [inlineEditId, setInlineEditId] = useState<number | null>(null);
  const [inlineProviderId, setInlineProviderId] = useState('');
  const [inlineProviderRate, setInlineProviderRate] = useState('');
  const [inlineCustomerRate, setInlineCustomerRate] = useState('');
  const [inlineMarkup, setInlineMarkup] = useState('');
  const [savingInlineId, setSavingInlineId] = useState<number | null>(null);

  const [upstreamServices, setUpstreamServices] = useState<UpstreamProviderService[]>([]);
  const [loadingUpstream, setLoadingUpstream] = useState(false);
  const [upstreamQuery, setUpstreamQuery] = useState('');
  const [upstreamError, setUpstreamError] = useState('');

  // Staff
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffOtpEmail, setNewStaffOtpEmail] = useState('');
  const [newStaffPermissions, setNewStaffPermissions] = useState<AdminPermission[]>(['tickets']);
  const [editingStaffEmail, setEditingStaffEmail] = useState<string | null>(null);
  const [savingStaff, setSavingStaff] = useState(false);

  const adminFetch = useCallback(async <T,>(route: string, options?: RequestInit): Promise<T> => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      throw new Error('Sign in required.');
    }
    const token = await fbUser.getIdToken();
    const res = await fetch(`/api/admin?route=${encodeURIComponent(route)}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options?.headers ?? {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const payload = json as {
        error?: string;
        gmailReconnectRequired?: boolean;
        gmailConnectRequired?: boolean;
      };
      const err = new Error(payload.error || `Request failed (${res.status}).`) as Error & {
        status?: number;
        gmailReconnectRequired?: boolean;
        gmailConnectRequired?: boolean;
      };
      err.status = res.status;
      if (payload.gmailReconnectRequired) err.gmailReconnectRequired = true;
      if (payload.gmailConnectRequired) err.gmailConnectRequired = true;
      throw err;
    }
    return json as T;
  }, []);

  const verifyServerSession = useCallback(async () => {
    if (!authReady) return;
    if (!user || !auth.currentUser) {
      setSessionState('unauth');
      return;
    }
    setSessionState('checking');
    try {
      const data = await adminFetch<{
        isAdmin: boolean;
        role: 'owner' | 'staff';
        email: string;
        otpEmail?: string;
        permissions?: AdminPermission[];
        ownerEmail: string;
      }>('session');
      if (data.isAdmin) {
        const resolvedPerms = resolveEffectivePermissions(data.role, data.permissions);
        setSessionState('authorized');
        setSessionEmail(data.email);
        setSessionOtpEmail(data.otpEmail || data.email);
        setSessionRole(data.role);
        setSessionPermissions(resolvedPerms);
        setOwnerEmail(data.ownerEmail);
        const allowedTabs = getAllowedTabsForAdmin({ role: data.role, permissions: resolvedPerms });
        setTab((prev) => (allowedTabs.includes(prev) ? prev : allowedTabs[0] ?? 'tickets'));
      } else {
        setSessionState('forbidden');
      }
    } catch {
      setSessionState('forbidden');
    }
  }, [adminFetch, authReady, user]);

  useEffect(() => {
    verifyServerSession();
  }, [verifyServerSession]);

  const loadTabData = useCallback(
    async (targetTab: AdminTab) => {
      if (sessionState !== 'authorized') return;
      if (!canAccessAdminTab({ role: sessionRole, permissions: sessionPermissions }, targetTab)) {
        return;
      }
      setLoadingTab(true);
      setLoadError('');
      try {
        if (targetTab === 'overview') {
          const [data, expData] = await Promise.all([
            adminFetch<AdminOverviewData>('overview'),
            adminFetch<{ expenses: BusinessExpenseRecord[] }>('expenses'),
          ]);
          setOverview(data);
          setProviderConfigured(data.providerConfigured);
          if (data.fxRates) setFxRates(data.fxRates);
          setExpenses(expData.expenses ?? []);
        } else if (targetTab === 'orders') {
          const data = await adminFetch<{ orders: SmmOrder[]; providerConfigured: boolean }>('orders');
          setOrders(data.orders);
          setProviderConfigured(data.providerConfigured);
        } else if (targetTab === 'customers') {
          const [data, adjData] = await Promise.all([
            adminFetch<{ customers: AdminCustomerSummary[] }>('customers'),
            adminFetch<{ adjustments: ManualAdjustmentRecord[] }>('manual-adjustments'),
          ]);
          setCustomers(data.customers);
          setManualAdjustments(adjData.adjustments ?? []);
        } else if (targetTab === 'payments') {
          const data = await adminFetch<{
            sessions: AdminPaymentSessionRow[];
            ledger: AdminPaymentLedgerRow[];
            telemetry?: PaymentTelemetrySummary;
            famgatewayConfigured?: boolean;
            canonicalWebhookUrl?: string;
          }>('payments');
          setSessions(data.sessions);
          setLedger(data.ledger);
          if (data.telemetry) setPaymentTelemetry(data.telemetry);
          if (typeof data.famgatewayConfigured === 'boolean') {
            setFamgatewayConfiguredFlag(data.famgatewayConfigured);
          }
          if (data.canonicalWebhookUrl) {
            setCanonicalWebhookUrl(data.canonicalWebhookUrl);
          }
          if (
            data.ledger.length === 0 &&
            data.sessions.some((s) => s.status !== 'paid' && s.status !== 'cancelled')
          ) {
            setPaymentSubTab('sessions');
          }
        } else if (targetTab === 'tickets') {
          const [tData, iData] = await Promise.all([
            adminFetch<{ tickets: Array<SupportTicket & { uid?: string }> }>('tickets'),
            adminFetch<{ inquiries: ContactInquiry[] }>('inquiries'),
          ]);
          setTickets(tData.tickets);
          setInquiries(iData.inquiries);
          setSelectedTicketId((prev) => prev ?? tData.tickets[0]?.id ?? null);
          const noteMap: Record<number, string> = {};
          const statusMap: Record<number, ContactInquiry['status']> = {};
          for (const inq of iData.inquiries) {
            noteMap[inq.id] = inq.adminNote ?? '';
            statusMap[inq.id] = inq.status;
          }
          setInquiryNotes(noteMap);
          setInquiryStatuses(statusMap);
        } else if (targetTab === 'catalog') {
          const data = await adminFetch<{ services: SmmService[]; fxRates?: { USD: number; EUR: number } }>('catalog');
          setCatalog(data.services);
          if (data.fxRates) setFxRates(data.fxRates);
        } else if (targetTab === 'staff') {
          const [sData, lData] = await Promise.all([
            adminFetch<{ staff: AdminStaffMember[]; ownerEmail: string }>('staff'),
            adminFetch<{ logs: AdminAuditLog[] }>('audit-logs'),
          ]);
          setStaff(sData.staff);
          setOwnerEmail(sData.ownerEmail);
          setAuditLogs(lData.logs);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load admin data.';
        setLoadError(msg);
        toast(msg, 'error');
      } finally {
        setLoadingTab(false);
      }
    },
    [adminFetch, sessionPermissions, sessionRole, sessionState, toast]
  );

  useEffect(() => {
    if (sessionState === 'authorized') {
      loadTabData(tab);
    }
  }, [loadTabData, sessionState, tab]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast('Copied to clipboard.', 'success');
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast('Copy failed.', 'error');
    }
  };

  // Filtered Orders
  const filteredOrders = useMemo(() => {
    const q = orderQuery.trim().toLowerCase();
    return orders.filter((o) => {
      if (orderStatusFilter !== 'All' && o.status !== orderStatusFilter) return false;
      if (!q) return true;
      return `${o.id} ${o.customerEmail ?? ''} ${o.uid ?? ''} ${o.serviceName} ${o.providerOrderId ?? ''} ${o.link}`.toLowerCase().includes(q);
    });
  }, [orders, orderQuery, orderStatusFilter]);

  // Filtered Customers
  const filteredCustomers = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter((c) => `${c.uid} ${c.email ?? ''}`.toLowerCase().includes(q));
  }, [customers, customerQuery]);

  // Filtered Payments & Sessions
  const unpaidSessionsCount = useMemo(
    () => sessions.filter((s) => s.status !== 'paid' && s.status !== 'cancelled').length,
    [sessions]
  );

  const filteredLedger = useMemo(() => {
    const q = paymentQuery.trim().toLowerCase();
    if (!q) return ledger;
    return ledger.filter((row) =>
      `${row.transactionId} ${row.transactionReference} ${row.gatewayOrderId} ${row.sessionId} ${row.uid} ${row.verifiedAmountInr}`
        .toLowerCase()
        .includes(q)
    );
  }, [ledger, paymentQuery]);

  const filteredSessions = useMemo(() => {
    const q = paymentQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) =>
      `${s.sessionId} ${s.externalOrderId ?? ''} ${s.paymentRef ?? ''} ${s.email} ${s.uid} ${s.status} ${s.amountInr} ${s.payableAmountInr ?? ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [sessions, paymentQuery]);

  // Filtered Catalog
  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return catalog.filter((s) => {
      if (catalogFilter === 'active' && !(Boolean(s.isActive) && s.serviceKind !== 'legacy_restricted')) {
        return false;
      }
      if (catalogFilter === 'legacy' && !(s.serviceKind === 'legacy_restricted' || !s.isActive)) {
        return false;
      }
      if (!q) return true;
      return `${s.id} ${s.providerServiceId ?? ''} ${s.name} ${s.platform} ${s.category}`
        .toLowerCase()
        .includes(q);
    });
  }, [catalog, catalogFilter, catalogSearch]);

  // Filtered Upstream provider services
  const filteredUpstream = useMemo(() => {
    const q = upstreamQuery.trim().toLowerCase();
    if (!q) return upstreamServices.slice(0, 60);
    return upstreamServices
      .filter((s) => `${s.service} ${s.name} ${s.category}`.toLowerCase().includes(q))
      .slice(0, 60);
  }, [upstreamServices, upstreamQuery]);

  const adminTicketCounts = useMemo(() => countTicketsByBucket(tickets), [tickets]);
  const visibleAdminTickets = useMemo(() => {
    const inBucket = filterTicketsByBucket(tickets as Array<SupportTicket & { uid?: string }>, adminTicketBucket);
    const q = adminTicketHistorySearch.trim().toLowerCase().replace(/^#/, '');
    if (!q || adminTicketBucket !== 'history') return inBucket;
    return inBucket.filter(
      (t) =>
        String(t.id).includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        (t.orderId || '').toLowerCase().includes(q)
    );
  }, [tickets, adminTicketBucket, adminTicketHistorySearch]);

  const selectedTicket = useMemo(
    () =>
      visibleAdminTickets.find((t) => t.id === selectedTicketId) ??
      visibleAdminTickets[0] ??
      null,
    [selectedTicketId, visibleAdminTickets]
  );

  // Load linked order & customer wallet context whenever admin selects a ticket
  useEffect(() => {
    if (sessionState !== 'authorized' || tab !== 'tickets' || !selectedTicket) {
      setTicketDetails(null);
      return;
    }
    let active = true;
    setLoadingTicketDetails(true);
    adminFetch<{
      ticket: SupportTicket & { uid?: string };
      wallet: { uid: string; balanceInr: number; spentInr: number; totalDepositedInr: number; totalOrders: number };
      linkedOrder: SmmOrder | null;
      orderHistory: OrderStatusHistoryItem[];
    }>('tickets', {
      method: 'POST',
      body: JSON.stringify({ action: 'details', ticketId: selectedTicket.id }),
    })
      .then((res) => {
        if (!active) return;
        setTicketDetails({
          wallet: res.wallet,
          linkedOrder: res.linkedOrder,
          orderHistory: res.orderHistory ?? [],
        });
        setTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? res.ticket : t)));
        setTicketReplyStatus(res.ticket.status === 'Open' ? 'Answered' : res.ticket.status);
      })
      .catch(() => {
        if (active) setTicketDetails(null);
      })
      .finally(() => {
        if (active) setLoadingTicketDetails(false);
      });
    return () => {
      active = false;
    };
  }, [adminFetch, selectedTicket?.id, sessionState, tab]);

  // Business Expense Handler
  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(expAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast('Enter a valid positive INR expense amount.', 'error');
      return;
    }
    if (expDesc.trim().length < 3) {
      toast('Enter a description (at least 3 characters).', 'error');
      return;
    }
    setSavingExpense(true);
    try {
      const res = await adminFetch<{ expense: BusinessExpenseRecord }>('expenses', {
        method: 'POST',
        body: JSON.stringify({
          category: expCategory,
          amountInr: amt,
          description: expDesc.trim(),
          referenceId: expRef.trim() || null,
        }),
      });
      setExpenses((prev) => [res.expense, ...prev]);
      setExpAmount('');
      setExpDesc('');
      setExpRef('');
      toast('Expense recorded. Refreshing financial metrics…', 'success');
      await loadTabData('overview');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to record expense.', 'error');
    } finally {
      setSavingExpense(false);
    }
  };

  // Order Actions
  const handleSyncOrders = async (orderId?: number) => {
    if (orderId) setActingOrderId(orderId);
    else setSyncingBatch(true);
    try {
      const data = await adminFetch<{ syncedCount: number; statusChangedCount: number; orders: SmmOrder[] }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'sync_provider', orderId }),
      });
      setOrders(data.orders);
      toast(
        data.syncedCount > 0
          ? `Synced ${data.syncedCount} order(s)${data.statusChangedCount > 0 ? ` (${data.statusChangedCount} status change(s))` : ''}.`
          : 'No open provider-linked orders needed updates.',
        'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Provider sync failed.', 'error');
    } finally {
      setSyncingBatch(false);
      setActingOrderId(null);
    }
  };

  const handleOpenOrderHistory = async (order: SmmOrder) => {
    setHistoryOrder(order);
    setHistoryItems([]);
    setLoadingHistory(true);
    try {
      const res = await adminFetch<{ history: OrderStatusHistoryItem[] }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'history', orderId: order.id }),
      });
      setHistoryItems(res.history ?? []);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not load order history.', 'error');
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleProcessDueBatches = async () => {
    setProcessingBatches(true);
    try {
      const data = await adminFetch<{
        dispatchedCount: number;
        retriedCount: number;
        failedCount: number;
        syncedBatches: number;
        orders: SmmOrder[];
      }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'process_due_batches' }),
      });
      setOrders(data.orders);
      if (batchModalOrder) {
        const refreshedOrder = data.orders.find((o) => o.id === batchModalOrder.id);
        if (refreshedOrder) setBatchModalOrder(refreshedOrder);
        const listRes = await adminFetch<{ batches: OrderBatchRecord[] }>('orders', {
          method: 'POST',
          body: JSON.stringify({ action: 'list_batches', orderId: batchModalOrder.id }),
        });
        setOrderBatches(listRes.batches ?? []);
      }
      const totalChanges = data.dispatchedCount + data.retriedCount + data.failedCount + data.syncedBatches;
      toast(
        totalChanges > 0
          ? `Batches processed: ${data.dispatchedCount} sent, ${data.retriedCount} retrying, ${data.failedCount} failed, ${data.syncedBatches} synced.`
          : 'No scheduled batches are due yet.',
        data.failedCount > 0 ? 'error' : 'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not process due batches.', 'error');
    } finally {
      setProcessingBatches(false);
    }
  };

  const handleOpenOrderBatches = async (order: SmmOrder) => {
    setBatchModalOrder(order);
    setOrderBatches([]);
    setLoadingBatches(true);
    try {
      const res = await adminFetch<{ batches: OrderBatchRecord[] }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'list_batches', orderId: order.id }),
      });
      setOrderBatches(res.batches ?? []);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not load batch schedule.', 'error');
    } finally {
      setLoadingBatches(false);
    }
  };

  const handleDispatchBatchNow = async (orderId: number, batchId: number) => {
    setBatchActionId(batchId);
    try {
      const res = await adminFetch<{
        dispatchedCount: number;
        retriedCount: number;
        failedCount: number;
        batches: OrderBatchRecord[];
        orders: SmmOrder[];
      }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'dispatch_batch_now', orderId, batchId }),
      });
      setOrderBatches(res.batches ?? []);
      setOrders(res.orders);
      const updatedOrder = res.orders.find((o) => o.id === orderId);
      if (updatedOrder) setBatchModalOrder(updatedOrder);
      if (res.dispatchedCount > 0) {
        toast('Batch dispatched to upstream provider.', 'success');
      } else if (res.retriedCount > 0) {
        toast('Temporary dispatch error — batch scheduled for retry.', 'error');
      } else {
        toast('Batch dispatch failed. Check error details.', 'error');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to dispatch batch.', 'error');
    } finally {
      setBatchActionId(null);
    }
  };

  const handleCancelScheduledBatches = async (orderId: number) => {
    setBatchActionId('cancel_all');
    try {
      const res = await adminFetch<{
        cancelledCount: number;
        batches: OrderBatchRecord[];
        orders: SmmOrder[];
      }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'cancel_scheduled_batches', orderId }),
      });
      setOrderBatches(res.batches ?? []);
      setOrders(res.orders);
      const updatedOrder = res.orders.find((o) => o.id === orderId);
      if (updatedOrder) setBatchModalOrder(updatedOrder);
      toast(
        res.cancelledCount > 0
          ? `Cancelled ${res.cancelledCount} scheduled batch(es).`
          : 'No scheduled batches remained to cancel.',
        'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to cancel remaining batches.', 'error');
    } finally {
      setBatchActionId(null);
    }
  };

  const handleRetryDispatch = async (orderId: number) => {
    setActingOrderId(orderId);
    try {
      const data = await adminFetch<{ order: SmmOrder }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'retry_dispatch', orderId }),
      });
      setOrders((prev) => prev.map((o) => (o.id === orderId ? data.order : o)));
      toast(`Order #${orderId} dispatched to provider (#${data.order.providerOrderId}).`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Retry dispatch failed.', 'error');
    } finally {
      setActingOrderId(null);
    }
  };

  const openEditOrderModal = (order: SmmOrder) => {
    setEditingOrder(order);
    setEditStatus(order.status);
    setEditDispatchStatus(order.dispatchStatus ?? 'pending_dispatch');
    setEditProviderOrderId(order.providerOrderId ?? '');
    setEditProviderCostInr(String(order.providerCostInr ?? 0));
    setEditFailureReason(order.failureReason ?? '');
  };

  const handleSaveOrderEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrder) return;
    setSavingOrderEdit(true);
    try {
      const res = await adminFetch<{ order: SmmOrder }>('orders', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_status',
          orderId: editingOrder.id,
          status: editStatus,
          dispatchStatus: editDispatchStatus,
          providerOrderId: editProviderOrderId.trim() ? editProviderOrderId.trim() : null,
          providerCostInr: Number(editProviderCostInr) || 0,
          failureReason: editFailureReason.trim() ? editFailureReason.trim() : null,
        }),
      });
      setOrders((prev) => prev.map((o) => (o.id === editingOrder.id ? res.order : o)));
      setEditingOrder(null);
      toast(`Order #${editingOrder.id} updated.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update order.', 'error');
    } finally {
      setSavingOrderEdit(false);
    }
  };

  useEffect(() => {
    if (!otpModal) return;
    setOtpNowMs(Date.now());
    const id = window.setInterval(() => setOtpNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [otpModal]);

  const handleConnectGmail = async (): Promise<{ accessToken: string; email: string } | null> => {
    if (connectingGmail) return null;
    setConnectingGmail(true);
    try {
      const result = await connectGmailSendPermission();
      setGmailConnectedEmail(result.email);
      toast(`Gmail connected (${result.email}) for sending confirmation OTPs.`, 'success');
      return result;
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to connect Gmail send permission.',
        'error'
      );
      return null;
    } finally {
      setConnectingGmail(false);
    }
  };

  const handleDisconnectGmail = () => {
    clearGmailAccessToken();
    setGmailConnectedEmail(null);
    toast('Gmail send permission disconnected for this session.', 'info');
  };

  const isGmailAuthError = (err: unknown): boolean => {
    if (!err || typeof err !== 'object') return false;
    const e = err as { gmailReconnectRequired?: boolean; gmailConnectRequired?: boolean; status?: number };
    return Boolean(e.gmailReconnectRequired || e.gmailConnectRequired || e.status === 401);
  };

  const requestAdminOtpChallenge = async (opts: {
    purpose: 'add_funds' | 'refund_order' | 'verify_payment' | 'verify_all_payments';
    title: string;
    summary: string;
    requestBody: Record<string, unknown>;
    execute: (otpChallengeId: string, otpCode: string) => Promise<void>;
  }) => {
    const buildOtpHeaders = (token: string | null): Record<string, string> =>
      token ? { 'X-Gmail-Access-Token': token } : {};

    let res: {
      ok: boolean;
      challengeId: string;
      maskedEmail: string;
      delivery: 'gmail' | 'email' | 'preview';
      expiresAt: string;
      cooldownSeconds?: number;
      previewOtp?: string;
    };

    try {
      res = await adminFetch('otp', {
        method: 'POST',
        headers: buildOtpHeaders(getCachedGmailAccessToken()),
        body: JSON.stringify({ purpose: opts.purpose, ...opts.requestBody }),
      });
    } catch (err) {
      const typed = err as { gmailReconnectRequired?: boolean; gmailConnectRequired?: boolean };
      if (typed.gmailReconnectRequired) {
        clearGmailAccessToken();
        setGmailConnectedEmail(null);
      }
      if (typed.gmailReconnectRequired || typed.gmailConnectRequired) {
        const connected = await handleConnectGmail();
        if (!connected) {
          throw err;
        }
        res = await adminFetch('otp', {
          method: 'POST',
          headers: buildOtpHeaders(connected.accessToken),
          body: JSON.stringify({ purpose: opts.purpose, ...opts.requestBody }),
        });
      } else {
        throw err;
      }
    }

    const now = Date.now();
    setOtpNowMs(now);
    setOtpModal({
      purpose: opts.purpose,
      title: opts.title,
      summary: opts.summary,
      requestBody: opts.requestBody,
      challengeId: res.challengeId,
      maskedEmail: res.maskedEmail,
      delivery: res.delivery,
      previewOtp: res.previewOtp,
      code: '',
      expiresAtMs: Date.parse(res.expiresAt) || now + 5 * 60_000,
      cooldownUntilMs: now + (res.cooldownSeconds ?? 20) * 1000,
      sending: false,
      submitting: false,
      error: '',
      execute: opts.execute,
    });
    toast(
      res.delivery === 'gmail'
        ? `Confirmation OTP sent via Gmail to ${res.maskedEmail}.`
        : res.delivery === 'email'
          ? `Confirmation OTP sent to ${res.maskedEmail}.`
          : 'Confirmation OTP generated in preview mode (connect Gmail above for live email).',
      'info'
    );
  };

  const handleResendOtp = async (overrideToken?: string) => {
    if (!otpModal || otpModal.sending || otpModal.submitting) return;
    setOtpModal((prev) => (prev ? { ...prev, sending: true, error: '' } : null));
    try {
      const activeToken = overrideToken ?? getCachedGmailAccessToken();
      const res = await adminFetch<{
        ok: boolean;
        challengeId: string;
        maskedEmail: string;
        delivery: 'gmail' | 'email' | 'preview';
        expiresAt: string;
        cooldownSeconds?: number;
        previewOtp?: string;
      }>('otp', {
        method: 'POST',
        headers: activeToken ? { 'X-Gmail-Access-Token': activeToken } : undefined,
        body: JSON.stringify({ purpose: otpModal.purpose, ...otpModal.requestBody }),
      });
      const now = Date.now();
      setOtpNowMs(now);
      setOtpModal((prev) =>
        prev
          ? {
              ...prev,
              challengeId: res.challengeId,
              maskedEmail: res.maskedEmail,
              delivery: res.delivery,
              previewOtp: res.previewOtp,
              code: '',
              expiresAtMs: Date.parse(res.expiresAt) || now + 5 * 60_000,
              cooldownUntilMs: now + (res.cooldownSeconds ?? 20) * 1000,
              sending: false,
              error: '',
            }
          : null
      );
      toast(
        res.delivery === 'gmail'
          ? `New OTP sent via Gmail to ${res.maskedEmail}.`
          : res.delivery === 'email'
            ? `New OTP sent to ${res.maskedEmail}.`
            : 'New preview OTP generated.',
        'info'
      );
    } catch (err) {
      if (isGmailAuthError(err)) {
        clearGmailAccessToken();
        setGmailConnectedEmail(null);
      }
      setOtpModal((prev) =>
        prev
          ? { ...prev, sending: false, error: err instanceof Error ? err.message : 'Unable to resend OTP.' }
          : null
      );
    }
  };

  const handleSubmitOtpModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpModal || otpModal.submitting) return;
    const cleanCode = otpModal.code.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setOtpModal((prev) => (prev ? { ...prev, error: 'Enter the 6-digit OTP code.' } : null));
      return;
    }
    setOtpModal((prev) => (prev ? { ...prev, submitting: true, error: '' } : null));
    try {
      await otpModal.execute(otpModal.challengeId, cleanCode);
      setOtpModal(null);
    } catch (err) {
      setOtpModal((prev) =>
        prev
          ? { ...prev, submitting: false, error: err instanceof Error ? err.message : 'OTP verification failed.' }
          : null
      );
    }
  };

  const STAFF_MAX_FUND_ADD_INR = 100;

  const openManualAdjustmentModal = (opts: {
    uid: string;
    orderId?: number;
    ticketId?: number;
    sessionId?: string;
    suggestedAmount?: string;
    reason?: string;
  }) => {
    const roleNow = overview?.role ?? adminRole ?? 'staff';
    const rawSuggested = Number(opts.suggestedAmount);
    const safeSuggested =
      roleNow !== 'owner' && Number.isFinite(rawSuggested) && rawSuggested > STAFF_MAX_FUND_ADD_INR
        ? String(STAFF_MAX_FUND_ADD_INR)
        : opts.suggestedAmount ?? '';
    setAdjModal({
      uid: opts.uid,
      orderId: opts.orderId,
      ticketId: opts.ticketId,
      sessionId: opts.sessionId,
      amount: safeSuggested,
      reason: opts.reason ?? '',
      idempotencyKey: generateIdempotencyKey(
        opts.sessionId ? `qr_${opts.sessionId.slice(-8)}` : opts.orderId ? `ord${opts.orderId}` : 'man'
      ),
      confirmed: false,
      step: 'form',
      submitting: false,
    });
  };

  const handleSubmitAdjModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjModal) return;
    const roleNow = overview?.role ?? adminRole ?? 'staff';
    const amount = Number(adjModal.amount);
    const reason = adjModal.reason.trim();
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 50_000) {
      toast('Enter a non-zero INR amount between -₹50,000 and +₹50,000.', 'error');
      return;
    }
    if (roleNow !== 'owner' && (amount < 0 || amount > STAFF_MAX_FUND_ADD_INR)) {
      toast(
        `Admins can only add up to ₹${STAFF_MAX_FUND_ADD_INR} at a time. Only the owner can add more than ₹${STAFF_MAX_FUND_ADD_INR} or deduct funds.`,
        'error'
      );
      return;
    }
    if (reason.length < 3) {
      toast('Enter a clear reason (minimum 3 characters).', 'error');
      return;
    }
    if (!adjModal.confirmed) {
      toast('Tick the confirmation box before applying a manual wallet adjustment.', 'error');
      return;
    }
    if (adjModal.step === 'form') {
      setAdjModal((prev) => (prev ? { ...prev, step: 'confirm' } : null));
      return;
    }
    const snapshot = { ...adjModal };
    setAdjModal((prev) => (prev ? { ...prev, submitting: true } : null));
    try {
      await requestAdminOtpChallenge({
        purpose: 'add_funds',
        title: 'Confirm Wallet Adjustment with OTP',
        summary: `${amount >= 0 ? 'Add' : 'Deduct'} ${formatInr(Math.abs(amount))} ${amount >= 0 ? 'to' : 'from'} UID ${snapshot.uid}`,
        requestBody: {
          uid: snapshot.uid,
          amountInr: amount,
        },
        execute: async (otpChallengeId, otpCode) => {
          const res = await adminFetch<{ ok: boolean; balanceInr: number; adjustment?: ManualAdjustmentRecord }>(
            'customers',
            {
              method: 'POST',
              body: JSON.stringify({
                uid: snapshot.uid,
                amountInr: amount,
                reason,
                orderId: snapshot.orderId ?? null,
                ticketId: snapshot.ticketId ?? null,
                sessionId: snapshot.sessionId ?? null,
                idempotencyKey: snapshot.idempotencyKey,
                confirmed: true,
                otpChallengeId,
                otpCode,
              }),
            }
          );
          toast(`Manual adjustment applied. New customer balance: ${formatInr(res.balanceInr)}.`, 'success');
          if (res.adjustment) {
            setManualAdjustments((prev) => [res.adjustment!, ...prev]);
          }
          if (snapshot.sessionId) {
            setSessions((prev) =>
              prev.map((sess) =>
                sess.sessionId === snapshot.sessionId
                  ? {
                      ...sess,
                      status: 'paid',
                      paymentRef: res.adjustment?.adjustmentId || 'Manual Credit',
                      creditedAt: new Date().toISOString(),
                    }
                  : sess
              )
            );
            setOverview((prev) =>
              prev
                ? {
                    ...prev,
                    stats: {
                      ...prev.stats,
                      unpaidQrSessions: Math.max(0, (prev.stats.unpaidQrSessions ?? 1) - 1),
                    },
                  }
                : prev
            );
          }
          if (tab === 'customers') await loadTabData('customers');
          if (tab === 'payments') await loadTabData('payments');
          if (tab === 'tickets' && selectedTicket) {
            setTicketDetails((prev) =>
              prev ? { ...prev, wallet: { ...prev.wallet, balanceInr: res.balanceInr } } : prev
            );
          }
        },
      });
      setAdjModal(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to send confirmation OTP.', 'error');
      setAdjModal((prev) => (prev ? { ...prev, submitting: false } : null));
    }
  };

  // Customer Wallet Add Funds / Adjust (Owner: up to ₹50k & debits; Admin/Staff: max ₹100; OTP required)
  const handleAdjustWallet = (e: React.FormEvent) => {
    e.preventDefault();
    const roleNow = overview?.role ?? adminRole ?? 'staff';
    const uid = adjustUid.trim();
    const amount = Number(adjustAmount);
    const reason = adjustReason.trim();
    if (!uid) {
      toast('Select or enter a customer UID.', 'error');
      return;
    }
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 50_000) {
      toast('Enter a non-zero INR amount between -₹50,000 and +₹50,000.', 'error');
      return;
    }
    if (roleNow !== 'owner' && (amount < 0 || amount > STAFF_MAX_FUND_ADD_INR)) {
      toast(
        `Admins can only add up to ₹${STAFF_MAX_FUND_ADD_INR} at a time. Only the owner can add more than ₹${STAFF_MAX_FUND_ADD_INR} or deduct funds.`,
        'error'
      );
      return;
    }
    if (reason.length < 3) {
      toast('Enter a clear reason (minimum 3 characters).', 'error');
      return;
    }
    if (adjustIdempotencyKey.trim().length < 8) {
      toast('Idempotency key must be at least 8 characters.', 'error');
      return;
    }
    if (!adjustConfirmed) {
      toast('Tick the confirmation checkbox before continuing.', 'error');
      return;
    }
    const matchedCustomer = customers.find((c) => c.uid === uid) ?? null;
    setConfirmFundsModal({
      uid,
      email: matchedCustomer?.email ?? null,
      currentBalanceInr: matchedCustomer ? matchedCustomer.balanceInr : null,
      amountInr: amount,
      reason,
      orderId: adjustOrderId.trim() ? Number(adjustOrderId) : null,
      ticketId: adjustTicketId.trim() ? Number(adjustTicketId) : null,
      idempotencyKey: adjustIdempotencyKey.trim(),
      doubleChecked: false,
    });
  };

  const handleConfirmFundsTransfer = async () => {
    if (!confirmFundsModal || !confirmFundsModal.doubleChecked) return;
    const snapshot = { ...confirmFundsModal };
    setAdjustingWallet(true);
    try {
      await requestAdminOtpChallenge({
        purpose: 'add_funds',
        title: snapshot.amountInr >= 0 ? 'Confirm Add Funds with OTP' : 'Confirm Wallet Adjustment with OTP',
        summary: `${snapshot.amountInr >= 0 ? 'Add' : 'Deduct'} ${formatInr(Math.abs(snapshot.amountInr))} ${
          snapshot.amountInr >= 0 ? 'to' : 'from'
        } ${snapshot.email || snapshot.uid}`,
        requestBody: {
          uid: snapshot.uid,
          customerEmail: snapshot.email,
          amountInr: snapshot.amountInr,
        },
        execute: async (otpChallengeId, otpCode) => {
          const res = await adminFetch<{ ok: boolean; balanceInr: number }>('customers', {
            method: 'POST',
            body: JSON.stringify({
              uid: snapshot.uid,
              amountInr: snapshot.amountInr,
              reason: snapshot.reason,
              orderId: snapshot.orderId,
              ticketId: snapshot.ticketId,
              idempotencyKey: snapshot.idempotencyKey,
              confirmed: true,
              otpChallengeId,
              otpCode,
            }),
          });
          toast(
            `${snapshot.amountInr >= 0 ? 'Funds added' : 'Adjustment applied'}. New balance: ${formatInr(res.balanceInr)}.`,
            'success'
          );
          setAdjustAmount('');
          setAdjustReason('');
          setAdjustOrderId('');
          setAdjustTicketId('');
          setAdjustConfirmed(false);
          setAdjustIdempotencyKey(generateIdempotencyKey('cust'));
          await loadTabData('customers');
        },
      });
      setConfirmFundsModal(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to send confirmation OTP.', 'error');
    } finally {
      setAdjustingWallet(false);
    }
  };

  // Payment Verification & Reconciliation (OTP-protected)
  const handleRecheckPaymentSession = async (sessionId: string) => {
    setRecheckingSessionId(sessionId);
    setLastPaymentDiag(null);
    try {
      await requestAdminOtpChallenge({
        purpose: 'verify_payment',
        title: 'Confirm Payment Verification with OTP',
        summary: `Verify QR payment session ${sessionId} against FamGateway`,
        requestBody: { sessionId },
        execute: async (otpChallengeId, otpCode) => {
          const res = await adminFetch<{
            result: {
              outcome: string;
              sessionId: string;
              gatewayStatus: string;
              message: string;
            };
            sessions: AdminPaymentSessionRow[];
            ledger: AdminPaymentLedgerRow[];
            telemetry?: PaymentTelemetrySummary;
          }>('payments', {
            method: 'POST',
            body: JSON.stringify({
              action: 'recheck_session',
              sessionId,
              otpChallengeId,
              otpCode,
            }),
          });
          setSessions(res.sessions);
          setLedger(res.ledger);
          if (res.telemetry) setPaymentTelemetry(res.telemetry);
          setLastPaymentDiag({
            sessionId: res.result.sessionId,
            outcome: res.result.outcome,
            gatewayStatus: res.result.gatewayStatus,
            message: res.result.message,
          });
          toast(
            res.result.message,
            res.result.outcome === 'credited' || res.result.outcome === 'already_paid' ? 'success' : 'error'
          );
        },
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to send OTP for payment verification.', 'error');
    } finally {
      setRecheckingSessionId(null);
    }
  };

  const handleRecheckAllUnpaid = async () => {
    setRecheckingAllPayments(true);
    setLastPaymentDiag(null);
    try {
      await requestAdminOtpChallenge({
        purpose: 'verify_all_payments',
        title: 'Confirm Batch Payment Verification',
        summary: 'Verify all unpaid FamGateway QR sessions and auto-credit any paid ones',
        requestBody: {},
        execute: async (otpChallengeId, otpCode) => {
          const res = await adminFetch<{
            checkedCount: number;
            creditedCount: number;
            sessions: AdminPaymentSessionRow[];
            ledger: AdminPaymentLedgerRow[];
            telemetry?: PaymentTelemetrySummary;
          }>('payments', {
            method: 'POST',
            body: JSON.stringify({
              action: 'recheck_all_unpaid',
              otpChallengeId,
              otpCode,
            }),
          });
          setSessions(res.sessions);
          setLedger(res.ledger);
          if (res.telemetry) setPaymentTelemetry(res.telemetry);
          toast(
            res.checkedCount === 0
              ? 'No pending or expired FamGateway QR sessions to check.'
              : `Checked ${res.checkedCount} unpaid session(s) — ${res.creditedCount} newly verified & credited.`,
            res.creditedCount > 0 ? 'success' : 'info'
          );
        },
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to send OTP for batch payment verification.', 'error');
    } finally {
      setRecheckingAllPayments(false);
    }
  };

  const handleCancelPaymentSession = async (sessionId: string) => {
    setCancellingSessionId(sessionId);
    try {
      const res = await adminFetch<{
        ok: boolean;
        status: string;
        sessions: AdminPaymentSessionRow[];
        ledger: AdminPaymentLedgerRow[];
        telemetry?: PaymentTelemetrySummary;
      }>('payments', {
        method: 'POST',
        body: JSON.stringify({ action: 'cancel_session', sessionId }),
      });
      setSessions(res.sessions);
      setLedger(res.ledger);
      if (res.telemetry) setPaymentTelemetry(res.telemetry);
      const nextUnpaid = res.sessions.filter(
        (s) => s.status !== 'paid' && s.status !== 'cancelled'
      ).length;
      setOverview((prev) =>
        prev ? { ...prev, stats: { ...prev.stats, unpaidQrSessions: nextUnpaid } } : prev
      );
      setCancelModalSession(null);
      toast(`Transaction ${sessionId} cancelled.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to cancel transaction.', 'error');
    } finally {
      setCancellingSessionId(null);
    }
  };

  const handleRunGatewayDiagnostics = async () => {
    setRunningHealthTest(true);
    setDiagnosticsError('');
    try {
      const res = await adminFetch<{ diagnostics: GatewayHealthDiagnostics }>('payments', {
        method: 'POST',
        body: JSON.stringify({ action: 'gateway_health' }),
      });
      setDiagnostics(res.diagnostics);
      setPaymentTelemetry(res.diagnostics.telemetry);
      const healthy =
        res.diagnostics.gateway.configured &&
        res.diagnostics.gateway.reachable &&
        res.diagnostics.gateway.apiKeyAccepted &&
        res.diagnostics.webhook.signatureVerified &&
        res.diagnostics.webhook.reachable;
      toast(
        healthy
          ? 'FamGateway API and live webhook endpoint passed health checks.'
          : 'Gateway health check completed with warnings. Review details below.',
        healthy ? 'success' : 'error'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to run gateway health diagnostics.';
      setDiagnosticsError(msg);
      toast(msg, 'error');
    } finally {
      setRunningHealthTest(false);
    }
  };

  const handleLookupGatewayOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = lookupOrderId.trim();
    if (!cleaned) {
      setLookupError('Enter a FamGateway external order ID to inspect.');
      return;
    }
    setLookingUpOrder(true);
    setLookupError('');
    try {
      const res = await adminFetch<{ lookup: AdminOrderLookupResult }>('payments', {
        method: 'POST',
        body: JSON.stringify({ action: 'lookup_order', orderId: cleaned }),
      });
      setLookupResult(res.lookup);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch order status from FamGateway.';
      setLookupResult(null);
      setLookupError(msg);
      toast(msg, 'error');
    } finally {
      setLookingUpOrder(false);
    }
  };

  // Ticket Reply, Close & Lock, Delete & Internal Notes
  const handleAdminReplyTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !ticketReplyText.trim()) return;
    setSendingReply(true);
    try {
      const wasOpenBucket =
        selectedTicket.status !== 'Resolved' && selectedTicket.status !== 'Closed';
      const res = await adminFetch<{ ticket: SupportTicket }>('tickets', {
        method: 'POST',
        body: JSON.stringify({
          action: 'reply',
          ticketId: selectedTicket.id,
          text: ticketReplyText.trim(),
          status: ticketReplyStatus,
        }),
      });
      setTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? res.ticket : t)));
      if (wasOpenBucket && (res.ticket.status === 'Closed' || res.ticket.status === 'Resolved')) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                stats: {
                  ...prev.stats,
                  openTickets: Math.max(0, prev.stats.openTickets - 1),
                },
              }
            : prev
        );
      }
      setTicketReplyText('');
      toast(
        res.ticket.status === 'Closed'
          ? `Ticket #${res.ticket.id} replied, locked, and moved to History.`
          : `Reply sent on ticket #${res.ticket.id}.`,
        'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to send reply.', 'error');
    } finally {
      setSendingReply(false);
    }
  };

  const handleAdminCloseTicket = async (ticket: SupportTicket) => {
    setClosingAdminTicketId(ticket.id);
    const wasOpenBucket = ticket.status !== 'Resolved' && ticket.status !== 'Closed';
    try {
      const res = await adminFetch<{ ticket: SupportTicket }>('tickets', {
        method: 'POST',
        body: JSON.stringify({
          action: 'close',
          ticketId: ticket.id,
        }),
      });
      setTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? res.ticket : t)));
      if (wasOpenBucket) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                stats: {
                  ...prev.stats,
                  openTickets: Math.max(0, prev.stats.openTickets - 1),
                },
              }
            : prev
        );
      }
      setSelectedTicketId(null);
      toast(`Ticket #${ticket.id} closed, locked, and moved to History.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to close ticket.', 'error');
    } finally {
      setClosingAdminTicketId(null);
    }
  };

  const handleAdminDeleteTicket = async (ticket: SupportTicket) => {
    setDeletingAdminTicketId(ticket.id);
    try {
      await adminFetch<{ ok: boolean; ticketId: number }>('tickets', {
        method: 'POST',
        body: JSON.stringify({
          action: 'delete',
          ticketId: ticket.id,
        }),
      });
      setTickets((prev) => prev.filter((t) => t.id !== ticket.id));
      setSelectedTicketId(null);
      toast(`Ticket #${ticket.id} deleted from History.`, 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete ticket.', 'error');
    } finally {
      setDeletingAdminTicketId(null);
    }
  };

  const handleAddInternalNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !ticketInternalNote.trim()) return;
    setSavingInternalNote(true);
    try {
      const res = await adminFetch<{ ticket: SupportTicket }>('tickets', {
        method: 'POST',
        body: JSON.stringify({
          action: 'internal_note',
          ticketId: selectedTicket.id,
          text: ticketInternalNote.trim(),
        }),
      });
      setTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? res.ticket : t)));
      setTicketInternalNote('');
      toast('Internal note saved (hidden from customer).', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save internal note.', 'error');
    } finally {
      setSavingInternalNote(false);
    }
  };

  // Contact Inquiry Update
  const handleSaveInquiry = async (inq: ContactInquiry) => {
    setSavingInquiryId(inq.id);
    try {
      const res = await adminFetch<{ inquiry: ContactInquiry }>('inquiries', {
        method: 'POST',
        body: JSON.stringify({
          inquiryId: inq.id,
          status: inquiryStatuses[inq.id] ?? inq.status,
          adminNote: inquiryNotes[inq.id] ?? '',
        }),
      });
      setInquiries((prev) => prev.map((item) => (item.id === inq.id ? res.inquiry : item)));
      toast(`Inquiry #${inq.id} saved.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save inquiry.', 'error');
    } finally {
      setSavingInquiryId(null);
    }
  };

  // Catalog Editing & Upsert
  const recalcCustomerRate = (wholesaleStr: string, markupStr: string) => {
    const w = Number(wholesaleStr);
    const m = Number(markupStr);
    if (Number.isFinite(w) && w >= 0 && Number.isFinite(m) && m >= 0) {
      setCatCustomerRate((w * (1 + m / 100)).toFixed(2));
    }
  };

  const recalcMarkupFromCustomer = (wholesaleStr: string, customerStr: string) => {
    const w = Number(wholesaleStr);
    const c = Number(customerStr);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(c) && c >= 0) {
      const m = Math.max(0, Math.round(((c - w) / w) * 100));
      setCatMarkup(String(m));
    }
  };

  const openAddPlanForm = () => {
    const nextId = catalog.reduce((maxId, s) => (s.id > maxId ? s.id : maxId), 9000) + 1;
    setCatalogFormMode('add');
    setMatchPlanIdToProvider(true);
    setCatServiceId(String(nextId));
    setCatProviderId('');
    setCatProviderName('upstream');
    setCatProviderCurrency('INR');
    setCatPlatform('Instagram');
    setCatCategory('Instagram Campaigns | PROVIDER');
    setCatName('');
    setCatType('Default');
    setCatKind('ad_campaign');
    setCatProviderRate('100');
    setCatMarkup('25');
    setCatCustomerRate('125.00');
    setCatMin('100');
    setCatMax('100000');
    setCatStartTime('0 - 30 mins');
    setCatSpeed('50K / Day');
    setCatAvgTime('1 - 6 hours');
    setCatRefill(true);
    setCatRefillLabel('Lifetime Guarantee');
    setCatCancel(false);
    setCatDescription('');
    setCatActive(true);
    setCatAutoBatchEnabled(false);
    setCatBatchSize('200');
    setCatBatchInterval('15');
    setCatBatchJitter('15');
    setCatBatchMinQuantity('');
    setCatalogFormOpen(true);
  };

  const startInlineEdit = (svc: SmmService) => {
    setInlineEditId(svc.id);
    setInlineProviderId(svc.providerServiceId ? String(svc.providerServiceId) : '');
    const provRate = svc.providerRatePer1kInr ?? svc.ratePer1kInr;
    setInlineProviderRate(String(provRate));
    setInlineCustomerRate(String(svc.ratePer1kInr));
    setInlineMarkup(String(svc.markupPercent ?? 0));
  };

  const handleSaveInlineEdit = async (svc: SmmService) => {
    const cleanProvId = inlineProviderId.trim();
    if (cleanProvId && (!Number.isSafeInteger(Number(cleanProvId)) || Number(cleanProvId) <= 0)) {
      toast('provider service ID must be a positive number.', 'error');
      return;
    }
    const provRateNum = Number(inlineProviderRate);
    const custRateNum = Number(inlineCustomerRate);
    if (!Number.isFinite(provRateNum) || provRateNum < 0 || !Number.isFinite(custRateNum) || custRateNum <= 0) {
      toast('Enter valid wholesale (>= 0) and customer (> 0) rates.', 'error');
      return;
    }
    setSavingInlineId(svc.id);
    try {
      const res = await adminFetch<{ service: SmmService }>('catalog', {
        method: 'POST',
        body: JSON.stringify({
          action: 'quick_update',
          serviceId: svc.id,
          providerServiceId: cleanProvId ? Number(cleanProvId) : null,
          providerRatePer1kInr: provRateNum,
          ratePer1kInr: custRateNum,
          markupPercent: Number(inlineMarkup) || 0,
        }),
      });
      setCatalog((prev) => prev.map((item) => (item.id === svc.id ? res.service : item)));
      setInlineEditId(null);
      await refreshCatalog();
      toast(`Updated #${svc.id}: ₹${res.service.ratePer1kInr}/1k${res.service.providerServiceId ? ` · Provider #${res.service.providerServiceId}` : ''}.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to save plan pricing.', 'error');
    } finally {
      setSavingInlineId(null);
    }
  };

  const populateCatalogForm = (svc: SmmService) => {
    setCatalogFormMode('edit');
    setMatchPlanIdToProvider(false);
    setCatServiceId(String(svc.id));
    setCatProviderId(svc.providerServiceId ? String(svc.providerServiceId) : '');
    setCatProviderName(svc.providerName ?? 'upstream');
    setCatProviderCurrency(svc.providerCurrency ?? 'USD');
    setCatPlatform(svc.platform);
    setCatCategory(svc.category);
    setCatName(svc.name);
    setCatType(svc.type);
    setCatKind(svc.serviceKind ?? 'ad_campaign');
    const provRate = svc.providerRatePer1kInr ?? svc.ratePer1kInr;
    setCatProviderRate(String(provRate));
    setCatMarkup(String(svc.markupPercent ?? 25));
    setCatCustomerRate(String(svc.ratePer1kInr));
    setCatMin(String(svc.min));
    setCatMax(String(svc.max));
    setCatStartTime(svc.startTime);
    setCatSpeed(svc.speed);
    setCatAvgTime(svc.avgTime);
    setCatRefill(svc.refill);
    setCatRefillLabel(svc.refillLabel);
    setCatCancel(false);
    setCatDescription(svc.description);
    setCatActive(Boolean(svc.isActive));
    setCatAutoBatchEnabled(Boolean(svc.autoBatchEnabled));
    setCatBatchSize(svc.batchSize ? String(svc.batchSize) : '200');
    setCatBatchInterval(svc.batchIntervalMinutes ? String(svc.batchIntervalMinutes) : '15');
    setCatBatchJitter(String(svc.batchJitterPercent ?? 15));
    setCatBatchMinQuantity(svc.batchMinQuantity ? String(svc.batchMinQuantity) : '');
    setCatalogFormOpen(true);
  };

  const handleToggleCatalogActive = async (svc: SmmService) => {
    if (!svc.isActive && svc.serviceKind === 'legacy_restricted') {
      toast('Legacy artificial engagement services are locked by policy and cannot be enabled.', 'error');
      return;
    }
    setTogglingServiceId(svc.id);
    try {
      const res = await adminFetch<{ service: SmmService }>('catalog', {
        method: 'POST',
        body: JSON.stringify({
          action: 'toggle_active',
          serviceId: svc.id,
          isActive: !svc.isActive,
        }),
      });
      setCatalog((prev) => prev.map((item) => (item.id === svc.id ? res.service : item)));
      await refreshCatalog();
      toast(`Service #${svc.id} ${res.service.isActive ? 'enabled' : 'disabled'}.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to update service status.', 'error');
    } finally {
      setTogglingServiceId(null);
    }
  };

  const handleSaveCatalogService = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingService(true);
    try {
      const res = await adminFetch<{ service: SmmService }>('catalog', {
        method: 'POST',
        body: JSON.stringify({
          action: 'upsert',
          serviceId: Number(catServiceId),
          providerServiceId: catProviderId.trim() ? Number(catProviderId) : null,
          providerName: catProviderName.trim() || 'upstream',
          providerCurrency: catProviderCurrency,
          platform: catPlatform,
          category: catCategory,
          name: catName,
          type: catType,
          serviceKind: catKind,
          providerRatePer1kInr: Number(catProviderRate),
          markupPercent: Number(catMarkup),
          ratePer1kInr: Number(catCustomerRate),
          min: Number(catMin),
          max: Number(catMax),
          startTime: catStartTime,
          speed: catSpeed,
          avgTime: catAvgTime,
          refill: catRefill,
          refillLabel: catRefillLabel,
          cancel: false,
          description: catDescription,
          isActive: catKind === 'legacy_restricted' ? false : catActive,
          autoBatchEnabled: catAutoBatchEnabled,
          batchSize: catAutoBatchEnabled ? Number(catBatchSize) || null : null,
          batchIntervalMinutes: catAutoBatchEnabled ? Number(catBatchInterval) || null : null,
          batchJitterPercent: catAutoBatchEnabled ? Number(catBatchJitter) || 0 : 0,
          batchMinQuantity: catBatchMinQuantity.trim() ? Number(catBatchMinQuantity) || null : null,
        }),
      });
      setCatalog((prev) => {
        const exists = prev.some((s) => s.id === res.service.id);
        return exists
          ? prev.map((s) => (s.id === res.service.id ? res.service : s))
          : [res.service, ...prev];
      });
      setCatalogFormOpen(false);
      await refreshCatalog();
      toast(`Service #${res.service.id} saved and synced to live catalog.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save service.', 'error');
    } finally {
      setSavingService(false);
    }
  };

  const handleFetchUpstreamServices = async () => {
    setLoadingUpstream(true);
    setUpstreamError('');
    try {
      const res = await adminFetch<{ configured: boolean; services?: UpstreamProviderService[]; error?: string }>(
        'provider&op=services'
      );
      if (!res.configured) {
        setUpstreamError('Upstream provider API key is not configured on the server yet.');
        setUpstreamServices([]);
      } else {
        setUpstreamServices(res.services ?? []);
        toast(`Loaded ${res.services?.length ?? 0} services from upstream provider API v2.`, 'success');
      }
    } catch (err) {
      setUpstreamError(err instanceof Error ? err.message : 'Failed to fetch upstream catalog.');
    } finally {
      setLoadingUpstream(false);
    }
  };

  const handleUseUpstreamService = (up: UpstreamProviderService) => {
    setCatalogFormMode('add');
    setMatchPlanIdToProvider(true);
    setCatServiceId(String(up.service));
    setCatProviderId(String(up.service));
    setCatProviderName('upstream');
    setCatProviderCurrency('USD');
    setCatName(up.name);
    setCatCategory(up.category || 'Creator & Advertising Campaigns');
    setCatKind('ad_campaign');
    const usdRate = Number(up.rate) || 0;
    const inrWholesale = usdRate * (fxRates.USD || 84);
    setCatProviderRate(inrWholesale.toFixed(2));
    setCatMarkup('35');
    setCatCustomerRate((inrWholesale * 1.35).toFixed(2));
    setCatMin(String(up.min || 100));
    setCatMax(String(up.max || 100000));
    setCatRefill(Boolean(up.refill));
    setCatCancel(false);
    setCatDescription(`Upstream Provider #${up.service} (${up.category}). Verify ad/traffic policy compliance before enabling.`);
    setCatActive(true);
    setCatAutoBatchEnabled(false);
    setCatBatchSize('200');
    setCatBatchInterval('15');
    setCatBatchJitter('15');
    setCatBatchMinQuantity('');
    setCatalogFormOpen(true);
  };

  // Staff Management
  const resetStaffForm = () => {
    setNewStaffEmail('');
    setNewStaffOtpEmail('');
    setNewStaffPermissions(['tickets']);
    setEditingStaffEmail(null);
  };

  const handleToggleNewStaffPerm = (perm: AdminPermission) => {
    setNewStaffPermissions((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]
    );
  };

  const handleEditStaffMember = (member: AdminStaffMember) => {
    setEditingStaffEmail(member.email);
    setNewStaffEmail(member.email);
    setNewStaffOtpEmail(member.otpEmail || '');
    setNewStaffPermissions(resolveEffectivePermissions('staff', member.permissions));
  };

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStaffEmail.trim()) return;
    if (newStaffPermissions.length === 0) {
      toast('Select at least one permission for this admin.', 'error');
      return;
    }
    setSavingStaff(true);
    try {
      const res = await adminFetch<{ member: AdminStaffMember }>('staff', {
        method: 'POST',
        body: JSON.stringify({
          email: newStaffEmail.trim(),
          otpEmail: newStaffOtpEmail.trim(),
          permissions: newStaffPermissions,
          active: true,
        }),
      });
      setStaff((prev) => {
        const exists = prev.some((m) => m.email === res.member.email);
        return exists
          ? prev.map((m) => (m.email === res.member.email ? res.member : m))
          : [...prev, res.member];
      });
      toast(
        editingStaffEmail
          ? `Updated permissions & OTP Gmail for ${res.member.email}.`
          : `Admin access granted for ${res.member.email}.`,
        'success'
      );
      resetStaffForm();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to save admin account.', 'error');
    } finally {
      setSavingStaff(false);
    }
  };

  const handleToggleStaff = async (member: AdminStaffMember) => {
    setSavingStaff(true);
    try {
      const res = await adminFetch<{ member: AdminStaffMember }>('staff', {
        method: 'POST',
        body: JSON.stringify({ email: member.email, active: !member.active }),
      });
      setStaff((prev) => prev.map((m) => (m.email === res.member.email ? res.member : m)));
      toast(`${member.email} ${res.member.active ? 'enabled' : 'disabled'}.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to update staff status.', 'error');
    } finally {
      setSavingStaff(false);
    }
  };

  // Auth Gate Screens
  if (!authReady || sessionState === 'checking') {
    return (
      <section className="min-h-[70vh] flex items-center justify-center px-4 py-20">
        <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-sm flex items-center gap-3 text-xs font-semibold text-slate-700">
          <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
          <span>Verifying server-side admin privileges...</span>
        </div>
      </section>
    );
  }

  if (sessionState === 'unauth' || !user) {
    return (
      <section className="min-h-[85vh] flex items-center justify-center px-4 sm:px-6 py-12">
        <div className="w-full max-w-md bg-white border border-slate-200/90 rounded-3xl p-8 sm:p-9 shadow-xl shadow-slate-200/40 space-y-6">
          <div className="flex items-center justify-between">
            <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-900 text-white shadow-xs">
              <Lock className="h-5 w-5" />
            </div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 font-mono text-[11px] font-semibold">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              <span>RBAC Protected</span>
            </span>
          </div>

          <div className="space-y-1.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">Operations Console</h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              Sign in with your verified owner Google account or an authorized staff credential to access provider dispatch, UPI reconciliation, and ledger analytics.
            </p>
          </div>

          <div className="rounded-2xl bg-slate-50 border border-slate-100 p-3.5 space-y-2 text-[11px] text-slate-600">
            <div className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              <span>Real-time FamGateway UPI QR ledger reconciliation</span>
            </div>
            <div className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              <span>Automated upstream provider dispatch & FX rate sync</span>
            </div>
            <div className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              <span>Cryptographic RS256 token verification on all routes</span>
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <GoogleSignInButton
              label="Sign in with Admin Google Account"
              loading={authLoading}
              onClick={async () => {
                setGoogleError('');
                const res = await loginWithGoogle();
                if (!res.ok) setGoogleError(res.error || 'Google sign-in failed.');
              }}
            />
            {googleError && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
                <span>{googleError}</span>
              </div>
            )}
          </div>

          <div className="border-t border-slate-100 pt-4 flex items-center justify-between text-xs text-slate-500">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="hover:text-slate-900 transition-colors cursor-pointer"
            >
              ← Back to PulseSMM Home
            </button>
            <span className="font-mono text-[11px]">v2.4 Live</span>
          </div>
        </div>
      </section>
    );
  }

  if (sessionState === 'forbidden' || !isAdmin) {
    return (
      <section className="min-h-[85vh] flex items-center justify-center px-4 sm:px-6 py-12">
        <div className="w-full max-w-lg bg-white border border-rose-200 rounded-3xl p-8 sm:p-9 shadow-xl shadow-rose-100/50 space-y-5">
          <div className="flex items-center justify-between">
            <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-50 border border-rose-200 text-rose-700">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <span className="px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-800 font-mono text-[11px] font-bold">
              403 FORBIDDEN
            </span>
          </div>

          <div className="space-y-1.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">Restricted Administrator Area</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Your account <span className="font-mono font-semibold text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">{user?.email}</span> is authenticated, but does not have active staff or owner role permissions in the server database.
            </p>
          </div>

          <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4 text-xs text-slate-600 space-y-1.5">
            <div className="font-semibold text-slate-800">Need Access?</div>
            <p className="text-[11px] leading-relaxed">
              Contact the panel owner to whitelist your email address under <strong>Staff &amp; Audit Logs</strong>.
            </p>
          </div>

          <div className="flex flex-wrap gap-3 pt-2">
            <button
              type="button"
              onClick={() => navigate('/dashboard')}
              className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Return to User Dashboard
            </button>
            <button
              type="button"
              onClick={verifyServerSession}
              className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Re-check Permissions
            </button>
          </div>
        </div>
      </section>
    );
  }

  const activeTabLabel = ADMIN_TABS.find((t) => t.id === tab)?.label ?? 'Overview';
  const effectiveRole = overview?.role ?? sessionRole ?? adminRole ?? 'staff';
  const isOwner = effectiveRole === 'owner';
  const adminAccess = { role: effectiveRole, permissions: sessionPermissions };
  const canManageExpenses = hasAdminPermission(adminAccess, 'manage_expenses');
  const canManageOrders = hasAdminPermission(adminAccess, 'manage_orders');
  const canAddFunds = hasAdminPermission(adminAccess, 'add_funds');
  const canVerifyPayments = hasAdminPermission(adminAccess, 'verify_payments');
  const canManageCatalog = hasAdminPermission(adminAccess, 'catalog');
  const webhookUrl = `${overview?.canonicalAppUrl ?? 'https://smm-panel-beta-tan.vercel.app'}/api/payments/famgateway/webhook`;

  return (
    <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
      {/* Modern SaaS Executive Header */}
      <header className="bg-white border border-slate-200/90 rounded-2xl px-5 sm:px-6 py-4 mb-6 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="text-slate-900 font-bold tracking-tight">PulseSMM Console</span>
            <span className="text-slate-300">/</span>
            <span className="text-slate-700 font-semibold">{activeTabLabel}</span>
            <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 font-mono text-[10px] font-semibold uppercase">
              {effectiveRole}
            </span>
            <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 font-mono text-[10px] font-semibold">
              Live Production
            </span>
          </div>
          <div className="text-xs text-slate-500 font-mono truncate">
            Session: <span className="text-slate-800 font-medium">{sessionEmail || user.email}</span>
            {sessionOtpEmail && sessionOtpEmail !== (sessionEmail || user.email) && (
              <span className="ml-2 text-slate-500">
                · OTP Gmail: <span className="text-emerald-700 font-medium">{sessionOtpEmail}</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {gmailConnectedEmail ? (
            <button
              type="button"
              onClick={handleDisconnectGmail}
              title={`Sending OTPs via ${gmailConnectedEmail}. Click to disconnect for this session.`}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs font-semibold hover:bg-emerald-100 whitespace-nowrap cursor-pointer transition-all shadow-2xs"
            >
              <Mail className="h-3.5 w-3.5 text-emerald-600" />
              <span>Gmail Connected</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnectGmail()}
              disabled={connectingGmail}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs font-bold hover:bg-amber-100 whitespace-nowrap cursor-pointer disabled:opacity-60 transition-all shadow-2xs"
            >
              {connectingGmail ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-700" />
              ) : (
                <Mail className="h-3.5 w-3.5 text-amber-700" />
              )}
              <span>{connectingGmail ? 'Connecting...' : 'Connect Gmail for OTP'}</span>
            </button>
          )}
          {canManageCatalog && (
            <button
              type="button"
              onClick={() => setBatchTestModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-violet-200 bg-violet-50/70 text-violet-800 text-xs font-bold hover:bg-violet-100 transition-all cursor-pointer shadow-2xs"
            >
              <FlaskConical className="h-3.5 w-3.5 text-violet-600" />
              <span>Test All Services</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => loadTabData(tab)}
            disabled={loadingTab}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap cursor-pointer disabled:opacity-60 transition-all shadow-2xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-slate-500 ${loadingTab ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 whitespace-nowrap cursor-pointer transition-all shadow-xs"
          >
            <span>User Store</span>
            <ExternalLink className="h-3 w-3 text-slate-400" />
          </button>
        </div>
      </header>

      {/* Workspace Canvas: Grouped Sidebar + Content */}
      <div className="grid grid-cols-1 lg:grid-cols-[250px_1fr] gap-6 items-start">
        <aside className="bg-white border border-slate-200/90 rounded-2xl p-3 shadow-xs flex lg:flex-col gap-1 overflow-x-auto lg:sticky lg:top-6">
          <div className="hidden lg:flex items-center justify-between px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-100 mb-2">
            <span>Operations Hub</span>
            <span className="font-mono text-slate-500">v2.4</span>
          </div>

          {ADMIN_TAB_GROUPS.map((group) => {
            const groupTabs = ADMIN_TABS.filter(
              (t) => t.group === group.key && canAccessAdminTab(adminAccess, t.id)
            );
            if (groupTabs.length === 0) return null;
            return (
              <div key={group.key} className="space-y-1 mb-1 lg:mb-2.5">
                <div className="hidden lg:block px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {group.title}
                </div>
                {groupTabs.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  const pendingOrdersBadge =
                    item.id === 'orders' ? overview?.stats.pendingOrders ?? 0 : 0;
                  const openTicketsBadge =
                    item.id === 'tickets' ? overview?.stats.openTickets ?? 0 : 0;
                  const badgeValue = pendingOrdersBadge || openTicketsBadge;
                  const badgeColor =
                    item.id === 'orders'
                      ? 'bg-indigo-100 text-indigo-900 border-indigo-200'
                      : 'bg-rose-100 text-rose-900 border-rose-200';

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      className={`inline-flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-all cursor-pointer lg:w-full text-left ${
                        active
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-violet-400' : 'text-slate-400'}`} />
                        <span>{item.label}</span>
                      </span>
                      {badgeValue > 0 && (
                        <span
                          className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] font-bold border ${
                            active ? 'bg-white/20 text-white border-white/30' : badgeColor
                          }`}
                        >
                          {badgeValue}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}

          {/* Quick Reseller Status in Sidebar Footer */}
          <div className="hidden lg:block border-t border-slate-100 pt-3 mt-auto space-y-2">
            <div className="px-3 py-2.5 bg-slate-50 border border-slate-100 rounded-xl space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between font-medium">
                <span className="text-slate-500">Upstream Balance</span>
                <span className="font-mono font-semibold text-emerald-700">
                  {overview?.providerBalance ? `${overview.providerBalance.balance.toFixed(2)} ${overview.providerBalance.currency}` : 'Active'}
                </span>
              </div>
              <div className="flex items-center justify-between font-medium">
                <span className="text-slate-500">FamGateway</span>
                <span className="text-emerald-700">0% Direct</span>
              </div>
            </div>
          </div>
        </aside>

        <main className="min-w-0 space-y-6">
          {loadError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-red-950">Failed to load admin data</div>
                  <p className="mt-0.5 text-red-800">{loadError}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => loadTabData(tab)}
                className="px-3 py-1.5 rounded-lg bg-red-900 text-white font-semibold hover:bg-red-950 shrink-0 cursor-pointer"
              >
                Retry Load
              </button>
            </div>
          )}

          {/* TAB 1: OVERVIEW */}
          {tab === 'overview' && (
            <>
              {overview?.stats.schemaWarning && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-amber-950">Database Migration Notice</div>
                    <p className="mt-0.5 leading-relaxed">{overview.stats.schemaWarning}</p>
                  </div>
                </div>
              )}
              {overview && !overview.databaseConfigured && typeof window !== 'undefined' && !window.location.hostname.endsWith('.vercel.app') && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-bold text-amber-950">Viewing Preview Environment ({window.location.hostname})</div>
                    <p className="text-amber-800 leading-relaxed">
                      Production secrets (DATABASE_URL, FAMGATEWAY_API_KEY, provider API key, CRON_SECRET) are stored on Vercel, not in this preview container. Use your live Vercel Admin Console to view real customer balances, deposits, and provider status.
                    </p>
                  </div>
                  <a
                    href={`${(overview.canonicalAppUrl || 'https://smm-panel-beta-tan.vercel.app').replace(/\/+$/, '')}/admin`}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-900 text-white font-semibold whitespace-nowrap hover:bg-amber-950 transition-colors shrink-0"
                  >
                    Open Live Vercel Admin
                  </a>
                </div>
              )}
              {/* Reseller Operations & Diagnostics Strip */}
              <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-xl bg-violet-50 border border-violet-200 flex items-center justify-center shrink-0 text-violet-700">
                    <FlaskConical className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <span>Instagram Provider Operations</span>
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                        6 Active Services
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Check provider API dispatch readiness, wholesale min quantities, and test pricing across all catalog items in one click.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setBatchTestModalOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 transition-all cursor-pointer shadow-xs"
                  >
                    <FlaskConical className="h-3.5 w-3.5" />
                    <span>Run Batch Diagnostics</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTab('catalog');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <span>View Catalog</span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
                  </button>
                </div>
              </div>

              {/* Executive Financial Highlights */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {/* 1. Verified Deposits */}
                <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
                    <span>Verified Deposits</span>
                    <div className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700">
                      <Wallet className="h-4 w-4" />
                    </div>
                  </div>
                  <div className="my-2.5">
                    <div className="text-2xl font-black font-mono tabular-nums text-slate-900 tracking-tight">
                      {loadingTab && !overview ? '—' : formatInr(overview?.stats.totalDepositsInr ?? 0)}
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 border-t border-slate-100 pt-2.5">
                    <span>FamGateway Neon Ledger</span>
                    <span className="font-semibold text-slate-700">{overview?.stats.totalUsers ?? 0} customers</span>
                  </div>
                </div>

                {/* 2. Gross Margin */}
                <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
                    <span>Gross Margin</span>
                    <div className="p-1.5 rounded-lg bg-indigo-50 text-indigo-700">
                      <TrendingUp className="h-4 w-4" />
                    </div>
                  </div>
                  <div className="my-2.5">
                    <div className="text-2xl font-black font-mono tabular-nums text-slate-900 tracking-tight">
                      {loadingTab && !overview ? '—' : formatInr(overview?.stats.grossMarginInr ?? 0)}
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 border-t border-slate-100 pt-2.5">
                    <span>Rev {formatInr(overview?.stats.totalRevenueInr ?? 0)}</span>
                    <span className="font-semibold text-indigo-700">
                      {(overview?.stats.totalRevenueInr ?? 0) > 0
                        ? `${Math.round(((overview?.stats.grossMarginInr ?? 0) / (overview?.stats.totalRevenueInr ?? 1)) * 100)}% margin`
                        : '0% margin'}
                    </span>
                  </div>
                </div>

                {/* 3. Estimated Net Profit */}
                <div className="bg-gradient-to-br from-emerald-50/50 via-white to-white border border-emerald-200/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
                    <span className="font-semibold text-emerald-900">Estimated Net Profit</span>
                    <div className="p-1.5 rounded-lg bg-emerald-100 text-emerald-800">
                      <DollarSign className="h-4 w-4" />
                    </div>
                  </div>
                  <div className="my-2.5">
                    <div className="text-2xl font-black font-mono tabular-nums text-emerald-950 tracking-tight">
                      {loadingTab && !overview ? '—' : formatInr(overview?.stats.netProfitInr ?? 0)}
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-emerald-800/80 border-t border-emerald-100 pt-2.5">
                    <span>Net Operating P&amp;L</span>
                    <span className="font-semibold">After all deductions</span>
                  </div>
                </div>

                {/* 4. Orders Dispatched */}
                <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
                    <span>Total Orders</span>
                    <div className="p-1.5 rounded-lg bg-violet-50 text-violet-700">
                      <ListOrdered className="h-4 w-4" />
                    </div>
                  </div>
                  <div className="my-2.5">
                    <div className="text-2xl font-black font-mono tabular-nums text-slate-900 tracking-tight">
                      {loadingTab && !overview ? '—' : (overview?.stats.totalOrders ?? 0)}
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 border-t border-slate-100 pt-2.5">
                    <span>Wallet Deductions</span>
                    <span className="font-semibold text-slate-700">{formatInr(overview?.stats.totalOrderSpendingInr ?? 0)}</span>
                  </div>
                </div>
              </div>

              {/* Operations & Attention Queue */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Operations Queue &amp; Attention Items
                  </h3>
                  <span className="text-[11px] text-slate-400">Click any card to resolve</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
                  {/* Unpaid QR Sessions */}
                  <button
                    type="button"
                    onClick={() => {
                      setPaymentSubTab('sessions');
                      setTab('payments');
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
                      (overview?.stats.unpaidQrSessions ?? 0) > 0
                        ? 'bg-amber-50/80 border-amber-200 text-amber-950 hover:bg-amber-100/80'
                        : 'bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold">Uncredited QR</span>
                      <Wallet className="h-3.5 w-3.5 opacity-70" />
                    </div>
                    <div className="text-xl font-black font-mono tabular-nums mt-2">
                      {overview?.stats.unpaidQrSessions ?? 0}
                    </div>
                    <div className="text-[10px] opacity-80 mt-1 truncate">
                      {(overview?.stats.unpaidQrSessions ?? 0) > 0 ? 'Needs verification' : 'All clear'}
                    </div>
                  </button>

                  {/* Pending Orders */}
                  <button
                    type="button"
                    onClick={() => {
                      setOrderStatusFilter('Pending');
                      setTab('orders');
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
                      (overview?.stats.pendingOrders ?? 0) > 0
                        ? 'bg-indigo-50/80 border-indigo-200 text-indigo-950 hover:bg-indigo-100/80'
                        : 'bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold">Pending Queue</span>
                      <Clock className="h-3.5 w-3.5 opacity-70" />
                    </div>
                    <div className="text-xl font-black font-mono tabular-nums mt-2">
                      {overview?.stats.pendingOrders ?? 0}
                    </div>
                    <div className="text-[10px] opacity-80 mt-1 truncate">
                      {(overview?.stats.pendingOrders ?? 0) > 0 ? 'Awaiting dispatch' : 'Queue idle'}
                    </div>
                  </button>

                  {/* Failed Orders */}
                  <button
                    type="button"
                    onClick={() => {
                      setOrderStatusFilter('Failed');
                      setTab('orders');
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
                      (overview?.stats.failedOrders ?? 0) > 0
                        ? 'bg-rose-50/80 border-rose-200 text-rose-950 hover:bg-rose-100/80'
                        : 'bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold">Failed Dispatches</span>
                      <AlertTriangle className="h-3.5 w-3.5 opacity-70" />
                    </div>
                    <div className="text-xl font-black font-mono tabular-nums mt-2">
                      {overview?.stats.failedOrders ?? 0}
                    </div>
                    <div className="text-[10px] opacity-80 mt-1 truncate">
                      {(overview?.stats.failedOrders ?? 0) > 0 ? 'Requires review' : 'No errors'}
                    </div>
                  </button>

                  {/* Open Tickets */}
                  <button
                    type="button"
                    onClick={() => {
                      setSupportSubTab('tickets');
                      setTab('tickets');
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
                      (overview?.stats.openTickets ?? 0) > 0
                        ? 'bg-violet-50/80 border-violet-200 text-violet-950 hover:bg-violet-100/80'
                        : 'bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold">Open Tickets</span>
                      <MessageSquare className="h-3.5 w-3.5 opacity-70" />
                    </div>
                    <div className="text-xl font-black font-mono tabular-nums mt-2">
                      {overview?.stats.openTickets ?? 0}
                    </div>
                    <div className="text-[10px] opacity-80 mt-1 truncate">
                      {(overview?.stats.openTickets ?? 0) > 0 ? 'Awaiting staff reply' : 'All resolved'}
                    </div>
                  </button>

                  {/* Inquiries */}
                  <button
                    type="button"
                    onClick={() => {
                      setSupportSubTab('inquiries');
                      setTab('tickets');
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
                      (overview?.stats.newInquiries ?? 0) > 0
                        ? 'bg-sky-50/80 border-sky-200 text-sky-950 hover:bg-sky-100/80'
                        : 'bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold">New Inquiries</span>
                      <Inbox className="h-3.5 w-3.5 opacity-70" />
                    </div>
                    <div className="text-xl font-black font-mono tabular-nums mt-2">
                      {overview?.stats.newInquiries ?? 0}
                    </div>
                    <div className="text-[10px] opacity-80 mt-1 truncate">
                      {(overview?.stats.newInquiries ?? 0) > 0 ? 'Contact submissions' : 'None pending'}
                    </div>
                  </button>
                </div>
              </div>

              {/* Secondary Financial Ledger Breakdown */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Wallet Liability &amp; Operating Expenses
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs">
                    <div className="text-xs text-slate-500 font-medium">Customer Wallet Liability</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                      {formatInr(overview?.stats.totalWalletLiabilityInr ?? 0)}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      Unspent customer balances across {overview?.stats.totalUsers ?? 0} users
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs">
                    <div className="text-xs text-slate-500 font-medium">Wholesale Provider Cost</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                      {formatInr(overview?.stats.totalProviderCostInr ?? 0)}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      Logged FX supplier costs from upstream provider
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs">
                    <div className="text-xs text-slate-500 font-medium">Promo Bonuses Granted</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                      {formatInr(overview?.stats.promoBonusesInr ?? 0)}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      Deposit tier bonus credits applied to accounts
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs">
                    <div className="text-xs text-slate-500 font-medium">Operating &amp; Gateway Fees</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                      {formatInr((overview?.stats.gatewayFeesInr ?? 0) + (overview?.stats.otherExpensesInr ?? 0))}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      Gateway fees + business expenses recorded
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Upstream Provider Card */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-slate-900">Upstream Provider Status</h2>
                    <span
                      className={`px-2.5 py-0.5 rounded border text-xs font-semibold ${
                        overview?.providerConfigured
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {overview?.providerConfigured ? 'Key Configured' : 'Key Missing'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Orders placed on active catalog items dispatch server-to-server to <span className="font-mono">configured upstream API v2</span> using the server-side <span className="font-mono">provider API key</span> environment variable.
                  </p>
                  <div className="border-t border-slate-100 pt-3 flex items-center justify-between gap-4">
                    <span className="text-xs font-semibold text-slate-500 shrink-0">Live Provider Account Balance</span>
                    <span className="font-mono tabular-nums text-sm font-bold text-slate-900 text-right">
                      {overview?.providerBalance
                        ? `${overview.providerBalance.balance.toFixed(2)} ${overview.providerBalance.currency}`
                        : overview?.providerError
                          ? overview.providerError
                          : 'Not configured here'}
                    </span>
                  </div>
                  <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-[11px] text-slate-600 leading-relaxed">
                    <strong className="text-slate-800">Merchant Settlement Note:</strong> FamGateway does not expose bank settlement reports via API. Reconcile actual bank payouts manually inside your FamGateway merchant dashboard.
                  </div>
                </div>

                {/* Production Integration & Webhook Checklist */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <h2 className="text-base font-bold text-slate-900">Production Configuration & Checklist</h2>
                  <div className="divide-y divide-slate-100 text-xs">
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium flex items-center gap-1.5">
                        <Database className="h-3.5 w-3.5 text-slate-400" />
                        <span>Neon PostgreSQL (<code className="font-mono text-[11px]">DATABASE_URL</code>)</span>
                      </span>
                      <span className={`font-semibold ${overview?.databaseConfigured ? 'text-emerald-700' : 'text-red-700'}`}>
                        {overview?.databaseConfigured ? 'Connected' : 'Not Configured'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium flex items-center gap-1.5">
                        <DollarSign className="h-3.5 w-3.5 text-slate-400" />
                        <span>FamGateway (<code className="font-mono text-[11px]">FAMGATEWAY_API_KEY</code>)</span>
                      </span>
                      <span className={`font-semibold ${overview?.famgatewayConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {overview?.famgatewayConfigured ? 'Configured' : 'Missing Key'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-slate-400" />
                        <span>Scheduled Cron Sync (<code className="font-mono text-[11px]">CRON_SECRET</code>)</span>
                      </span>
                      <span className={`font-semibold ${overview?.cronConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {overview?.cronConfigured ? 'Configured' : 'Not Set'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium">FX Rates (to INR)</span>
                      <span className="font-mono text-slate-900 font-semibold">
                        1 USD = ₹{fxRates.USD} · 1 EUR = ₹{fxRates.EUR}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium">Canonical Primary Domain</span>
                      <span className="font-mono text-slate-900 font-semibold truncate">
                        {overview?.canonicalAppUrl ?? 'https://smm-panel-beta-tan.vercel.app'}
                      </span>
                    </div>
                    <div className="py-2 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-600 font-medium">FamGateway Webhook Endpoint</span>
                        <button
                          type="button"
                          onClick={() => setTab('payments')}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-700 hover:text-violet-900 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <span>Open Live Health Tools</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 px-2.5 py-1.5 rounded bg-slate-50 border border-slate-200 font-mono text-[11px] text-slate-800 truncate">
                          {webhookUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopy('webhook', webhookUrl)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer shrink-0"
                        >
                          {copiedKey === 'webhook' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Business Expenses & Gateway Fees Tracker */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Business Expenses &amp; Gateway Fees</h2>
                  <p className="text-xs text-slate-500">
                    Record payment gateway fees, provider top-ups, and operating expenses to calculate accurate Net Profit.
                  </p>
                </div>
                {canManageExpenses && (
                <form onSubmit={handleAddExpense} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs items-end">
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Category</span>
                    <select
                      value={expCategory}
                      onChange={(e) => setExpCategory(e.target.value as BusinessExpenseCategory)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white"
                    >
                      <option value="gateway_fee">Gateway Fee</option>
                      <option value="provider_topup">Provider Top-up</option>
                      <option value="operating_expense">Operating Expense</option>
                      <option value="other">Other Expense</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Amount (INR)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={expAmount}
                      onChange={(e) => setExpAmount(e.target.value)}
                      placeholder="e.g. 150.00"
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Description</span>
                    <input
                      type="text"
                      required
                      value={expDesc}
                      onChange={(e) => setExpDesc(e.target.value)}
                      placeholder="FamGateway fee / Vercel / etc."
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Reference (opt.)</span>
                    <input
                      type="text"
                      value={expRef}
                      onChange={(e) => setExpRef(e.target.value)}
                      placeholder="Invoice / UTR"
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 font-mono"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={savingExpense}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{savingExpense ? 'Saving...' : 'Log Expense'}</span>
                  </button>
                </form>
                )}

                {expenses.length > 0 && (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3">Description</th>
                          <th className="py-2 px-3">Ref</th>
                          <th className="py-2 px-3 text-right">Amount</th>
                          <th className="py-2 px-3">By</th>
                          <th className="py-2 px-3 text-right">Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {expenses.slice(0, 15).map((exp) => (
                          <tr key={exp.id}>
                            <td className="py-2 px-3 font-mono text-[11px] font-semibold text-slate-700">{exp.category}</td>
                            <td className="py-2 px-3 text-slate-800">{exp.description}</td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-500">{exp.referenceId || '—'}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 tabular-nums">{formatInr(exp.amountInr)}</td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-500">{exp.recordedBy}</td>
                            <td className="py-2 px-3 text-right font-mono text-[11px] text-slate-500">{formatDateTime(exp.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* TAB 2: ORDERS & SYNC */}
          {tab === 'orders' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Customer Orders & Provider Sync</h2>
                  <p className="text-xs text-slate-500">
                    Reconcile statuses from provider, retry failed dispatches, inspect order history, or apply explicit manual wallet adjustments.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                {canManageOrders && (
                  <>
                  <button
                    type="button"
                    onClick={() => void handleProcessDueBatches()}
                    disabled={processingBatches || !providerConfigured}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    <Layers className={`h-3.5 w-3.5 ${processingBatches ? 'animate-pulse text-violet-600' : 'text-slate-600'}`} />
                    <span>{processingBatches ? 'Processing Batches...' : 'Process Due Batches'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSyncOrders()}
                    disabled={syncingBatch || !providerConfigured}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingBatch ? 'animate-spin' : ''}`} />
                    <span>{syncingBatch ? 'Syncing Provider...' : 'Sync All with Provider'}</span>
                  </button>
                  </>
                )}
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Tip: For automatic minute-level batch pacing, schedule an external cron ping to <code className="font-mono text-slate-700">/api/cron/sync-orders</code> every 1–5 minutes with your <code className="font-mono text-slate-700">CRON_SECRET</code> bearer header.
              </p>

              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={orderQuery}
                    onChange={(e) => setOrderQuery(e.target.value)}
                    placeholder="Search order #, buyer email, UID, service, Provider ID, link..."
                    className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-violet-600"
                  />
                </div>
                <select
                  value={orderStatusFilter}
                  onChange={(e) => setOrderStatusFilter(e.target.value as 'All' | OrderStatus)}
                  aria-label="Filter orders by status"
                  className="px-3 py-2 rounded-lg border border-slate-200 text-sm bg-white"
                >
                  <option value="All">All Statuses</option>
                  <option value="Pending">Pending</option>
                  <option value="Processing">Processing</option>
                  <option value="In Progress">In Progress</option>
                  <option value="Completed">Completed</option>
                  <option value="Partial">Partial</option>
                  <option value="Cancelled">Cancelled</option>
                  <option value="Failed">Failed</option>
                </select>
              </div>

              {filteredOrders.length === 0 ? (
                <div className="py-12 text-center border border-dashed border-slate-200 rounded-xl">
                  <p className="text-sm font-semibold text-slate-700">No matching orders found.</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Orders placed by customers will appear here with provider cost and Provider ID tracking.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-2.5 pr-3">Order</th>
                        <th className="py-2.5 pr-3">Buyer</th>
                        <th className="py-2.5 pr-3">Service & Link</th>
                        <th className="py-2.5 pr-3">Provider</th>
                        <th className="py-2.5 pr-3 text-right">Qty</th>
                        <th className="py-2.5 pr-3 text-right">Charge</th>
                        <th className="py-2.5 pr-3 text-right">Cost / Profit</th>
                        <th className="py-2.5 pr-3">Status</th>
                        <th className="py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredOrders.map((o) => {
                        const profit = o.profitInr ?? o.chargeInr - (o.providerCostInr ?? 0);
                        return (
                          <tr key={o.id} className="hover:bg-slate-50/70 align-top">
                            <td className="py-3 pr-3 font-mono tabular-nums">
                              <div className="font-bold text-slate-900">#{o.id}</div>
                              <div className="text-[11px] text-slate-400 whitespace-nowrap">
                                {formatDateTime(o.createdAt)}
                              </div>
                            </td>
                            <td className="py-3 pr-3 max-w-[190px]">
                              <div
                                className="font-semibold text-slate-900 truncate"
                                title={o.customerEmail || o.uid || 'Unknown buyer'}
                              >
                                {o.customerEmail || 'Email unavailable'}
                              </div>
                              <div
                                className="text-[11px] text-slate-500 font-mono truncate"
                                title={o.uid}
                              >
                                {o.uid || '—'}
                              </div>
                            </td>
                            <td className="py-3 pr-3 max-w-[230px]">
                              <div className="font-semibold text-slate-900 truncate" title={o.serviceName}>
                                #{o.serviceId} {o.serviceName}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono truncate" title={o.link}>
                                {o.link}
                              </div>
                              {o.failureReason && (
                                <div className="mt-1 text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-1.5 py-0.5">
                                  {o.failureReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 pr-3 font-mono">
                              <div className="text-slate-800 font-semibold">
                                {o.providerOrderId ? `Provider #${o.providerOrderId}` : 'Unlinked'}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {o.dispatchStatus ?? 'pending_dispatch'}
                                {o.providerRawStatus ? ` · ${o.providerRawStatus}` : ''}
                              </div>
                              {o.lastSyncError && (
                                <div className="text-[10px] text-amber-700 truncate max-w-[160px]" title={o.lastSyncError}>
                                  Sync err ({o.syncAttempts ?? 0}): {o.lastSyncError}
                                </div>
                              )}
                            </td>
                            <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-700">
                              <div>{o.quantity.toLocaleString()}</div>
                              <div className="text-[11px] text-slate-500">
                                Rem: {(o.status === 'Completed' ? 0 : o.remains).toLocaleString()}
                              </div>
                            </td>
                            <td className="py-3 pr-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                              {formatInr(o.chargeInr)}
                            </td>
                            <td className="py-3 pr-3 text-right font-mono tabular-nums">
                              <div className="text-slate-600">{formatInr(o.providerCostInr ?? 0)}</div>
                              {o.providerCurrency && o.providerCurrency !== 'INR' && (
                                <div className="text-[10px] text-slate-400">
                                  {o.providerCostRaw ?? 0} {o.providerCurrency} @ ₹{o.exchangeRateToInr ?? fxRates.USD}
                                </div>
                              )}
                              <div className={profit >= 0 ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                                {formatInr(profit)}
                              </div>
                            </td>
                            <td className="py-3 pr-3">
                              <span className={`inline-block px-2 py-0.5 rounded border font-semibold ${orderStatusStyle(o.status)}`}>
                                {o.status}
                              </span>
                              {o.deliveryCurve && (
                                <div className="mt-1 text-[10px] font-semibold text-violet-700 whitespace-nowrap">
                                  Chart: {getDeliveryCurveProfile(o.deliveryCurve).shortLabel}
                                </div>
                              )}
                              {o.batchSummary && o.batchSummary.totalBatches > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenOrderBatches(o)}
                                  className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                                >
                                  <Layers className="h-2.5 w-2.5" />
                                  <span>
                                    Batches {o.batchSummary.completed}/{o.batchSummary.totalBatches}
                                    {o.batchSummary.scheduled > 0 ? ` · ${o.batchSummary.scheduled} queued` : ''}
                                  </span>
                                </button>
                              )}
                            </td>
                            <td className="py-3 text-right whitespace-nowrap space-x-1">
                              {o.batchSummary && o.batchSummary.totalBatches > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenOrderBatches(o)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold cursor-pointer"
                                >
                                  <Layers className="h-3 w-3" />
                                  <span>Batches</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleOpenOrderHistory(o)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                              >
                                <History className="h-3 w-3" />
                                <span>History</span>
                              </button>
                              {canManageOrders && o.providerOrderId && providerConfigured && o.status !== 'Completed' && o.status !== 'Cancelled' && o.status !== 'Failed' && (
                                <button
                                  type="button"
                                  onClick={() => handleSyncOrders(o.id)}
                                  disabled={actingOrderId === o.id}
                                  className="px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                                >
                                  Sync
                                </button>
                              )}
                              {canManageOrders && !o.providerOrderId && providerConfigured && o.status !== 'Cancelled' && (
                                <button
                                  type="button"
                                  onClick={() => handleRetryDispatch(o.id)}
                                  disabled={actingOrderId === o.id}
                                  className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold cursor-pointer"
                                >
                                  Dispatch
                                </button>
                              )}
                              {canManageOrders && (
                                <button
                                  type="button"
                                  onClick={() => openEditOrderModal(o)}
                                  className="px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                                >
                                  Edit
                                </button>
                              )}
                              {canAddFunds && o.uid && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openManualAdjustmentModal({
                                      uid: o.uid!,
                                      orderId: o.id,
                                      suggestedAmount: String(o.chargeInr),
                                      reason: `Manual review adjustment for Order #${o.id}`,
                                    })
                                  }
                                  className="px-2 py-1 rounded border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 font-semibold cursor-pointer"
                                >
                                  {isOwner ? 'Adjust' : 'Adjust (≤₹100)'}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Edit Order Modal / Inline Panel */}
              {editingOrder && (
                <form
                  onSubmit={handleSaveOrderEdit}
                  className="border border-slate-300 bg-slate-50 rounded-xl p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900">
                      Edit Order #{editingOrder.id} ({editingOrder.serviceName})
                    </h3>
                    <button
                      type="button"
                      onClick={() => setEditingOrder(null)}
                      aria-label="Close order editor"
                      className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <label className="space-y-1">
                      <span className="font-semibold text-slate-700">Order Status</span>
                      <select
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as OrderStatus)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white"
                      >
                        {(['Pending', 'In Progress', 'Processing', 'Completed', 'Partial', 'Cancelled', 'Failed'] as OrderStatus[]).map((st) => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold text-slate-700">Dispatch Status</span>
                      <select
                        value={editDispatchStatus}
                        onChange={(e) => setEditDispatchStatus(e.target.value as OrderDispatchStatus)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white"
                      >
                        {(['pending_dispatch', 'dispatched', 'dispatch_failed', 'synced', 'manual'] as OrderDispatchStatus[]).map((ds) => (
                          <option key={ds} value={ds}>{ds}</option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold text-slate-700">Provider Order ID</span>
                      <input
                        type="text"
                        value={editProviderOrderId}
                        onChange={(e) => setEditProviderOrderId(e.target.value)}
                        placeholder="e.g. 884122"
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold text-slate-700">Provider Cost (INR)</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={editProviderCostInr}
                        onChange={(e) => setEditProviderCostInr(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-mono"
                      />
                    </label>
                  </div>
                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-slate-700">Failure / Operator Note</span>
                    <input
                      type="text"
                      value={editFailureReason}
                      onChange={(e) => setEditFailureReason(e.target.value)}
                      placeholder="Optional note or error reason"
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white"
                    />
                  </label>
                  <div className="flex items-center gap-2 justify-end">
                    <button
                      type="button"
                      onClick={() => setEditingOrder(null)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingOrderEdit}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>{savingOrderEdit ? 'Saving...' : 'Save Order'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* TAB 3: CUSTOMERS & WALLETS */}
          {tab === 'customers' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 xl:grid-cols-[1.5fr_1fr] gap-6 items-start">
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">Customer Accounts</h2>
                      <p className="text-xs text-slate-500">
                        {isOwner
                          ? 'Click any customer or press Add Funds to credit their wallet (OTP required).'
                          : 'Admins can add up to ₹100 per transaction (OTP required). Only the owner can add more than ₹100.'}
                      </p>
                    </div>
                    <div className="relative w-full sm:w-64">
                      <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={customerQuery}
                        onChange={(e) => setCustomerQuery(e.target.value)}
                        placeholder="Filter by UID or email..."
                        className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs"
                      />
                    </div>
                  </div>

                  {filteredCustomers.length === 0 ? (
                    <p className="text-xs text-slate-500 py-8 text-center">No customer wallets found yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                            <th className="py-2 pr-3">Customer</th>
                            <th className="py-2 pr-3 text-right">Balance</th>
                            <th className="py-2 pr-3 text-right">Spent</th>
                            <th className="py-2 pr-3 text-right">Orders</th>
                            <th className="py-2 pr-3 text-right">Updated</th>
                            <th className="py-2 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredCustomers.map((c) => {
                            const selected = adjustUid.trim() === c.uid;
                            return (
                            <tr
                              key={c.uid}
                              onClick={() => {
                                setAdjustUid(c.uid);
                                setAdjustConfirmed(false);
                              }}
                              className={`hover:bg-violet-50/50 cursor-pointer ${selected ? 'bg-violet-50/70' : ''}`}
                            >
                              <td className="py-2.5 pr-3">
                                <div className="font-semibold text-slate-900">{c.email || 'Email not recorded'}</div>
                                <div className="font-mono text-[11px] text-slate-500">{c.uid}</div>
                              </td>
                              <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-bold text-slate-900">
                                {formatInr(c.balanceInr)}
                              </td>
                              <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600">
                                {formatInr(c.spentInr)}
                              </td>
                              <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600">
                                {c.totalOrders}
                              </td>
                              <td className="py-2.5 pr-3 text-right font-mono text-[11px] text-slate-500">
                                {formatDateTime(c.updatedAt)}
                              </td>
                              <td className="py-2.5 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setAdjustUid(c.uid);
                                    if (!adjustReason.trim()) {
                                      setAdjustReason(isOwner ? 'Owner manual fund deposit' : 'Admin manual fund deposit (≤₹100)');
                                    }
                                    setAdjustConfirmed(false);
                                    setAdjustIdempotencyKey(generateIdempotencyKey('cust'));
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold hover:bg-emerald-100 cursor-pointer"
                                >
                                  <Plus className="h-3 w-3" />
                                  <span>Add Funds</span>
                                </button>
                              </td>
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {canAddFunds ? (
                <form onSubmit={handleAdjustWallet} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                        <Wallet className="h-4 w-4 text-emerald-600" />
                        <span>Add Funds to Customer</span>
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {isOwner
                          ? 'Requires double confirmation and a 6-digit OTP sent to your email.'
                          : `Admin limit: max ₹${STAFF_MAX_FUND_ADD_INR} per transaction. Requires a 6-digit confirmation OTP.`}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold shrink-0 ${
                        isOwner
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-amber-50 border-amber-200 text-amber-800'
                      }`}
                    >
                      <ShieldCheck className="h-3 w-3" />
                      {isOwner ? 'Owner' : `Admin · ≤₹${STAFF_MAX_FUND_ADD_INR}`}
                    </span>
                  </div>

                  {(() => {
                    const matched = customers.find((c) => c.uid === adjustUid.trim());
                    return matched ? (
                      <div className="rounded-xl bg-violet-50 border border-violet-200 px-3 py-2.5 text-xs flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-violet-950 truncate">{matched.email || 'Email not recorded'}</div>
                          <div className="font-mono text-[10px] text-violet-700 truncate">{matched.uid}</div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[10px] text-violet-700 font-semibold">Current</div>
                          <div className="font-mono font-extrabold text-violet-950">{formatInr(matched.balanceInr)}</div>
                        </div>
                      </div>
                    ) : null;
                  })()}

                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-slate-700">Customer Firebase UID</span>
                    <input
                      type="text"
                      required
                      value={adjustUid}
                      onChange={(e) => setAdjustUid(e.target.value)}
                      placeholder="Select row or paste UID"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono text-xs"
                    />
                  </label>

                  <div className="space-y-1.5 text-xs">
                    <label className="block space-y-1">
                      <span className="font-semibold text-slate-700">
                        Amount to Add (INR){!isOwner ? ` — Max ₹${STAFF_MAX_FUND_ADD_INR}` : ''}
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min={!isOwner ? '0.01' : undefined}
                        max={!isOwner ? String(STAFF_MAX_FUND_ADD_INR) : undefined}
                        required
                        value={adjustAmount}
                        onChange={(e) => setAdjustAmount(e.target.value)}
                        placeholder={isOwner ? 'e.g. 250 (or -100 to deduct)' : `Up to ₹${STAFF_MAX_FUND_ADD_INR}`}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono text-xs"
                      />
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {(isOwner ? [50, 100, 250, 500, 1000] : [20, 50, 100]).map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setAdjustAmount(String(preset))}
                          className={`px-2.5 py-1 rounded-md border font-mono text-[11px] font-bold cursor-pointer ${
                            adjustAmount === String(preset)
                              ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                              : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-emerald-300'
                          }`}
                        >
                          +₹{preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <label className="block space-y-1">
                      <span className="font-semibold text-slate-700">Order ID (opt.)</span>
                      <input
                        type="number"
                        value={adjustOrderId}
                        onChange={(e) => setAdjustOrderId(e.target.value)}
                        placeholder="e.g. 104"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono text-xs"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-semibold text-slate-700">Ticket ID (opt.)</span>
                      <input
                        type="number"
                        value={adjustTicketId}
                        onChange={(e) => setAdjustTicketId(e.target.value)}
                        placeholder="e.g. 12"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono text-xs"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-slate-700">Audit Reason</span>
                    <textarea
                      rows={2}
                      required
                      value={adjustReason}
                      onChange={(e) => setAdjustReason(e.target.value)}
                      placeholder="Deposit credit / UPI reconciliation / support resolution..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-700">Idempotency Key (prevents duplicates)</span>
                      <button
                        type="button"
                        onClick={() => setAdjustIdempotencyKey(generateIdempotencyKey('cust'))}
                        className="text-[11px] font-semibold text-violet-700 hover:underline cursor-pointer"
                      >
                        Regenerate
                      </button>
                    </div>
                    <input
                      type="text"
                      required
                      value={adjustIdempotencyKey}
                      onChange={(e) => setAdjustIdempotencyKey(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg border border-slate-200 font-mono text-[11px]"
                    />
                  </label>

                  <label className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={adjustConfirmed}
                      onChange={(e) => setAdjustConfirmed(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>I verified this customer account and authorized this wallet credit/adjustment.</span>
                  </label>

                  <button
                    type="submit"
                    disabled={adjustingWallet || !adjustConfirmed}
                    className="w-full py-2.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                  >
                    {adjustingWallet ? 'Sending OTP...' : 'Review & Send OTP'}
                  </button>
                </form>
                ) : (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 text-xs text-slate-600 space-y-1.5 flex flex-col justify-center">
                    <div className="font-bold text-slate-900 flex items-center gap-1.5">
                      <Lock className="h-4 w-4 text-slate-500" />
                      <span>Read-Only Customers Access</span>
                    </div>
                    <p>
                      Your admin role can view customer accounts and history, but adding or adjusting wallet funds requires the <strong>Add Funds (≤₹100)</strong> permission from the owner.
                    </p>
                  </div>
                )}
              </div>

              {/* Manual Adjustments Audit Table */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="text-base font-bold text-slate-900">Manual Adjustments Audit History (Append-Only)</h2>
                {manualAdjustments.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No manual wallet adjustments recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                          <th className="py-2 pr-3">Ref / Idempotency</th>
                          <th className="py-2 pr-3">Customer UID</th>
                          <th className="py-2 pr-3">Linked</th>
                          <th className="py-2 pr-3 text-right">Amount</th>
                          <th className="py-2 pr-3">Reason</th>
                          <th className="py-2 pr-3">Operator</th>
                          <th className="py-2 text-right">Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {manualAdjustments.map((adj) => (
                          <tr key={adj.adjustmentId}>
                            <td className="py-2 pr-3 font-mono text-[11px]">
                              <div className="font-bold text-slate-900">{adj.adjustmentId}</div>
                              <div className="text-slate-400 truncate max-w-[140px]" title={adj.idempotencyKey}>{adj.idempotencyKey}</div>
                            </td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-slate-600">{adj.uid}</td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">
                              {adj.orderId ? `Ord #${adj.orderId}` : '—'}
                              {adj.ticketId ? ` · Tkt #${adj.ticketId}` : ''}
                            </td>
                            <td className={`py-2 pr-3 text-right font-mono font-bold tabular-nums ${adj.deltaInr >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                              {adj.deltaInr >= 0 ? '+' : '-'}{formatInr(Math.abs(adj.deltaInr))}
                            </td>
                            <td className="py-2 pr-3 text-slate-700 max-w-xs truncate" title={adj.reason}>{adj.reason}</td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-slate-600">{adj.actorEmail}</td>
                            <td className="py-2 text-right font-mono text-[11px] text-slate-500">{formatDateTime(adj.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: PAYMENTS & LEDGER */}
          {tab === 'payments' && (
            <div className="space-y-4">
              {/* Gateway & Webhook Health Diagnostics */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-violet-600 shrink-0" />
                      <h2 className="text-base font-bold text-slate-900">Gateway &amp; Webhook Health Diagnostics</h2>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Verify live FamGateway API connectivity, HMAC webhook signature handling, and inspect any external order ID with zero balance side effects.
                      {diagnostics?.checkedAt ? (
                        <span className="font-mono text-[11px] text-slate-600">
                          {' '}· Last tested {formatDateTime(diagnostics.checkedAt)}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRunGatewayDiagnostics}
                    disabled={runningHealthTest}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {runningHealthTest ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Activity className="h-3.5 w-3.5" />
                    )}
                    <span>{runningHealthTest ? 'Running Live Probes…' : 'Test Gateway & Webhook'}</span>
                  </button>
                </div>

                {/* 4-column Telemetry & Status Summary */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1 border-t border-slate-100">
                  <div className="pt-2 space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">FamGateway API</div>
                    {diagnostics ? (
                      <div className={`flex items-center gap-1.5 text-xs font-bold ${
                        diagnostics.gateway.configured && diagnostics.gateway.reachable && diagnostics.gateway.apiKeyAccepted
                          ? 'text-emerald-700'
                          : 'text-red-700'
                      }`}>
                        {diagnostics.gateway.configured && diagnostics.gateway.reachable && diagnostics.gateway.apiKeyAccepted ? (
                          <Check className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>
                          {!diagnostics.gateway.configured
                            ? 'Key Missing'
                            : !diagnostics.gateway.reachable
                              ? 'Unreachable'
                              : !diagnostics.gateway.apiKeyAccepted
                                ? 'Key Rejected'
                                : 'Ready'}
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500 font-medium">
                          · {diagnostics.gateway.latencyMs}ms
                        </span>
                      </div>
                    ) : (
                      <div className={`flex items-center gap-1.5 text-xs font-semibold ${
                        famgatewayConfiguredFlag === false ? 'text-amber-700' : 'text-slate-700'
                      }`}>
                        <span>{famgatewayConfiguredFlag === false ? 'Missing API Key' : 'Key Set · Not Probed'}</span>
                      </div>
                    )}
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                      {diagnostics
                        ? `HTTP ${diagnostics.gateway.httpStatus ?? 'ERR'}`
                        : 'Click Test to verify live key'}
                    </div>
                  </div>

                  <div className="pt-2 space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Webhook Endpoint</div>
                    {diagnostics ? (
                      <div className={`flex items-center gap-1.5 text-xs font-bold ${
                        diagnostics.webhook.signatureVerified && diagnostics.webhook.reachable
                          ? 'text-emerald-700'
                          : 'text-red-700'
                      }`}>
                        {diagnostics.webhook.signatureVerified && diagnostics.webhook.reachable ? (
                          <Check className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>
                          {diagnostics.webhook.signatureVerified && diagnostics.webhook.reachable
                            ? 'HMAC + HTTP 200'
                            : !diagnostics.webhook.signatureVerified
                              ? 'HMAC Check Failed'
                              : 'Endpoint Error'}
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500 font-medium">
                          · {diagnostics.webhook.latencyMs}ms
                        </span>
                      </div>
                    ) : (
                      <div className="text-xs font-semibold text-slate-700">Raw-Body HMAC Ready</div>
                    )}
                    <div className="text-[11px] text-slate-500 font-mono truncate" title={diagnostics?.webhook.url || canonicalWebhookUrl || webhookUrl}>
                      {diagnostics?.webhook.url || canonicalWebhookUrl || webhookUrl}
                    </div>
                  </div>

                  <div className="pt-2 space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Webhook Credits</div>
                    <div className="text-sm font-bold font-mono tabular-nums text-slate-900">
                      {paymentTelemetry?.webhookCreditCount ?? ledger.filter((l) => l.source === 'webhook').length}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {paymentTelemetry?.lastWebhookCreditAt
                        ? `Last ${formatDateTime(paymentTelemetry.lastWebhookCreditAt)}`
                        : 'No webhook credits yet'}
                    </div>
                  </div>

                  <div className="pt-2 space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Auto-Poll Credits</div>
                    <div className="text-sm font-bold font-mono tabular-nums text-slate-900">
                      {paymentTelemetry?.pollCreditCount ?? ledger.filter((l) => l.source === 'poll').length}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {paymentTelemetry?.lastPollCreditAt
                        ? `Last ${formatDateTime(paymentTelemetry.lastPollCreditAt)}`
                        : 'No fallback poll credits yet'}
                    </div>
                  </div>
                </div>

                {diagnosticsError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
                      <span>{diagnosticsError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleRunGatewayDiagnostics}
                      className="px-2.5 py-1 rounded border border-red-300 bg-white text-red-800 font-semibold hover:bg-red-100 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {diagnostics && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200 text-xs">
                    <div className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
                      <div className="font-semibold text-slate-800">
                        FamGateway Verify API
                        <span className="font-mono font-normal text-slate-500">
                          {' '}· HTTP {diagnostics.gateway.httpStatus ?? 'ERR'} · {diagnostics.gateway.latencyMs}ms
                        </span>
                      </div>
                      <div className="text-slate-700">{diagnostics.gateway.message}</div>
                    </div>
                    <div className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
                      <div className="font-semibold text-slate-800">
                        Live Signed Webhook Probe
                        <span className="font-mono font-normal text-slate-500">
                          {' '}· HTTP {diagnostics.webhook.httpStatus ?? 'ERR'} · {diagnostics.webhook.latencyMs}ms · DB {diagnostics.webhook.dbLookupOk ? 'OK' : 'FAIL'}
                        </span>
                      </div>
                      <div className="text-slate-700">{diagnostics.webhook.message}</div>
                    </div>
                  </div>
                )}

                {/* Direct FamGateway Order Lookup Inspector */}
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <form onSubmit={handleLookupGatewayOrder} className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <div className="relative flex-1 max-w-lg">
                      <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={lookupOrderId}
                        onChange={(e) => setLookupOrderId(e.target.value)}
                        placeholder="Inspect FamGateway external order ID (e.g. FG173520...)"
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-violet-600"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={lookingUpOrder || !lookupOrderId.trim()}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {lookingUpOrder ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                      <span>{lookingUpOrder ? 'Fetching…' : 'Fetch Status'}</span>
                    </button>
                  </form>

                  {lookupError && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-900 flex items-center justify-between gap-2">
                      <span>{lookupError}</span>
                      <button
                        type="button"
                        onClick={() => setLookupError('')}
                        aria-label="Dismiss lookup error"
                        className="text-red-700 hover:text-red-900 cursor-pointer shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {lookupResult && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-slate-900">
                          Order <span className="font-mono">{lookupResult.externalOrderId}</span>
                          <span className="font-mono font-normal text-slate-500">
                            {' '}· HTTP {lookupResult.gatewayHttpStatus ?? 'ERR'} · Gateway status: {lookupResult.gatewayRawStatus || 'UNKNOWN'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setLookupResult(null)}
                          aria-label="Close order lookup result"
                          className="text-slate-500 hover:text-slate-900 cursor-pointer shrink-0"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                        <div className="space-y-1">
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">FamGateway Response</div>
                          <div className="text-slate-800">{lookupResult.message}</div>
                          <div className="font-mono text-[11px] text-slate-600 tabular-nums">
                            State:{' '}
                            {lookupResult.isPaid
                              ? 'PAID'
                              : lookupResult.isPending
                                ? 'PENDING'
                                : lookupResult.isExpired
                                  ? 'EXPIRED'
                                  : lookupResult.isFailed
                                    ? 'FAILED'
                                    : 'UNCLASSIFIED'}
                            {lookupResult.paidAmountInr !== null ? ` · ₹${lookupResult.paidAmountInr.toFixed(2)}` : ''}
                            {lookupResult.paymentRef ? ` · Ref ${lookupResult.paymentRef}` : ''}
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Local Neon QR Session</div>
                          {lookupResult.matchedSession ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="font-mono text-slate-900 font-semibold">
                                  {lookupResult.matchedSession.sessionId} · {lookupResult.matchedSession.status.toUpperCase()}
                                </div>
                                <div className="text-[11px] text-slate-600 font-mono tabular-nums">
                                  {lookupResult.matchedSession.email} · Credit ₹{lookupResult.matchedSession.totalCreditInr.toFixed(2)} (Pay ₹{(lookupResult.matchedSession.payableAmountInr ?? lookupResult.matchedSession.amountInr).toFixed(2)})
                                </div>
                              </div>
                              {lookupResult.matchedSession.status !== 'paid' && (
                                <button
                                  type="button"
                                  onClick={() => handleRecheckPaymentSession(lookupResult.matchedSession!.sessionId)}
                                  disabled={recheckingSessionId === lookupResult.matchedSession.sessionId}
                                  className="px-2.5 py-1.5 rounded-lg bg-violet-600 text-white text-[11px] font-semibold hover:bg-violet-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  {recheckingSessionId === lookupResult.matchedSession.sessionId
                                    ? 'Verifying…'
                                    : 'Verify & Credit'}
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="text-slate-600">No local QR session matches this external order ID.</div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">FamGateway Payments &amp; Ledger</h2>
                  <p className="text-xs text-slate-500">
                    Immutable wallet credits and all UPI QR sessions (pending, expired, or paid).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canVerifyPayments && (
                    <button
                      type="button"
                      onClick={handleRecheckAllUnpaid}
                      disabled={recheckingAllPayments || unpaidSessionsCount === 0}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${recheckingAllPayments ? 'animate-spin' : ''}`} />
                      <span>{recheckingAllPayments ? 'Checking FamGateway…' : 'Verify All Unpaid'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPaymentSubTab('ledger')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      paymentSubTab === 'ledger'
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Verified Ledger ({ledger.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentSubTab('sessions')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      paymentSubTab === 'sessions'
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    QR Sessions ({sessions.length}
                    {unpaidSessionsCount > 0 ? ` · ${unpaidSessionsCount} unpaid` : ''})
                  </button>
                </div>
              </div>

              {lastPaymentDiag && (
                <div
                  className={`rounded-xl border px-4 py-3 text-xs flex items-start justify-between gap-3 ${
                    lastPaymentDiag.outcome === 'credited' || lastPaymentDiag.outcome === 'already_paid'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                >
                  <div>
                    <div className="font-bold">
                      Session <span className="font-mono">{lastPaymentDiag.sessionId}</span> · Gateway status:{' '}
                      <span className="font-mono">{lastPaymentDiag.gatewayStatus}</span>
                    </div>
                    <p className="mt-0.5 leading-relaxed">{lastPaymentDiag.message}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLastPaymentDiag(null)}
                    aria-label="Dismiss payment check result"
                    className="text-slate-500 hover:text-slate-900 cursor-pointer shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}

              <div className="relative max-w-md">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={paymentQuery}
                  onChange={(e) => setPaymentQuery(e.target.value)}
                  placeholder="Search email, UID, order ID, session ID, UTR, amount..."
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-violet-600"
                />
              </div>

              {paymentSubTab === 'ledger' ? (
                filteredLedger.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    {ledger.length === 0
                      ? 'No verified FamGateway credits recorded yet. Check QR Sessions above for pending or expired payments.'
                      : 'No verified ledger entries match your search.'}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                          <th className="py-2 pr-3">Transaction / UTR</th>
                          <th className="py-2 pr-3">Customer UID</th>
                          <th className="py-2 pr-3">Source</th>
                          <th className="py-2 pr-3 text-right">Amount</th>
                          <th className="py-2 pr-3 text-right">Bonus</th>
                          <th className="py-2 pr-3 text-right">Total Credit</th>
                          <th className="py-2 text-right">Verified At</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredLedger.map((row) => (
                          <tr key={row.transactionId}>
                            <td className="py-2.5 pr-3 font-mono">
                              <div className="font-semibold text-slate-900">{row.transactionReference}</div>
                              <div className="text-[11px] text-slate-500">{row.gatewayOrderId}</div>
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600">{row.uid}</td>
                            <td className="py-2.5 pr-3 font-mono uppercase text-[11px] text-slate-700">{row.source}</td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{formatInr(row.verifiedAmountInr)}</td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-emerald-700">{formatInr(row.bonusInr)}</td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-bold text-slate-900">{formatInr(row.totalCreditInr)}</td>
                            <td className="py-2.5 text-right font-mono text-[11px] text-slate-500">{formatDateTime(row.verifiedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              ) : filteredSessions.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">
                  {sessions.length === 0
                    ? 'No UPI QR sessions created yet.'
                    : 'No QR sessions match your search.'}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-2 pr-3">Session / Order ID</th>
                        <th className="py-2 pr-3">User Email / UID</th>
                        <th className="py-2 pr-3 text-right">Amount</th>
                        <th className="py-2 pr-3 text-right">Payable</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3 text-right">Created</th>
                        <th className="py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredSessions.map((s) => (
                        <tr
                          key={s.sessionId}
                          className={
                            s.status !== 'paid' && s.status !== 'cancelled' ? 'bg-amber-50/30' : ''
                          }
                        >
                          <td className="py-2.5 pr-3 font-mono">
                            <div className="font-semibold text-slate-900">{s.externalOrderId || s.sessionId}</div>
                            <div className="text-[11px] text-slate-500">{s.paymentRef || s.sessionId}</div>
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-slate-900">{s.email}</div>
                            <div className="font-mono text-[11px] text-slate-500">{s.uid}</div>
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-semibold">
                            {formatInr(s.amountInr)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600">
                            {formatInr(s.payableAmountInr ?? s.amountInr)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${
                                s.status === 'paid'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : s.status === 'cancelled'
                                    ? 'bg-slate-100 text-slate-600 border-slate-200'
                                    : s.status === 'expired'
                                      ? 'bg-red-50 text-red-700 border-red-200'
                                      : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              {s.status}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap">
                            {formatDateTime(s.createdAt)}
                          </td>
                          <td className="py-2.5 text-right whitespace-nowrap">
                            {s.status === 'paid' ? (
                              <span className="text-[11px] font-semibold text-emerald-700">Credited</span>
                            ) : s.status === 'cancelled' ? (
                              <span className="text-[11px] font-semibold text-slate-500">Cancelled</span>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                {canVerifyPayments && (
                                  <button
                                    type="button"
                                    disabled={
                                      recheckingSessionId === s.sessionId ||
                                      recheckingAllPayments ||
                                      cancellingSessionId === s.sessionId
                                    }
                                    onClick={() => handleRecheckPaymentSession(s.sessionId)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-violet-200 bg-violet-50 text-violet-700 text-[11px] font-semibold hover:bg-violet-100 disabled:opacity-50 cursor-pointer"
                                  >
                                    <RefreshCw
                                      className={`h-3 w-3 ${recheckingSessionId === s.sessionId ? 'animate-spin' : ''}`}
                                    />
                                    <span>Verify</span>
                                  </button>
                                )}
                                {canAddFunds && (
                                  <button
                                    type="button"
                                    disabled={cancellingSessionId === s.sessionId}
                                    onClick={() =>
                                      openManualAdjustmentModal({
                                        uid: s.uid,
                                        sessionId: s.sessionId,
                                        suggestedAmount: String(s.totalCreditInr || s.amountInr),
                                        reason: `Manual UPI reconciliation for ${s.externalOrderId || s.sessionId} (${s.email})`,
                                      })
                                    }
                                    className="px-2.5 py-1 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[11px] font-semibold hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                                  >
                                    {isOwner ? 'Manual Credit' : 'Credit (≤₹100)'}
                                  </button>
                                )}
                                {canVerifyPayments && (
                                  <button
                                    type="button"
                                    disabled={
                                      cancellingSessionId === s.sessionId ||
                                      recheckingSessionId === s.sessionId
                                    }
                                    onClick={() => setCancelModalSession(s)}
                                    className="px-2.5 py-1 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-semibold hover:bg-red-100 disabled:opacity-50 cursor-pointer"
                                  >
                                    {cancellingSessionId === s.sessionId ? 'Cancelling...' : 'Cancel'}
                                  </button>
                                )}
                                {!canVerifyPayments && !canAddFunds && (
                                  <span className="text-[11px] text-slate-400">Read only</span>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              </div>
            </div>
          )}

          {/* TAB 5: TICKETS & INQUIRIES */}
          {tab === 'tickets' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Support Desk & Contact Inquiries</h2>
                  <p className="text-xs text-slate-500">Reply to customer support tickets and review public Contact Us submissions.</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSupportSubTab('tickets')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      supportSubTab === 'tickets'
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 text-slate-600'
                    }`}
                  >
                    Tickets ({tickets.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSupportSubTab('inquiries')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      supportSubTab === 'inquiries'
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 text-slate-600'
                    }`}
                  >
                    Contact Inquiries ({inquiries.length})
                  </button>
                </div>
              </div>

              {supportSubTab === 'tickets' ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div role="tablist" aria-label="Admin ticket status buckets" className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                      {(
                        [
                          { id: 'open', label: 'Open', count: adminTicketCounts.open },
                          { id: 'resolved', label: 'Resolved', count: adminTicketCounts.resolved },
                          { id: 'history', label: 'History', count: adminTicketCounts.history },
                        ] as const
                      ).map((bucket) => (
                        <button
                          key={bucket.id}
                          type="button"
                          role="tab"
                          aria-selected={adminTicketBucket === bucket.id}
                          onClick={() => setAdminTicketBucket(bucket.id)}
                          className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer tabular-nums ${
                            adminTicketBucket === bucket.id
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {bucket.label} ({bucket.count})
                        </button>
                      ))}
                    </div>
                    {adminTicketBucket === 'history' && (
                      <input
                        type="search"
                        value={adminTicketHistorySearch}
                        onChange={(e) => setAdminTicketHistorySearch(e.target.value)}
                        placeholder="Search History by # ticket ID or subject..."
                        aria-label="Search closed admin tickets"
                        className="w-full sm:w-64 px-3 py-1.5 rounded-lg border border-slate-200 text-xs"
                      />
                    )}
                  </div>

                  {visibleAdminTickets.length === 0 ? (
                    <p className="text-xs text-slate-500 py-8 text-center">
                      {adminTicketBucket === 'open'
                        ? 'No open customer support tickets.'
                        : adminTicketBucket === 'resolved'
                          ? 'No resolved tickets.'
                          : 'No closed tickets in History.'}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4">
                      <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
                        {visibleAdminTickets.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setSelectedTicketId(t.id)}
                            className={`w-full text-left p-3 transition-colors cursor-pointer ${
                              selectedTicket?.id === t.id ? 'bg-violet-50' : 'hover:bg-slate-50'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="inline-flex items-center gap-1 font-mono font-bold text-slate-900">
                                {(t.status === 'Closed' || t.isLocked) && (
                                  <Lock className="h-3 w-3 text-slate-500 shrink-0" aria-hidden="true" />
                                )}
                                <span>#{t.id}</span>
                              </span>
                              <span className="font-semibold text-slate-600">{t.status}</span>
                            </div>
                            <div className="text-xs font-semibold text-slate-800 truncate mt-1">{t.subject}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{t.category}</div>
                          </button>
                        ))}
                      </div>

                      {selectedTicket && (
                        <div className="border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-4">
                          <div className="space-y-3">
                            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-2">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">
                                    Ticket #{selectedTicket.id}
                                  </span>
                                  <h3 className="text-sm font-bold text-slate-900">{selectedTicket.subject}</h3>
                                </div>
                                <p className="text-xs text-slate-500 mt-0.5">
                                  {selectedTicket.category}
                                  {selectedTicket.orderId ? ` · Order #${selectedTicket.orderId}` : ''}
                                  {selectedTicket.uid ? ` · UID: ${selectedTicket.uid}` : ''}
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded border ${
                                    selectedTicket.status === 'Closed' || selectedTicket.isLocked
                                      ? 'border-slate-300 bg-slate-100 text-slate-700'
                                      : 'border-slate-200 text-slate-700'
                                  }`}
                                >
                                  {(selectedTicket.status === 'Closed' || selectedTicket.isLocked) && (
                                    <Lock className="h-3 w-3 text-slate-500" aria-hidden="true" />
                                  )}
                                  <span>{selectedTicket.status === 'Closed' ? 'Closed & Locked' : selectedTicket.status}</span>
                                </span>
                                {selectedTicket.status !== 'Closed' && !selectedTicket.isLocked ? (
                                  <button
                                    type="button"
                                    disabled={closingAdminTicketId === selectedTicket.id}
                                    onClick={() => void handleAdminCloseTicket(selectedTicket)}
                                    aria-label={`Close and lock ticket #${selectedTicket.id}`}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-semibold hover:bg-red-100 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                                  >
                                    {closingAdminTicketId === selectedTicket.id ? (
                                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                    ) : (
                                      <Lock className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>
                                      {closingAdminTicketId === selectedTicket.id ? 'Closing...' : 'Close & Lock'}
                                    </span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={deletingAdminTicketId === selectedTicket.id}
                                    onClick={() => void handleAdminDeleteTicket(selectedTicket)}
                                    aria-label={`Delete closed ticket #${selectedTicket.id}`}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 bg-white text-slate-700 text-[11px] font-semibold hover:border-red-300 hover:bg-red-50 hover:text-red-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                                  >
                                    {deletingAdminTicketId === selectedTicket.id ? (
                                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                    ) : (
                                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>
                                      {deletingAdminTicketId === selectedTicket.id ? 'Deleting...' : 'Delete'}
                                    </span>
                                  </button>
                                )}
                              {selectedTicket.uid && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const parsedOrd = selectedTicket.orderId
                                      ? Number(selectedTicket.orderId.replace(/[^0-9]/g, ''))
                                      : NaN;
                                    openManualAdjustmentModal({
                                      uid: selectedTicket.uid!,
                                      orderId: Number.isSafeInteger(parsedOrd) && parsedOrd > 0 ? parsedOrd : undefined,
                                      ticketId: selectedTicket.id,
                                      reason: `Ticket #${selectedTicket.id} resolution`,
                                    });
                                  }}
                                  className="px-2.5 py-1 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[11px] font-semibold hover:bg-amber-100 cursor-pointer"
                                >
                                  {isOwner ? 'Manual Adjust' : 'Adjust (≤₹100)'}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Linked Customer Wallet & Order Context */}
                          {loadingTicketDetails ? (
                            <div className="text-[11px] text-slate-500 inline-flex items-center gap-1.5">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>Loading customer wallet &amp; linked order…</span>
                            </div>
                          ) : ticketDetails ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
                              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-1">
                                <div className="font-bold text-slate-800">Customer Wallet Summary</div>
                                <div className="flex justify-between">
                                  <span className="text-slate-500">Balance</span>
                                  <span className="font-mono font-bold text-slate-900">{formatInr(ticketDetails.wallet.balanceInr)}</span>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-slate-500">Deposited / Spent</span>
                                  <span className="font-mono text-slate-700">
                                    {formatInr(ticketDetails.wallet.totalDepositedInr)} / {formatInr(ticketDetails.wallet.spentInr)}
                                  </span>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-slate-500">Total Orders</span>
                                  <span className="font-mono text-slate-700">{ticketDetails.wallet.totalOrders}</span>
                                </div>
                              </div>
                              {ticketDetails.linkedOrder ? (
                                <div className="rounded-lg bg-violet-50/50 border border-violet-200 p-2.5 space-y-1">
                                  <div className="font-bold text-slate-800 flex justify-between">
                                    <span>Order #{ticketDetails.linkedOrder.id}</span>
                                    <span className="text-violet-700">{ticketDetails.linkedOrder.status}</span>
                                  </div>
                                  <div className="truncate text-slate-700">{ticketDetails.linkedOrder.serviceName}</div>
                                  <div className="flex justify-between font-mono text-slate-600">
                                    <span>Qty {ticketDetails.linkedOrder.quantity} / Rem {ticketDetails.linkedOrder.remains}</span>
                                    <span>{formatInr(ticketDetails.linkedOrder.chargeInr)}</span>
                                  </div>
                                  {ticketDetails.linkedOrder.providerOrderId && (
                                    <div className="font-mono text-slate-500">
                                      Prov #{ticketDetails.linkedOrder.providerOrderId} · {ticketDetails.linkedOrder.dispatchStatus}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-slate-500 flex items-center justify-center">
                                  No linked order found for this ticket.
                                </div>
                              )}
                            </div>
                          ) : null}

                          {/* Conversation Messages */}
                          <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                            {selectedTicket.messages.map((m, i) => (
                              <div
                                key={`${selectedTicket.id}-${i}`}
                                className={`p-3 rounded-lg text-xs ${
                                  m.sender === 'support'
                                    ? 'bg-violet-50 border border-violet-200 ml-6'
                                    : 'bg-slate-50 border border-slate-200 mr-6'
                                }`}
                              >
                                <div className="flex justify-between font-semibold text-slate-700 mb-1">
                                  <span>{m.sender === 'support' ? 'Staff Reply' : 'Customer'}</span>
                                  <span className="font-mono text-[11px] text-slate-500">{m.time}</span>
                                </div>
                                <p className="text-slate-800 whitespace-pre-wrap">{m.text}</p>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Public Reply Form / Locked Notice */}
                        {selectedTicket.status === 'Closed' || selectedTicket.isLocked ? (
                          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                            <span className="inline-flex items-center gap-2">
                              <Lock className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                              <span>
                                Closed &amp; Locked under <span className="font-mono font-bold text-slate-800">#{selectedTicket.id}</span> — customer replies cannot reopen it.
                                {selectedTicket.customerSeenClosedAt
                                  ? ' Customer saw notice (auto-cleared on next refresh).'
                                  : ' Waiting for customer one-time closed view.'}
                              </span>
                            </span>
                          </div>
                        ) : (
                          <form onSubmit={handleAdminReplyTicket} className="space-y-2.5 pt-2 border-t border-slate-100">
                            <textarea
                              rows={2}
                              required
                              value={ticketReplyText}
                              onChange={(e) => setTicketReplyText(e.target.value)}
                              placeholder="Write official staff reply (visible to customer)..."
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <select
                                value={ticketReplyStatus}
                                onChange={(e) => setTicketReplyStatus(e.target.value as SupportTicket['status'])}
                                aria-label="Ticket status"
                                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white"
                              >
                                <option value="Open">Open</option>
                                <option value="Under Review">Under Review</option>
                                <option value="Awaiting Customer">Awaiting Customer</option>
                                <option value="Answered">Answered</option>
                                <option value="Resolved">Resolved</option>
                                <option value="Closed">Closed &amp; Lock</option>
                              </select>
                              <button
                                type="submit"
                                disabled={sendingReply}
                                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 cursor-pointer"
                              >
                                <Send className="h-3.5 w-3.5" />
                                <span>{sendingReply ? 'Sending...' : 'Send Reply'}</span>
                              </button>
                            </div>
                          </form>
                        )}

                        {/* Admin-Only Internal Notes */}
                        <div className="pt-3 border-t border-amber-200 bg-amber-50/50 rounded-lg p-3 space-y-2">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-bold text-amber-900">Internal Investigation Notes</span>
                            <span className="font-semibold text-amber-700">Internal — hidden from customer</span>
                          </div>
                          {(selectedTicket.internalNotes ?? []).length > 0 ? (
                            <div className="space-y-1.5 max-h-36 overflow-y-auto">
                              {(selectedTicket.internalNotes ?? []).map((n, i) => (
                                <div key={i} className="rounded bg-white border border-amber-200 px-2.5 py-1.5 text-[11px]">
                                  <div className="flex justify-between font-mono text-[10px] text-amber-800 mb-0.5">
                                    <span>{n.actorEmail}</span>
                                    <span>{formatDateTime(n.time)}</span>
                                  </div>
                                  <div className="text-slate-800 whitespace-pre-wrap">{n.text}</div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-[11px] text-amber-800/80">No internal notes recorded yet.</p>
                          )}
                          <form onSubmit={handleAddInternalNote} className="flex gap-2">
                            <input
                              type="text"
                              value={ticketInternalNote}
                              onChange={(e) => setTicketInternalNote(e.target.value)}
                              placeholder="Add private staff note..."
                              className="flex-1 px-2.5 py-1.5 rounded border border-amber-200 bg-white text-xs"
                            />
                            <button
                              type="submit"
                              disabled={savingInternalNote}
                              className="px-3 py-1.5 rounded bg-amber-800 text-white text-xs font-semibold hover:bg-amber-900 cursor-pointer shrink-0"
                            >
                              {savingInternalNote ? 'Saving...' : 'Add Note'}
                            </button>
                          </form>
                        </div>
                      </div>
                    )}
                  </div>
                  )}
                </div>
              ) : inquiries.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
                  <Inbox className="h-6 w-6 text-slate-400" />
                  <span>No public Contact Us inquiries yet.</span>
                </div>
              ) : (
                <div className="space-y-3">
                  {inquiries.map((inq) => (
                    <div key={inq.id} className="border border-slate-200 rounded-lg p-4 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-bold text-slate-900">#{inq.id}</span>{' '}
                          <span className="font-bold text-slate-900">{inq.name}</span>{' '}
                          <span className="font-mono text-slate-500">({inq.email})</span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500">{formatDateTime(inq.createdAt)}</span>
                      </div>
                      <p className="text-slate-700 bg-slate-50 border border-slate-200 rounded p-2.5 whitespace-pre-wrap">
                        {inq.message}
                      </p>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <select
                          value={inquiryStatuses[inq.id] ?? inq.status}
                          onChange={(e) =>
                            setInquiryStatuses((prev) => ({
                              ...prev,
                              [inq.id]: e.target.value as ContactInquiry['status'],
                            }))
                          }
                          aria-label={`Status for inquiry ${inq.id}`}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        >
                          <option value="New">New</option>
                          <option value="Reviewed">Reviewed</option>
                          <option value="Replied">Replied</option>
                          <option value="Closed">Closed</option>
                        </select>
                        <input
                          type="text"
                          value={inquiryNotes[inq.id] ?? ''}
                          onChange={(e) =>
                            setInquiryNotes((prev) => ({ ...prev, [inq.id]: e.target.value }))
                          }
                          placeholder="Internal staff note..."
                          className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveInquiry(inq)}
                          disabled={savingInquiryId === inq.id}
                          className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800 cursor-pointer shrink-0"
                        >
                          {savingInquiryId === inq.id ? 'Saving...' : 'Update'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 6: CATALOG & PROVIDER */}
          {tab === 'catalog' && (
            <div className="space-y-6">
              {/* Batch Test All Active Services Card */}
              <div className="bg-gradient-to-r from-violet-50 to-indigo-50 border border-violet-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1 max-w-xl">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-violet-600 text-white font-bold text-[10px] uppercase tracking-wider">Diagnostic Tool</span>
                    <h3 className="text-sm font-bold text-slate-900">Test All Active Services (Min Qty)</h3>
                  </div>
                  <p className="text-xs text-slate-600">
                    Instantly test live upstream dispatch across all active catalog services using minimum quantity and your test Instagram link.
                  </p>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <input
                    type="text"
                    value={batchTestLink}
                    onChange={(e) => setBatchTestLink(e.target.value)}
                    placeholder="https://www.instagram.com/reel/..."
                    className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs w-full sm:w-72 focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                  <button
                    type="button"
                    onClick={handleRunBatchTest}
                    disabled={batchTesting}
                    className="whitespace-nowrap px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    {batchTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                    <span>{batchTesting ? 'Testing All...' : 'Run Test All'}</span>
                  </button>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">Plans, Pricing & Provider Service Mapping</h2>
                    <p className="text-xs text-slate-500">
                      Edit any plan&apos;s customer price or map its <span className="font-mono font-semibold text-slate-700">Provider Service ID</span> so orders automatically pass the right <span className="font-mono">service</span> parameter to <span className="font-mono">the upstream provider API v2</span>.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={openAddPlanForm}
                      className="px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 cursor-pointer"
                    >
                      + Add Plan with Provider ID
                    </button>
                    <button
                      type="button"
                      onClick={handleFetchUpstreamServices}
                      disabled={loadingUpstream}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <RotateCcw className={`h-3.5 w-3.5 ${loadingUpstream ? 'animate-spin' : ''}`} />
                      <span>{loadingUpstream ? 'Loading Provider...' : 'Fetch Provider Services'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2">
                    {(['all', 'active', 'legacy'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setCatalogFilter(f)}
                        className={`px-3 py-1.5 rounded-lg font-semibold capitalize cursor-pointer ${
                          catalogFilter === f
                            ? 'bg-slate-900 text-white'
                            : 'border border-slate-200 text-slate-600'
                        }`}
                      >
                        {f === 'all' ? `All (${catalog.length})` : f === 'active' ? 'Active Public' : 'Inactive / Locked'}
                      </button>
                    ))}
                  </div>
                  <div className="relative w-full sm:w-64">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder="Search Plan ID, Provider ID, or name..."
                      className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-violet-500"
                    />
                  </div>
                </div>

                {/* Catalog Editor Drawer */}
                {catalogFormOpen && (
                  <form
                    onSubmit={handleSaveCatalogService}
                    className="border border-violet-200 bg-violet-50/40 rounded-xl p-4 space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">
                          {catalogFormMode === 'add' ? 'Add New Plan' : `Edit Plan #${catServiceId}`}
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          Set the exact Provider Service ID used when calling <span className="font-mono">action=add&amp;service=...</span> on the upstream provider.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCatalogFormOpen(false)}
                        aria-label="Close service editor"
                        className="text-slate-500 hover:text-slate-900 cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    {catalogFormMode === 'add' && (
                      <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-violet-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={matchPlanIdToProvider}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setMatchPlanIdToProvider(checked);
                            if (checked && catProviderId.trim()) {
                              setCatServiceId(catProviderId.trim());
                            }
                          }}
                        />
                        <span>Use the same ID for PulseSMM Plan ID and Provider Service ID</span>
                      </label>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Provider Service ID (Order ID)</span>
                        <input
                          type="number"
                          min={1}
                          value={catProviderId}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCatProviderId(val);
                            if (catalogFormMode === 'add' && matchPlanIdToProvider && val.trim()) {
                              setCatServiceId(val.trim());
                            }
                          }}
                          placeholder="e.g. 2068 or 2726"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-violet-300 bg-white font-mono font-semibold"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">PulseSMM Plan ID</span>
                        <input
                          type="number"
                          min={1}
                          required
                          value={catServiceId}
                          onChange={(e) => {
                            setCatServiceId(e.target.value);
                            if (catalogFormMode === 'add') setMatchPlanIdToProvider(false);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Platform</span>
                        <select
                          value={catPlatform}
                          onChange={(e) => setCatPlatform(e.target.value as Exclude<PlatformKey, 'All'>)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        >
                          {PLATFORM_OPTIONS.map((p) => (
                            <option key={p} value={p}>{p}</option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Classification</span>
                        <select
                          value={catKind}
                          onChange={(e) => setCatKind(e.target.value as ServiceKind)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        >
                          <option value="ad_campaign">ad_campaign (Allowed)</option>
                          <option value="traffic">traffic (Allowed)</option>
                          <option value="legacy_restricted">legacy_restricted (Locked)</option>
                        </select>
                      </label>
                    </div>

                    {catProviderId.trim() ? (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800 font-mono">
                        Provider Dispatch Preview: POST /api/v2 &rarr; action=add&amp;service={catProviderId.trim()}&amp;link=&lt;target&gt;&amp;quantity=&lt;qty&gt; (for Plan #{catServiceId || '?'})
                      </div>
                    ) : (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>No Provider Service ID entered — orders for this plan will queue for manual dispatch until mapped.</span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Public Plan Name</span>
                        <input
                          type="text"
                          required
                          value={catName}
                          onChange={(e) => setCatName(e.target.value)}
                          placeholder="e.g. Instagram Organic Views"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Category</span>
                        <input
                          type="text"
                          required
                          value={catCategory}
                          onChange={(e) => setCatCategory(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="font-semibold text-slate-700">Provider Name</span>
                          <input
                            type="text"
                            value={catProviderName}
                            onChange={(e) => setCatProviderName(e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="font-semibold text-slate-700">Prov. Currency</span>
                          <select
                            value={catProviderCurrency}
                            onChange={(e) => setCatProviderCurrency(e.target.value as ProviderCurrency)}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                          >
                            <option value="INR">INR (₹1)</option>
                            <option value="USD">USD (₹{fxRates.USD})</option>
                            <option value="EUR">EUR (₹{fxRates.EUR})</option>
                          </select>
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Wholesale ₹ / 1k</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={catProviderRate}
                          onChange={(e) => {
                            setCatProviderRate(e.target.value);
                            recalcCustomerRate(e.target.value, catMarkup);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Markup %</span>
                        <input
                          type="number"
                          min="0"
                          required
                          value={catMarkup}
                          onChange={(e) => {
                            setCatMarkup(e.target.value);
                            recalcCustomerRate(catProviderRate, e.target.value);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Customer ₹ / 1k</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          value={catCustomerRate}
                          onChange={(e) => {
                            setCatCustomerRate(e.target.value);
                            recalcMarkupFromCustomer(catProviderRate, e.target.value);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-violet-300 bg-white font-mono font-bold"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Min Qty</span>
                        <input
                          type="number"
                          min="1"
                          required
                          value={catMin}
                          onChange={(e) => setCatMin(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Max Qty</span>
                        <input
                          type="number"
                          min="1"
                          required
                          value={catMax}
                          onChange={(e) => setCatMax(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Start Time</span>
                        <input
                          type="text"
                          value={catStartTime}
                          onChange={(e) => setCatStartTime(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Speed</span>
                        <input
                          type="text"
                          value={catSpeed}
                          onChange={(e) => setCatSpeed(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Avg Time</span>
                        <input
                          type="text"
                          value={catAvgTime}
                          onChange={(e) => setCatAvgTime(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Refill / Guarantee Label</span>
                        <input
                          type="text"
                          value={catRefillLabel}
                          onChange={(e) => setCatRefillLabel(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                        />
                      </label>
                    </div>

                    <label className="block space-y-1">
                      <span className="font-semibold text-slate-700">Description</span>
                      <textarea
                        rows={2}
                        value={catDescription}
                        onChange={(e) => setCatDescription(e.target.value)}
                        placeholder="Shown to customers on the Place New Campaign Order page."
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                      />
                    </label>

                    <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-2 font-semibold text-slate-900 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={catAutoBatchEnabled}
                            onChange={(e) => setCatAutoBatchEnabled(e.target.checked)}
                          />
                          <Layers className="h-3.5 w-3.5 text-violet-600" />
                          <span>Organic Batch Delivery (send orders automatically in batches)</span>
                        </label>
                        <span className="text-[10px] font-medium text-violet-700">
                          Invisible to customers · 1 order, staggered upstream dispatch
                        </span>
                      </div>

                      <div className="grid sm:grid-cols-2 gap-3 items-start pt-1 border-t border-violet-200/70">
                        <label className="space-y-1">
                          <span className="font-semibold text-slate-700">Provider Min / Wave (for Delivery Charts)</span>
                          <input
                            type="number"
                            min={1}
                            value={catBatchMinQuantity}
                            onChange={(e) => setCatBatchMinQuantity(e.target.value)}
                            placeholder={`Default: ${catMin || '100'}`}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                          />
                        </label>
                        <p className="text-[10px] text-slate-600 sm:pt-5">
                          If your storefront minimum is 1,000 views but your upstream provider accepts smaller orders (e.g. 50 or 100), set <strong>Provider Min / Wave</strong> to that smaller number so 1,000-view orders split across all 6 customer delivery charts.
                        </p>
                      </div>

                      {catAutoBatchEnabled && (
                        <>
                          <div className="grid sm:grid-cols-3 gap-3">
                            <label className="space-y-1">
                              <span className="font-semibold text-slate-700">Batch Size</span>
                              <input
                                type="number"
                                min={1}
                                value={catBatchSize}
                                onChange={(e) => setCatBatchSize(e.target.value)}
                                placeholder="e.g. 200"
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="font-semibold text-slate-700">Interval (minutes)</span>
                              <input
                                type="number"
                                min={1}
                                max={1440}
                                value={catBatchInterval}
                                onChange={(e) => setCatBatchInterval(e.target.value)}
                                placeholder="e.g. 15"
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="font-semibold text-slate-700">Natural Variation % (0–40)</span>
                              <input
                                type="number"
                                min={0}
                                max={40}
                                value={catBatchJitter}
                                onChange={(e) => setCatBatchJitter(e.target.value)}
                                placeholder="e.g. 15"
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                              />
                            </label>
                          </div>
                          {(() => {
                            const sizeNum = Math.max(1, Math.floor(Number(catBatchSize) || 0));
                            const intervalNum = Math.max(1, Math.min(1440, Math.floor(Number(catBatchInterval) || 15)));
                            const jitterNum = Math.max(0, Math.min(40, Math.round(Number(catBatchJitter) || 0)));
                            const minNum = Math.max(
                              1,
                              Math.floor(Number(catBatchMinQuantity) || Number(catMin) || 100)
                            );
                            const sampleQty = Math.max(1000, minNum, sizeNum * 5);
                            const previewStart = 1_700_000_000_000;
                            const preview = planOrderBatches({
                              totalQuantity: sampleQty,
                              batchSize: sizeNum,
                              intervalMinutes: intervalNum,
                              jitterPercent: jitterNum,
                              minQuantity: minNum,
                              nowMs: previewStart,
                              rng: createSeededRng(42),
                            });
                            return (
                              <div className="rounded-lg bg-white border border-violet-100 p-2.5 space-y-1.5">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                  <span className="font-semibold text-slate-700">
                                    Live Preview for {sampleQty.toLocaleString()} qty
                                  </span>
                                  <span className="text-slate-500">
                                    {preview.length} {preview.length === 1 ? 'batch (below split threshold)' : 'staggered batches'}
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {preview.slice(0, 8).map((b) => {
                                    const offsetMin = Math.round((b.scheduledAtMs - previewStart) / 60_000);
                                    return (
                                      <span
                                        key={b.batchIndex}
                                        className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[10px] text-slate-700"
                                      >
                                        #{b.batchIndex}: {b.quantity.toLocaleString()} · {offsetMin === 0 ? 'now' : `+${offsetMin}m`}
                                      </span>
                                    );
                                  })}
                                  {preview.length > 8 && (
                                    <span className="px-2 py-0.5 rounded bg-slate-50 border border-dashed border-slate-300 font-mono text-[10px] text-slate-500">
                                      +{preview.length - 8} more
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div className="flex flex-wrap items-center gap-4">
                        <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
                          <input
                            type="checkbox"
                            checked={catKind === 'legacy_restricted' ? false : catActive}
                            disabled={catKind === 'legacy_restricted'}
                            onChange={(e) => setCatActive(e.target.checked)}
                          />
                          <span>Published in live storefront</span>
                        </label>
                        <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
                          <input
                            type="checkbox"
                            checked={catRefill}
                            onChange={(e) => setCatRefill(e.target.checked)}
                          />
                          <span>Refill supported</span>
                        </label>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setCatalogFormOpen(false)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingService}
                          className="px-4 py-1.5 rounded-lg bg-slate-900 text-white font-semibold cursor-pointer disabled:opacity-60"
                        >
                          {savingService ? 'Saving...' : 'Save Plan to Catalog'}
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-2 pr-3">Plan ID / Provider ID</th>
                        <th className="py-2 pr-3">Service</th>
                        <th className="py-2 pr-3">Class</th>
                        <th className="py-2 pr-3 text-right">Wholesale</th>
                        <th className="py-2 pr-3 text-right">Customer</th>
                        <th className="py-2 pr-3 text-right">Markup</th>
                        <th className="py-2 pr-3">Storefront</th>
                        <th className="py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredCatalog.map((svc) => {
                        const isInlineEditing = inlineEditId === svc.id;
                        return (
                          <tr key={svc.id} className={isInlineEditing ? 'bg-violet-50/50' : 'hover:bg-slate-50'}>
                            <td className="py-2.5 pr-3 font-mono tabular-nums align-top">
                              <div className="font-bold text-slate-900">Plan #{svc.id}</div>
                              {isInlineEditing ? (
                                <input
                                  type="number"
                                  min={1}
                                  value={inlineProviderId}
                                  onChange={(e) => setInlineProviderId(e.target.value)}
                                  placeholder="Provider ID"
                                  aria-label={`provider service ID for plan ${svc.id}`}
                                  className="mt-1 w-24 px-1.5 py-1 rounded border border-violet-300 bg-white text-[11px] font-mono"
                                />
                              ) : (
                                <div className={`text-[11px] ${svc.providerServiceId ? 'text-emerald-700 font-semibold' : 'text-amber-700'}`}>
                                  {svc.providerServiceId
                                    ? `${'Prov'} #${svc.providerServiceId}`
                                    : 'Unmapped (manual)'}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 pr-3 max-w-[260px]">
                              <div className="font-semibold text-slate-900 truncate">{svc.name}</div>
                              <div className="text-[11px] text-slate-500">{svc.platform} · {svc.category}</div>
                              {svc.autoBatchEnabled && svc.batchSize && svc.batchIntervalMinutes && (
                                <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-violet-200 bg-violet-50 text-violet-700 text-[10px] font-semibold font-mono">
                                  <Layers className="h-2.5 w-2.5" />
                                  <span>
                                    Batch: {svc.batchSize.toLocaleString()} / {svc.batchIntervalMinutes}m
                                    {svc.batchJitterPercent ? ` (±${svc.batchJitterPercent}%)` : ''}
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-[11px]">
                              {svc.serviceKind === 'legacy_restricted' ? (
                                <span className="text-red-700 font-semibold">legacy_restricted</span>
                              ) : (
                                <span className="text-emerald-700 font-semibold">{svc.serviceKind ?? 'ad_campaign'}</span>
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600">
                              {isInlineEditing ? (
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  value={inlineProviderRate}
                                  onChange={(e) => {
                                    const w = e.target.value;
                                    setInlineProviderRate(w);
                                    const wNum = Number(w);
                                    const mNum = Number(inlineMarkup);
                                    if (Number.isFinite(wNum) && wNum >= 0 && Number.isFinite(mNum) && mNum >= 0) {
                                      setInlineCustomerRate((wNum * (1 + mNum / 100)).toFixed(2));
                                    }
                                  }}
                                  aria-label={`Wholesale rate for plan ${svc.id}`}
                                  className="w-20 px-1.5 py-1 rounded border border-slate-300 bg-white text-right text-[11px] font-mono"
                                />
                              ) : (
                                formatInr(svc.providerRatePer1kInr ?? svc.ratePer1kInr)
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-bold text-slate-900">
                              {isInlineEditing ? (
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0.01"
                                  value={inlineCustomerRate}
                                  onChange={(e) => {
                                    const c = e.target.value;
                                    setInlineCustomerRate(c);
                                    const wNum = Number(inlineProviderRate);
                                    const cNum = Number(c);
                                    if (Number.isFinite(wNum) && wNum > 0 && Number.isFinite(cNum) && cNum >= 0) {
                                      setInlineMarkup(String(Math.max(0, Math.round(((cNum - wNum) / wNum) * 100))));
                                    }
                                  }}
                                  aria-label={`Customer rate for plan ${svc.id}`}
                                  className="w-20 px-1.5 py-1 rounded border border-violet-300 bg-white text-right text-[11px] font-mono font-bold"
                                />
                              ) : (
                                formatInr(svc.ratePer1kInr)
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700">
                              {isInlineEditing ? (
                                <input
                                  type="number"
                                  min="0"
                                  value={inlineMarkup}
                                  onChange={(e) => {
                                    const m = e.target.value;
                                    setInlineMarkup(m);
                                    const wNum = Number(inlineProviderRate);
                                    const mNum = Number(m);
                                    if (Number.isFinite(wNum) && wNum >= 0 && Number.isFinite(mNum) && mNum >= 0) {
                                      setInlineCustomerRate((wNum * (1 + mNum / 100)).toFixed(2));
                                    }
                                  }}
                                  aria-label={`Markup percent for plan ${svc.id}`}
                                  className="w-16 px-1.5 py-1 rounded border border-slate-300 bg-white text-right text-[11px] font-mono"
                                />
                              ) : (
                                `${svc.markupPercent ?? 0}%`
                              )}
                            </td>
                            <td className="py-2.5 pr-3">
                              <button
                                type="button"
                                onClick={() => handleToggleCatalogActive(svc)}
                                disabled={togglingServiceId === svc.id}
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                                  svc.isActive
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-100 text-slate-600 border-slate-200'
                                }`}
                              >
                                {svc.isActive ? 'Active' : svc.serviceKind === 'legacy_restricted' ? 'Policy Locked' : 'Paused'}
                              </button>
                            </td>
                            <td className="py-2.5 text-right whitespace-nowrap">
                              {isInlineEditing ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={savingInlineId === svc.id}
                                    onClick={() => void handleSaveInlineEdit(svc)}
                                    className="px-2.5 py-1 rounded bg-violet-600 text-white hover:bg-violet-700 font-semibold cursor-pointer disabled:opacity-60"
                                  >
                                    {savingInlineId === svc.id ? 'Saving...' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setInlineEditId(null)}
                                    className="px-2 py-1 rounded border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 font-semibold cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => startInlineEdit(svc)}
                                    className="px-2.5 py-1 rounded border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold cursor-pointer"
                                  >
                                    Price / ID
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => populateCatalogForm(svc)}
                                    className="px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                                  >
                                    Edit
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Upstream Catalog Importer */}
              {(upstreamServices.length > 0 || upstreamError) && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">Upstream Upstream Services Importer</h3>
                    <input
                      type="text"
                      value={upstreamQuery}
                      onChange={(e) => setUpstreamQuery(e.target.value)}
                      placeholder="Filter provider services..."
                      className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs w-64"
                    />
                  </div>
                  {upstreamError ? (
                    <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-800 flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>{upstreamError}</span>
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-80 overflow-y-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                            <th className="py-2 pr-3">Provider #</th>
                            <th className="py-2 pr-3">Name & Category</th>
                            <th className="py-2 pr-3 text-right">Rate / 1k</th>
                            <th className="py-2 pr-3 text-right">Min–Max</th>
                            <th className="py-2 text-right">Import</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredUpstream.map((up) => (
                            <tr key={up.service} className="hover:bg-slate-50">
                              <td className="py-2 pr-3 font-mono font-bold">#{up.service}</td>
                              <td className="py-2 pr-3">
                                <div className="font-semibold text-slate-900">{up.name}</div>
                                <div className="text-[11px] text-slate-500">{up.category}</div>
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums">{up.rate}</td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums">
                                {up.min}–{up.max}
                              </td>
                              <td className="py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleUseUpstreamService(up)}
                                  className="px-2.5 py-1 rounded bg-violet-600 text-white font-semibold hover:bg-violet-700 cursor-pointer"
                                >
                                  Use Service
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Batch Test Results Modal */}
              {batchTestModalOpen && batchTestResult && (
                <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
                  <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
                    <div className="p-5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
                      <div>
                        <h3 className="text-base font-bold text-slate-900">Batch Service Test Results</h3>
                        <p className="text-xs text-slate-500">Target Link: <span className="font-mono text-violet-600">{batchTestResult.link}</span></p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setBatchTestModalOpen(false)}
                        className="h-8 w-8 rounded-lg border border-slate-200 flex items-center justify-center text-slate-500 hover:bg-slate-100 cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="p-5 border-b border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4 bg-violet-50/50">
                      <div className="bg-white p-3 rounded-xl border border-violet-100 shadow-xs">
                        <span className="text-[11px] text-slate-500 block">Tested Services</span>
                        <span className="text-lg font-bold text-slate-900">{batchTestResult.totalTested}</span>
                      </div>
                      <div className="bg-white p-3 rounded-xl border border-emerald-100 shadow-xs">
                        <span className="text-[11px] text-emerald-600 font-semibold block">Succeeded</span>
                        <span className="text-lg font-bold text-emerald-700">{batchTestResult.successCount}</span>
                      </div>
                      <div className="bg-white p-3 rounded-xl border border-red-100 shadow-xs">
                        <span className="text-[11px] text-red-600 font-semibold block">Failed / Skipped</span>
                        <span className="text-lg font-bold text-red-700">{batchTestResult.failCount}</span>
                      </div>
                      <div className="bg-white p-3 rounded-xl border border-violet-100 shadow-xs">
                        <span className="text-[11px] text-slate-500 block">Total Min Cost</span>
                        <span className="text-lg font-bold text-violet-700">{formatInr(batchTestResult.totalTestCostInr)}</span>
                      </div>
                    </div>
                    <div className="p-5 overflow-y-auto space-y-3 flex-1 text-xs">
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                        {batchTestResult.results.map((r) => (
                          <div key={r.serviceId} className={`p-3.5 flex flex-wrap items-center justify-between gap-3 ${r.ok ? 'bg-white' : 'bg-red-50/40'}`}>
                            <div className="space-y-0.5 max-w-md">
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-bold text-slate-700">#{r.serviceId}</span>
                                {r.providerServiceId && <span className="font-mono text-[10px] text-violet-600 bg-violet-50 px-1.5 py-0.5 rounded">Provider #{r.providerServiceId}</span>}
                                <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${r.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                                  {r.ok ? 'Success' : 'Failed'}
                                </span>
                              </div>
                              <h4 className="font-bold text-slate-900">{r.name}</h4>
                              <p className="text-[11px] text-slate-500">Min Qty: <span className="font-semibold text-slate-700">{r.minQty.toLocaleString()}</span> · Test Cost: <span className="font-semibold text-slate-700">{formatInr(r.testCostInr)}</span></p>
                              {r.error && <p className="text-[11px] text-red-600 font-mono mt-1">Error: {r.error}</p>}
                            </div>
                            <div>
                              {r.providerOrderId ? (
                                <span className="font-mono text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-1 rounded border border-emerald-200">
                                  Order ID: {r.providerOrderId}
                                </span>
                              ) : (
                                <span className="font-mono text-xs text-red-600 bg-red-50 px-2 py-1 rounded border border-red-200">
                                  {r.error ? 'Dispatch Failed' : 'Skipped'}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end">
                      <button
                        type="button"
                        onClick={() => setBatchTestModalOpen(false)}
                        className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer"
                      >
                        Close Results
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 7: STAFF & AUDIT LOGS */}
          {tab === 'staff' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Owner & Authorized Staff Allowlist</h2>
                  <p className="text-xs text-slate-500">
                    Primary Owner: <span className="font-mono font-semibold text-slate-800">{ownerEmail}</span>. Only the verified owner can add or revoke staff emails.
                  </p>
                </div>

                {effectiveRole === 'owner' && (
                  <form
                    onSubmit={handleAddStaff}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">
                          {editingStaffEmail ? `Edit Admin: ${editingStaffEmail}` : 'Add New Admin & Permissions'}
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          Choose the Gmail where this admin receives OTP codes and tick exactly what they can access.
                        </p>
                      </div>
                      {editingStaffEmail && (
                        <button
                          type="button"
                          onClick={resetStaffForm}
                          className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100 cursor-pointer"
                        >
                          Cancel Edit
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <label className="block space-y-1">
                        <span className="font-semibold text-slate-700">Admin Login Gmail *</span>
                        <input
                          type="email"
                          required
                          disabled={Boolean(editingStaffEmail)}
                          value={newStaffEmail}
                          onChange={(e) => setNewStaffEmail(e.target.value)}
                          placeholder="staff-operator@gmail.com"
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-mono disabled:bg-slate-100"
                        />
                        <span className="text-[10px] text-slate-500">
                          Google account this admin signs in with.
                        </span>
                      </label>
                      <label className="block space-y-1">
                        <span className="font-semibold text-slate-700">OTP Delivery Gmail (optional)</span>
                        <input
                          type="email"
                          value={newStaffOtpEmail}
                          onChange={(e) => setNewStaffOtpEmail(e.target.value)}
                          placeholder="otp-inbox@gmail.com (defaults to login Gmail)"
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                        />
                        <span className="text-[10px] text-slate-500">
                          Confirmation OTPs for this admin&apos;s actions are sent to this Gmail.
                        </span>
                      </label>
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-700">Quick Presets</span>
                        <span className="text-[11px] text-slate-500">
                          {newStaffPermissions.length} of {ALL_STAFF_PERMISSIONS.length} selected
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {ADMIN_ROLE_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setNewStaffPermissions([...preset.permissions])}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:border-slate-900 hover:text-slate-900 cursor-pointer"
                          >
                            {preset.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setNewStaffPermissions([])}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-500 hover:text-rose-700 hover:border-rose-200 cursor-pointer"
                        >
                          Clear All
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                      {ADMIN_PERMISSION_GROUPS.map((groupName) => {
                        const groupPerms = ADMIN_PERMISSION_LIST.filter((p) => p.group === groupName);
                        return (
                          <div
                            key={groupName}
                            className="rounded-lg border border-slate-200 bg-white p-3 space-y-2"
                          >
                            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                              {groupName}
                            </div>
                            <div className="space-y-2">
                              {groupPerms.map((perm) => {
                                const checked = newStaffPermissions.includes(perm.key);
                                return (
                                  <label
                                    key={perm.key}
                                    className="flex items-start gap-2 cursor-pointer select-none"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => handleToggleNewStaffPerm(perm.key)}
                                      className="mt-0.5 rounded border-slate-300 accent-slate-900"
                                    />
                                    <div className="leading-snug">
                                      <div className="font-semibold text-slate-900">{perm.label}</div>
                                      <div className="text-[10px] text-slate-500">{perm.description}</div>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <p className="text-[11px] text-slate-500">
                        Only the owner can add more than ₹100 at a time, deduct wallet funds, or manage admin staff.
                      </p>
                      <button
                        type="submit"
                        disabled={savingStaff || newStaffPermissions.length === 0}
                        className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        {savingStaff
                          ? 'Saving...'
                          : editingStaffEmail
                            ? 'Save Admin Permissions'
                            : 'Grant Admin Access'}
                      </button>
                    </div>
                  </form>
                )}

                {staff.length === 0 ? (
                  <p className="text-xs text-slate-500">No additional staff accounts configured yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {staff.map((m) => {
                      const effPerms = resolveEffectivePermissions('staff', m.permissions);
                      return (
                        <div
                          key={m.email}
                          className="px-4 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3 text-xs"
                        >
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-semibold text-slate-900">{m.email}</span>
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                  m.active
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-100 text-slate-500 border-slate-200'
                                }`}
                              >
                                {m.active ? 'Active' : 'Revoked'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              OTP Gmail:{' '}
                              <span className="text-slate-800 font-semibold">
                                {m.otpEmail || m.email}
                              </span>
                              {' · '}Added by {m.addedBy} · {formatDateTime(m.createdAt)}
                            </div>
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {effPerms.length === ALL_STAFF_PERMISSIONS.length ? (
                                <span className="px-2 py-0.5 rounded bg-violet-50 border border-violet-200 text-violet-800 text-[10px] font-semibold">
                                  Full Staff Access (≤₹100 funds cap)
                                </span>
                              ) : effPerms.length === 0 ? (
                                <span className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-semibold">
                                  No Permissions
                                </span>
                              ) : (
                                effPerms.map((p) => (
                                  <span
                                    key={p}
                                    className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-semibold"
                                  >
                                    {getPermissionShortLabel(p)}
                                  </span>
                                ))
                              )}
                            </div>
                          </div>
                          {effectiveRole === 'owner' && (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleEditStaffMember(m)}
                                disabled={savingStaff}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer"
                              >
                                Edit Permissions
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleStaff(m)}
                                disabled={savingStaff}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer"
                              >
                                {m.active ? 'Revoke' : 'Enable'}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="text-base font-bold text-slate-900">Server Admin Audit Logs</h2>
                {auditLogs.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No admin mutations logged yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Operator</th>
                          <th className="py-2 pr-3">Target</th>
                          <th className="py-2 pr-3">Details</th>
                          <th className="py-2 text-right">Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {auditLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="py-2 pr-3 font-mono font-semibold text-slate-900">{log.action}</td>
                            <td className="py-2 pr-3 font-mono text-slate-600">{log.actorEmail}</td>
                            <td className="py-2 pr-3 font-mono text-slate-700">
                              {log.targetType} #{log.targetId}
                            </td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-slate-500 max-w-[260px] truncate">
                              {JSON.stringify(log.details)}
                            </td>
                            <td className="py-2 text-right font-mono text-[11px] text-slate-500">
                              {formatDateTime(log.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Order Status History Modal */}
      {historyOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-2xl p-5 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <div className="font-mono font-bold text-violet-700">Order #{historyOrder.id}</div>
                <h3 className="text-sm font-extrabold text-slate-900 mt-0.5">{historyOrder.serviceName}</h3>
              </div>
              <button
                type="button"
                onClick={() => setHistoryOrder(null)}
                aria-label="Close order history modal"
                className="text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {loadingHistory ? (
              <div className="py-6 text-center text-slate-500">Loading history…</div>
            ) : historyItems.length === 0 ? (
              <div className="py-6 text-center text-slate-500">No history events logged yet.</div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {historyItems.map((h) => (
                  <div key={h.id} className="p-3 space-y-0.5">
                    <div className="flex justify-between gap-2">
                      <span className="font-bold text-slate-900">
                        {h.previousStatus ? `${h.previousStatus} → ${h.nextStatus}` : h.nextStatus}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">{formatDateTime(h.createdAt)}</span>
                    </div>
                    <div className="font-mono text-[10px] text-violet-700">{h.source}</div>
                    {h.note && <div className="text-slate-600">{h.note}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Owner-Only Add Funds Second-Step Confirmation Modal */}
      {confirmFundsModal && (() => {
        const isCredit = confirmFundsModal.amountInr >= 0;
        const projectedBalance =
          confirmFundsModal.currentBalanceInr !== null
            ? Number((confirmFundsModal.currentBalanceInr + confirmFundsModal.amountInr).toFixed(2))
            : null;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-funds-modal-title"
          >
            <div className="w-full max-w-md rounded-2xl bg-white border border-amber-300 shadow-2xl p-6 space-y-4 text-xs">
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                <div className="flex items-start gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 id="confirm-funds-modal-title" className="text-base font-extrabold text-slate-900">
                      {isCredit ? 'Are you sure you want to add funds?' : 'Are you sure you want to adjust funds?'}
                    </h3>
                    <p className="text-slate-500 mt-0.5">
                      Please double-check the customer account and amount before confirming.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={adjustingWallet}
                  onClick={() => setConfirmFundsModal(null)}
                  aria-label="Close confirmation dialog"
                  className="text-slate-400 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Customer Email</span>
                  <span className="font-semibold text-slate-900 truncate">
                    {confirmFundsModal.email || 'Not on file'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Customer UID</span>
                  <span className="font-mono text-[11px] text-slate-800 truncate">{confirmFundsModal.uid}</span>
                </div>
                {confirmFundsModal.currentBalanceInr !== null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Current Balance</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {formatInr(confirmFundsModal.currentBalanceInr)}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-2">
                  <span className="font-semibold text-slate-700">
                    {isCredit ? 'Amount to Add' : 'Amount to Deduct'}
                  </span>
                  <span
                    className={`font-mono text-sm font-extrabold ${isCredit ? 'text-emerald-700' : 'text-rose-700'}`}
                  >
                    {isCredit ? '+' : ''}
                    {formatInr(confirmFundsModal.amountInr)}
                  </span>
                </div>
                {projectedBalance !== null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-700">New Balance After Transfer</span>
                    <span className="font-mono text-sm font-extrabold text-slate-900">
                      {formatInr(projectedBalance)}
                    </span>
                  </div>
                )}
                <div className="border-t border-slate-200 pt-2">
                  <span className="text-slate-500 block mb-0.5">Reason</span>
                  <p className="text-slate-800 font-medium break-words">{confirmFundsModal.reason}</p>
                </div>
              </div>

              <label className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 p-3 text-[11px] text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmFundsModal.doubleChecked}
                  onChange={(e) =>
                    setConfirmFundsModal((prev) => (prev ? { ...prev, doubleChecked: e.target.checked } : null))
                  }
                  className="mt-0.5"
                />
                <span>
                  Yes, I really want to {isCredit ? 'add' : 'deduct'}{' '}
                  <strong>{formatInr(Math.abs(confirmFundsModal.amountInr))}</strong>{' '}
                  {isCredit ? 'to' : 'from'} <strong>{confirmFundsModal.email || confirmFundsModal.uid}</strong>. Next,
                  you&apos;ll enter a 6-digit confirmation OTP.
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={adjustingWallet}
                  onClick={() => setConfirmFundsModal(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  No, Go Back
                </button>
                <button
                  type="button"
                  disabled={adjustingWallet || !confirmFundsModal.doubleChecked}
                  onClick={handleConfirmFundsTransfer}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                >
                  {adjustingWallet ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Sending OTP...</span>
                    </>
                  ) : (
                    <span>Send OTP &amp; Continue</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Explicit Manual Wallet Adjustment Modal */}
      {adjModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSubmitAdjModal}
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 space-y-3.5 text-xs"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  {adjModal.step === 'confirm' ? 'Confirm Amount & Send OTP' : 'Manual Wallet Adjustment'}
                </h3>
                <p className="text-slate-500 font-mono text-[11px] mt-0.5">
                  UID: {adjModal.uid}
                  {adjModal.orderId ? ` · Order #${adjModal.orderId}` : ''}
                  {adjModal.ticketId ? ` · Ticket #${adjModal.ticketId}` : ''}
                  {adjModal.sessionId ? ` · QR Session #${adjModal.sessionId}` : ''}
                </p>
              </div>
              <button
                type="button"
                disabled={adjModal.submitting}
                onClick={() => setAdjModal(null)}
                aria-label="Close adjustment modal"
                className="text-slate-500 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {adjModal.step === 'form' ? (
              <>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700">
                    {isOwner
                      ? 'Amount (INR, negative to debit)'
                      : `Amount (INR — Admin limit: max ₹${STAFF_MAX_FUND_ADD_INR})`}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min={!isOwner ? '0.01' : undefined}
                    max={!isOwner ? String(STAFF_MAX_FUND_ADD_INR) : undefined}
                    required
                    value={adjModal.amount}
                    onChange={(e) => setAdjModal((prev) => (prev ? { ...prev, amount: e.target.value } : null))}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700">Audit Reason (required)</span>
                  <textarea
                    rows={2}
                    required
                    value={adjModal.reason}
                    onChange={(e) => setAdjModal((prev) => (prev ? { ...prev, reason: e.target.value } : null))}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700">Idempotency Key</span>
                  <input
                    type="text"
                    required
                    value={adjModal.idempotencyKey}
                    onChange={(e) => setAdjModal((prev) => (prev ? { ...prev, idempotencyKey: e.target.value } : null))}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 font-mono text-[11px]"
                  />
                </label>
                <label className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={adjModal.confirmed}
                    onChange={(e) => setAdjModal((prev) => (prev ? { ...prev, confirmed: e.target.checked } : null))}
                    className="mt-0.5"
                  />
                  <span>I confirm this manual adjustment is verified and authorized. Automatic refunds are disabled.</span>
                </label>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAdjModal(null)}
                    className="px-4 py-2 rounded-lg border border-slate-200 font-semibold text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={adjModal.submitting || !adjModal.confirmed}
                    className="px-4 py-2 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    Continue to Confirm
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 space-y-2 text-[11px] text-amber-950">
                  <div className="flex items-center gap-2 font-bold text-amber-900">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>Final Double-Check Before OTP</span>
                  </div>
                  <p>
                    You are about to{' '}
                    <strong>{Number(adjModal.amount) >= 0 ? 'credit' : 'debit'}</strong>{' '}
                    <strong className="font-mono">{formatInr(Math.abs(Number(adjModal.amount) || 0))}</strong>{' '}
                    {Number(adjModal.amount) >= 0 ? 'to' : 'from'} customer UID{' '}
                    <span className="font-mono font-semibold">{adjModal.uid}</span>.
                  </p>
                  <p className="text-amber-900">
                    <strong>Reason:</strong> {adjModal.reason}
                  </p>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={adjModal.submitting}
                    onClick={() => setAdjModal((prev) => (prev ? { ...prev, step: 'form' } : null))}
                    className="px-4 py-2 rounded-lg border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    No, Go Back
                  </button>
                  <button
                    type="submit"
                    disabled={adjModal.submitting || !adjModal.confirmed}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                  >
                    {adjModal.submitting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Sending OTP...</span>
                      </>
                    ) : (
                      <span>Send OTP &amp; Continue</span>
                    )}
                  </button>
                </div>
              </>
            )}
          </form>
        </div>
      )}

      {/* Confirmation OTP Modal (shared by Add Funds, Manual Adjust & Payment Verification) */}
      {otpModal && (() => {
        const secsLeft = Math.max(0, Math.ceil((otpModal.expiresAtMs - otpNowMs) / 1000));
        const minsPart = Math.floor(secsLeft / 60);
        const secsPart = String(secsLeft % 60).padStart(2, '0');
        const cooldownLeft = Math.max(0, Math.ceil((otpModal.cooldownUntilMs - otpNowMs) / 1000));
        const expired = secsLeft <= 0;
        return (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-otp-modal-title"
          >
            <form
              onSubmit={handleSubmitOtpModal}
              className="w-full max-w-md rounded-2xl bg-white border border-violet-200 shadow-2xl p-6 space-y-4 text-xs"
            >
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                <div className="flex items-start gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-violet-100 text-violet-700 flex items-center justify-center shrink-0">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 id="admin-otp-modal-title" className="text-base font-extrabold text-slate-900">
                      {otpModal.title}
                    </h3>
                    <p className="text-slate-500 mt-0.5 break-words">{otpModal.summary}</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={otpModal.submitting}
                  onClick={() => setOtpModal(null)}
                  aria-label="Close OTP dialog"
                  className="text-slate-400 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {otpModal.delivery === 'gmail' ? (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-emerald-950 space-y-0.5">
                  <div className="font-bold">OTP Sent via Gmail</div>
                  <p className="text-[11px] text-emerald-900">
                    Enter the 6-digit confirmation code sent from your Gmail to{' '}
                    <strong className="font-mono">{otpModal.maskedEmail}</strong>.
                  </p>
                </div>
              ) : otpModal.delivery === 'email' ? (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-emerald-950 space-y-0.5">
                  <div className="font-bold">OTP Sent to Your Email</div>
                  <p className="text-[11px] text-emerald-900">
                    Enter the 6-digit confirmation code sent to <strong className="font-mono">{otpModal.maskedEmail}</strong>.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl bg-amber-50 border border-amber-300 p-3 text-amber-950 space-y-2">
                  <div className="font-bold">Preview Mode — Gmail Not Connected</div>
                  <p className="text-[11px] text-amber-900">
                    Connect your Gmail account to email OTPs directly to{' '}
                    <strong className="font-mono">{otpModal.maskedEmail}</strong> without buying a domain.
                  </p>
                  <button
                    type="button"
                    disabled={connectingGmail || otpModal.sending}
                    onClick={async () => {
                      const connected = await handleConnectGmail();
                      if (!connected) return;
                      if (cooldownLeft <= 0) {
                        await handleResendOtp(connected.accessToken);
                      } else {
                        toast(
                          `Gmail connected! Click Resend OTP in ${cooldownLeft}s to receive the code in your Gmail.`,
                          'info'
                        );
                      }
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                  >
                    {connectingGmail ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Mail className="h-3.5 w-3.5" />
                    )}
                    <span>{connectingGmail ? 'Connecting Gmail...' : 'Connect Gmail Now'}</span>
                  </button>
                  {otpModal.previewOtp && (
                    <div className="font-mono text-lg font-extrabold tracking-[0.35em] text-center bg-white border border-amber-200 rounded-lg py-1.5 text-slate-900">
                      {otpModal.previewOtp}
                    </div>
                  )}
                </div>
              )}

              <label className="block space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">6-Digit Confirmation OTP</span>
                  <span className={`font-mono text-[11px] font-bold ${expired ? 'text-rose-600' : 'text-slate-500'}`}>
                    {expired ? 'Expired' : `Expires in ${minsPart}:${secsPart}`}
                  </span>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  required
                  value={otpModal.code}
                  onChange={(e) =>
                    setOtpModal((prev) =>
                      prev
                        ? { ...prev, code: e.target.value.replace(/\D/g, '').slice(0, 6), error: '' }
                        : null
                    )
                  }
                  placeholder="000000"
                  className="w-full px-4 py-3 rounded-xl border border-slate-300 font-mono text-center text-2xl font-extrabold tracking-[0.4em] text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
              </label>

              {otpModal.error && (
                <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-[11px] font-semibold text-rose-800">
                  {otpModal.error}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={otpModal.sending || otpModal.submitting || cooldownLeft > 0}
                  onClick={() => void handleResendOtp()}
                  className="text-[11px] font-bold text-violet-700 hover:underline disabled:text-slate-400 disabled:no-underline cursor-pointer"
                >
                  {otpModal.sending
                    ? 'Sending...'
                    : cooldownLeft > 0
                      ? `Resend OTP in ${cooldownLeft}s`
                      : 'Resend OTP'}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={otpModal.submitting}
                    onClick={() => setOtpModal(null)}
                    className="px-4 py-2 rounded-lg border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={otpModal.submitting || expired || otpModal.code.length !== 6}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                  >
                    {otpModal.submitting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Verifying...</span>
                      </>
                    ) : (
                      <span>Verify OTP &amp; Confirm</span>
                    )}
                  </button>
                </div>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Cancel QR Transaction Confirmation Modal */}
      {cancelModalSession && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-qr-modal-title"
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 text-xs shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 id="cancel-qr-modal-title" className="text-base font-bold text-slate-900">
                  Cancel Transaction?
                </h3>
                <p className="text-slate-500 mt-0.5">
                  This marks the QR payment session as cancelled and stops auto-crediting or reminders.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelModalSession(null)}
                disabled={cancellingSessionId === cancelModalSession.sessionId}
                className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-50 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-1.5 font-mono text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-sans">Order / Session</span>
                <span className="font-semibold text-slate-900 truncate">
                  {cancelModalSession.externalOrderId || cancelModalSession.sessionId}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-sans">Customer</span>
                <span className="font-semibold text-slate-900 truncate">
                  {cancelModalSession.email}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-sans">Amount</span>
                <span className="font-bold text-slate-900">
                  {formatInr(cancelModalSession.payableAmountInr ?? cancelModalSession.amountInr)}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCancelModalSession(null)}
                disabled={cancellingSessionId === cancelModalSession.sessionId}
                className="px-4 py-2 rounded-lg border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                Keep Session
              </button>
              <button
                type="button"
                disabled={cancellingSessionId === cancelModalSession.sessionId}
                onClick={() => handleCancelPaymentSession(cancelModalSession.sessionId)}
                className="px-4 py-2 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {cancellingSessionId === cancelModalSession.sessionId
                  ? 'Cancelling...'
                  : 'Confirm Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Order Batch Delivery Tracker Modal */}
      {batchModalOrder && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="order-batch-modal-title"
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-2xl w-full max-h-[85vh] flex flex-col shadow-xl text-xs">
            <div className="flex items-start justify-between gap-3 p-5 border-b border-slate-200">
              <div>
                <h3 id="order-batch-modal-title" className="text-base font-bold text-slate-900">
                  Batch Delivery Schedule · Order #{batchModalOrder.id}
                </h3>
                <p className="text-slate-500 mt-0.5 truncate max-w-lg">
                  {batchModalOrder.serviceName} · {batchModalOrder.quantity.toLocaleString()} total qty
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBatchModalOrder(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 flex-1">
              {loadingBatches ? (
                <div className="py-10 flex items-center justify-center gap-2 text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading batch schedule...</span>
                </div>
              ) : orderBatches.length === 0 ? (
                <div className="py-10 text-center text-slate-500 border border-dashed border-slate-200 rounded-xl">
                  No batch records found for this order.
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-2 px-3">Batch</th>
                        <th className="py-2 px-3 text-right">Qty</th>
                        <th className="py-2 px-3">Status</th>
                        <th className="py-2 px-3">Scheduled</th>
                        <th className="py-2 px-3">Provider ID</th>
                        <th className="py-2 px-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {orderBatches.map((b) => {
                        const statusClass =
                          b.status === 'completed'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : b.status === 'failed'
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : b.status === 'cancelled'
                                ? 'bg-slate-100 text-slate-600 border-slate-200'
                                : b.status === 'dispatched' || b.status === 'dispatching'
                                  ? 'bg-blue-50 text-blue-700 border-blue-200'
                                  : 'bg-amber-50 text-amber-700 border-amber-200';
                        return (
                          <tr key={b.batchId} className="align-top hover:bg-slate-50/70">
                            <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">
                              #{b.batchIndex}/{b.totalBatches}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                              {b.quantity.toLocaleString()}
                              {b.remains > 0 && b.status !== 'scheduled' && (
                                <div className="text-[10px] text-slate-400">Rem: {b.remains.toLocaleString()}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className={`inline-block px-2 py-0.5 rounded border font-semibold capitalize ${statusClass}`}>
                                {b.status}
                              </span>
                              {b.lastError && (
                                <div className="mt-1 text-[10px] text-red-600 max-w-[180px] break-words">
                                  {b.lastError}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                              {new Date(b.scheduledAt).toLocaleString()}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700">
                              {b.providerOrderId ? `#${b.providerOrderId}` : '—'}
                              {b.providerRawStatus && (
                                <div className="text-[10px] text-slate-400">{b.providerRawStatus}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              {b.status === 'scheduled' && (
                                <button
                                  type="button"
                                  disabled={batchActionId !== null || !providerConfigured}
                                  onClick={() => void handleDispatchBatchNow(batchModalOrder.id, b.batchId)}
                                  className="px-2.5 py-1 rounded-md border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold disabled:opacity-50 cursor-pointer"
                                >
                                  {batchActionId === b.batchId ? 'Sending...' : 'Send Now'}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 p-4 border-t border-slate-200 bg-slate-50 rounded-b-2xl">
              <div className="text-[11px] text-slate-500">
                {orderBatches.filter((b) => b.status === 'scheduled').length} scheduled remaining
              </div>
              <div className="flex items-center gap-2">
                {orderBatches.some((b) => b.status === 'scheduled') && (
                  <button
                    type="button"
                    disabled={batchActionId !== null}
                    onClick={() => void handleCancelScheduledBatches(batchModalOrder.id)}
                    className="px-3.5 py-2 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {batchActionId === 'cancel_all' ? 'Cancelling...' : 'Cancel Remaining'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setBatchModalOrder(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 bg-white font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
