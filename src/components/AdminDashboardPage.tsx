import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Database,
  DollarSign,
  Inbox,
  Layers,
  ListOrdered,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import { usePanel } from '../context/PanelContext';
import { GoogleSignInButton } from './GoogleSignInButton';
import type {
  AdminAuditLog,
  AdminCustomerSummary,
  AdminPaymentLedgerRow,
  AdminPaymentSessionRow,
  AdminStaffMember,
  ContactInquiry,
  OrderDispatchStatus,
  OrderStatus,
  PlatformKey,
  ServiceKind,
  SmmOrder,
  SmmService,
  SupportTicket,
} from '../types/smm';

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
    totalRevenueInr: number;
    totalProviderCostInr: number;
    totalProfitInr: number;
    totalWalletLiabilityInr: number;
    totalDepositsInr: number;
    pendingOrdersCount: number;
    openTicketsCount: number;
    newInquiriesCount: number;
  };
  luvsmmConfigured: boolean;
  luvsmmBalance: { balance: number; currency: string } | null;
  luvsmmError: string | null;
  famgatewayConfigured: boolean;
  databaseConfigured: boolean;
  canonicalAppUrl: string;
  ownerEmail: string;
  role: 'owner' | 'staff';
}

interface LuvSmmUpstreamService {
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

const ADMIN_TABS: { id: AdminTab; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'orders', label: 'Orders & Sync', icon: ListOrdered },
  { id: 'customers', label: 'Customers & Wallets', icon: Users },
  { id: 'payments', label: 'Payments & Ledger', icon: Wallet },
  { id: 'tickets', label: 'Tickets & Inquiries', icon: MessageSquare },
  { id: 'catalog', label: 'Catalog & LuvSMM', icon: Layers },
  { id: 'staff', label: 'Staff & Audit Logs', icon: ShieldCheck },
];

const PLATFORM_OPTIONS: Exclude<PlatformKey, 'All'>[] = [
  'Website Traffic',
  'YouTube',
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
  const [ownerEmail, setOwnerEmail] = useState('');
  const [googleError, setGoogleError] = useState('');

  // Data states
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [orders, setOrders] = useState<SmmOrder[]>([]);
  const [luvsmmConfigured, setLuvsmmConfigured] = useState(false);
  const [customers, setCustomers] = useState<AdminCustomerSummary[]>([]);
  const [sessions, setSessions] = useState<AdminPaymentSessionRow[]>([]);
  const [ledger, setLedger] = useState<AdminPaymentLedgerRow[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [inquiries, setInquiries] = useState<ContactInquiry[]>([]);
  const [catalog, setCatalog] = useState<SmmService[]>([]);
  const [staff, setStaff] = useState<AdminStaffMember[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);
  const [loadingTab, setLoadingTab] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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

  // Customers adjustment
  const [customerQuery, setCustomerQuery] = useState('');
  const [adjustUid, setAdjustUid] = useState('');
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustingWallet, setAdjustingWallet] = useState(false);

  // Payments subtab
  const [paymentSubTab, setPaymentSubTab] = useState<'ledger' | 'sessions'>('ledger');

  // Tickets & Inquiries
  const [supportSubTab, setSupportSubTab] = useState<'tickets' | 'inquiries'>('tickets');
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [ticketReplyText, setTicketReplyText] = useState('');
  const [ticketReplyStatus, setTicketReplyStatus] = useState<SupportTicket['status']>('Answered');
  const [sendingReply, setSendingReply] = useState(false);
  const [inquiryNotes, setInquiryNotes] = useState<Record<number, string>>({});
  const [inquiryStatuses, setInquiryStatuses] = useState<Record<number, ContactInquiry['status']>>({});
  const [savingInquiryId, setSavingInquiryId] = useState<number | null>(null);

  // Catalog & LuvSMM
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'active' | 'legacy'>('all');
  const [catalogFormOpen, setCatalogFormOpen] = useState(false);
  const [catServiceId, setCatServiceId] = useState('9002');
  const [catProviderId, setCatProviderId] = useState('');
  const [catPlatform, setCatPlatform] = useState<Exclude<PlatformKey, 'All'>>('YouTube');
  const [catCategory, setCatCategory] = useState('YouTube Video Discovery Campaigns');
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
  const [catCancel, setCatCancel] = useState(true);
  const [catDescription, setCatDescription] = useState('');
  const [catActive, setCatActive] = useState(true);
  const [savingService, setSavingService] = useState(false);
  const [togglingServiceId, setTogglingServiceId] = useState<number | null>(null);

  const [upstreamServices, setUpstreamServices] = useState<LuvSmmUpstreamService[]>([]);
  const [loadingUpstream, setLoadingUpstream] = useState(false);
  const [upstreamQuery, setUpstreamQuery] = useState('');
  const [upstreamError, setUpstreamError] = useState('');

  // Staff
  const [newStaffEmail, setNewStaffEmail] = useState('');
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
      throw new Error((json as { error?: string }).error || `Request failed (${res.status}).`);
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
        ownerEmail: string;
      }>('session');
      if (data.isAdmin) {
        setSessionState('authorized');
        setSessionEmail(data.email);
        setOwnerEmail(data.ownerEmail);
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
      setLoadingTab(true);
      try {
        if (targetTab === 'overview') {
          const data = await adminFetch<AdminOverviewData>('overview');
          setOverview(data);
          setLuvsmmConfigured(data.luvsmmConfigured);
        } else if (targetTab === 'orders') {
          const data = await adminFetch<{ orders: SmmOrder[]; luvsmmConfigured: boolean }>('orders');
          setOrders(data.orders);
          setLuvsmmConfigured(data.luvsmmConfigured);
        } else if (targetTab === 'customers') {
          const data = await adminFetch<{ customers: AdminCustomerSummary[] }>('customers');
          setCustomers(data.customers);
        } else if (targetTab === 'payments') {
          const data = await adminFetch<{
            sessions: AdminPaymentSessionRow[];
            ledger: AdminPaymentLedgerRow[];
          }>('payments');
          setSessions(data.sessions);
          setLedger(data.ledger);
        } else if (targetTab === 'tickets') {
          const [tData, iData] = await Promise.all([
            adminFetch<{ tickets: SupportTicket[] }>('tickets'),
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
          const data = await adminFetch<{ services: SmmService[] }>('catalog');
          setCatalog(data.services);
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
        toast(err instanceof Error ? err.message : 'Unable to load admin data.', 'error');
      } finally {
        setLoadingTab(false);
      }
    },
    [adminFetch, sessionState, toast]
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
      return `${o.id} ${o.uid ?? ''} ${o.serviceName} ${o.providerOrderId ?? ''} ${o.link}`.toLowerCase().includes(q);
    });
  }, [orders, orderQuery, orderStatusFilter]);

  // Filtered Customers
  const filteredCustomers = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter((c) => `${c.uid} ${c.email ?? ''}`.toLowerCase().includes(q));
  }, [customers, customerQuery]);

  // Filtered Catalog
  const filteredCatalog = useMemo(() => {
    return catalog.filter((s) => {
      if (catalogFilter === 'active') return Boolean(s.isActive) && s.serviceKind !== 'legacy_restricted';
      if (catalogFilter === 'legacy') return s.serviceKind === 'legacy_restricted' || !s.isActive;
      return true;
    });
  }, [catalog, catalogFilter]);

  // Filtered Upstream LuvSMM services
  const filteredUpstream = useMemo(() => {
    const q = upstreamQuery.trim().toLowerCase();
    if (!q) return upstreamServices.slice(0, 60);
    return upstreamServices
      .filter((s) => `${s.service} ${s.name} ${s.category}`.toLowerCase().includes(q))
      .slice(0, 60);
  }, [upstreamServices, upstreamQuery]);

  const selectedTicket = useMemo(
    () => tickets.find((t) => t.id === selectedTicketId) ?? tickets[0] ?? null,
    [selectedTicketId, tickets]
  );

  // Order Actions
  const handleSyncOrders = async (orderId?: number) => {
    if (orderId) setActingOrderId(orderId);
    else setSyncingBatch(true);
    try {
      const data = await adminFetch<{ syncedCount: number; refundedCount: number; orders: SmmOrder[] }>('orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'sync_provider', orderId }),
      });
      setOrders(data.orders);
      toast(
        data.syncedCount > 0
          ? `Synced ${data.syncedCount} order(s)${data.refundedCount > 0 ? ` (${data.refundedCount} auto-refunded)` : ''}.`
          : 'No open LuvSMM-linked orders needed updates.',
        'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'LuvSMM sync failed.', 'error');
    } finally {
      setSyncingBatch(false);
      setActingOrderId(null);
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
      toast(`Order #${orderId} dispatched to LuvSMM (#${data.order.providerOrderId}).`, 'success');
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
      const res = await adminFetch<{ order: SmmOrder; refundedInr: number }>('orders', {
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

  const handleCancelAndRefundOrder = async (order: SmmOrder) => {
    setActingOrderId(order.id);
    try {
      const res = await adminFetch<{ order: SmmOrder; refundedInr: number }>('refunds', {
        method: 'POST',
        body: JSON.stringify({
          orderId: order.id,
          reason: 'Cancelled & refunded by Admin',
          tryProviderCancel: true,
        }),
      });
      setOrders((prev) => prev.map((o) => (o.id === order.id ? res.order : o)));
      toast(
        res.refundedInr > 0
          ? `Order #${order.id} cancelled and ${formatInr(res.refundedInr)} refunded to wallet.`
          : `Order #${order.id} marked Cancelled.`,
        'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Refund failed.', 'error');
    } finally {
      setActingOrderId(null);
    }
  };

  // Customer Wallet Adjust
  const handleAdjustWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    const uid = adjustUid.trim();
    const amount = Number(adjustAmount);
    const reason = adjustReason.trim();
    if (!uid) {
      toast('Select or enter a customer UID.', 'error');
      return;
    }
    if (!Number.isFinite(amount) || amount === 0) {
      toast('Enter a non-zero INR amount (negative to debit).', 'error');
      return;
    }
    if (reason.length < 3) {
      toast('Enter an audit reason (minimum 3 characters).', 'error');
      return;
    }
    setAdjustingWallet(true);
    try {
      const res = await adminFetch<{ ok: boolean; balanceInr: number }>('customers', {
        method: 'POST',
        body: JSON.stringify({ uid, amountInr: amount, reason }),
      });
      toast(`Wallet updated. New balance: ${formatInr(res.balanceInr)}.`, 'success');
      setAdjustAmount('');
      setAdjustReason('');
      await loadTabData('customers');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Wallet adjustment failed.', 'error');
    } finally {
      setAdjustingWallet(false);
    }
  };

  // Ticket Reply
  const handleAdminReplyTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !ticketReplyText.trim()) return;
    setSendingReply(true);
    try {
      const res = await adminFetch<{ ticket: SupportTicket }>('tickets', {
        method: 'POST',
        body: JSON.stringify({
          ticketId: selectedTicket.id,
          text: ticketReplyText.trim(),
          status: ticketReplyStatus,
        }),
      });
      setTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? res.ticket : t)));
      setTicketReplyText('');
      toast(`Reply sent on ticket #${res.ticket.id}.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to send reply.', 'error');
    } finally {
      setSendingReply(false);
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

  const populateCatalogForm = (svc: SmmService) => {
    setCatServiceId(String(svc.id));
    setCatProviderId(svc.providerServiceId ? String(svc.providerServiceId) : '');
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
    setCatCancel(svc.cancel);
    setCatDescription(svc.description);
    setCatActive(Boolean(svc.isActive));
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
          cancel: catCancel,
          description: catDescription,
          isActive: catKind === 'legacy_restricted' ? false : catActive,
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

  const handleFetchLuvSmmServices = async () => {
    setLoadingUpstream(true);
    setUpstreamError('');
    try {
      const res = await adminFetch<{ configured: boolean; services?: LuvSmmUpstreamService[]; error?: string }>(
        'luvsmm&op=services'
      );
      if (!res.configured) {
        setUpstreamError('LUVSMM_API_KEY is not configured on the server yet.');
        setUpstreamServices([]);
      } else {
        setUpstreamServices(res.services ?? []);
        toast(`Loaded ${res.services?.length ?? 0} services from LuvSMM v2.`, 'success');
      }
    } catch (err) {
      setUpstreamError(err instanceof Error ? err.message : 'Failed to fetch LuvSMM catalog.');
    } finally {
      setLoadingUpstream(false);
    }
  };

  const handleUseUpstreamService = (up: LuvSmmUpstreamService) => {
    const nextId =
      catalog.reduce((maxId, s) => (s.id > maxId ? s.id : maxId), 9000) + 1;
    setCatServiceId(String(nextId));
    setCatProviderId(String(up.service));
    setCatName(up.name);
    setCatCategory(up.category || 'Creator & Advertising Campaigns');
    setCatKind('ad_campaign');
    const rate = Number(up.rate) || 0;
    setCatProviderRate(rate.toFixed(2));
    setCatMarkup('35');
    setCatCustomerRate((rate * 1.35).toFixed(2));
    setCatMin(String(up.min || 100));
    setCatMax(String(up.max || 100000));
    setCatRefill(Boolean(up.refill));
    setCatCancel(Boolean(up.cancel));
    setCatDescription(`Upstream LuvSMM #${up.service} (${up.category}). Verify ad/traffic policy compliance before enabling.`);
    setCatActive(true);
    setCatalogFormOpen(true);
  };

  // Staff Management
  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStaffEmail.trim()) return;
    setSavingStaff(true);
    try {
      const res = await adminFetch<{ member: AdminStaffMember }>('staff', {
        method: 'POST',
        body: JSON.stringify({ email: newStaffEmail.trim(), active: true }),
      });
      setStaff((prev) => {
        const exists = prev.some((m) => m.email === res.member.email);
        return exists
          ? prev.map((m) => (m.email === res.member.email ? res.member : m))
          : [...prev, res.member];
      });
      setNewStaffEmail('');
      toast(`Staff access granted for ${res.member.email}.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to add staff email.', 'error');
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
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-20 text-center">
        <div className="inline-flex items-center gap-2.5 text-sm font-semibold text-slate-600 bg-white border border-slate-200 px-5 py-3 rounded-xl">
          <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
          <span>Verifying server-side admin session...</span>
        </div>
      </section>
    );
  }

  if (sessionState === 'unauth' || !user) {
    return (
      <section className="max-w-md mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 space-y-5">
          <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-extrabold text-slate-900">PulseSMM Admin Console</h1>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
              Sign in with the verified owner Google account or an authorized staff account to manage orders, LuvSMM catalog rates, wallets, and support.
            </p>
          </div>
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
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              {googleError}
            </div>
          )}
        </div>
      </section>
    );
  }

  if (sessionState === 'forbidden' || !isAdmin) {
    return (
      <section className="max-w-lg mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-red-200 rounded-2xl p-8 space-y-4">
          <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-red-700 bg-red-50 border border-red-200 px-2.5 py-1 rounded-md">
            <ShieldCheck className="h-4 w-4" />
            <span>403 Forbidden</span>
          </div>
          <h1 className="text-xl font-extrabold text-slate-900">Server-Verified Admin Access Required</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Signed-in account <span className="font-mono font-semibold text-slate-900">{user.email}</span> is not authorized as an owner or active staff administrator on the server.
          </p>
          <div className="pt-2 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => navigate('/dashboard')}
              className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 cursor-pointer"
            >
              Return to User Dashboard
            </button>
            <button
              type="button"
              onClick={verifyServerSession}
              className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Re-check Server Access
            </button>
          </div>
        </div>
      </section>
    );
  }

  const activeTabLabel = ADMIN_TABS.find((t) => t.id === tab)?.label ?? 'Overview';
  const effectiveRole = overview?.role ?? adminRole ?? 'staff';
  const webhookUrl = `${overview?.canonicalAppUrl ?? 'https://smm-panel-beta-tan.vercel.app'}/api/payments/famgateway/webhook`;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
      {/* Top Bar */}
      <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <span>Admin</span>
            <span>/</span>
            <span className="text-slate-900">{activeTabLabel}</span>
            <span className="ml-2 px-2 py-0.5 rounded border border-violet-200 bg-violet-50 text-violet-700 uppercase font-mono text-[11px]">
              {effectiveRole}
            </span>
          </div>
          <h1 className="text-xl font-extrabold text-slate-900 mt-1 truncate">
            PulseSMM Operations Console
          </h1>
          <p className="text-xs text-slate-500 font-mono truncate mt-0.5">
            Verified operator: {sessionEmail || user.email}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => loadTabData(tab)}
            disabled={loadingTab}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingTab ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>User Panel</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Workspace Canvas: Sidebar (240px) + Content */}
      <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-6 items-start">
        <aside className="bg-white border border-slate-200 rounded-xl p-2 flex lg:flex-col gap-1 overflow-x-auto">
          {ADMIN_TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer lg:w-full text-left ${
                  active
                    ? 'bg-violet-600 text-white'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </aside>

        <main className="min-w-0 space-y-6">
          {/* TAB 1: OVERVIEW */}
          {tab === 'overview' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {[
                  { label: 'Order Revenue', value: formatInr(overview?.stats.totalRevenueInr ?? 0), sub: 'Non-cancelled orders' },
                  { label: 'LuvSMM Cost', value: formatInr(overview?.stats.totalProviderCostInr ?? 0), sub: 'Recorded wholesale cost' },
                  { label: 'Net Margin', value: formatInr(overview?.stats.totalProfitInr ?? 0), sub: 'Customer charge minus cost' },
                  { label: 'Wallet Liability', value: formatInr(overview?.stats.totalWalletLiabilityInr ?? 0), sub: 'Current customer balances' },
                  { label: 'Verified Deposits', value: formatInr(overview?.stats.totalDepositsInr ?? 0), sub: 'FamGateway Neon ledger' },
                  { label: 'Pending Orders', value: String(overview?.stats.pendingOrdersCount ?? 0), sub: 'Queue requiring action' },
                  { label: 'Open Tickets', value: String(overview?.stats.openTicketsCount ?? 0), sub: 'Support threads open' },
                  { label: 'New Inquiries', value: String(overview?.stats.newInquiriesCount ?? 0), sub: 'Public Contact Us leads' },
                ].map((kpi) => (
                  <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs font-semibold text-slate-500">{kpi.label}</div>
                    <div className="mt-1.5 text-xl font-extrabold font-mono tabular-nums text-slate-900">
                      {loadingTab && !overview ? '—' : kpi.value}
                    </div>
                    <div className="mt-1 text-xs text-slate-500">{kpi.sub}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* LuvSMM Upstream Provider Card */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-slate-900">LuvSMM Provider Reseller Status</h2>
                    <span
                      className={`px-2.5 py-0.5 rounded border text-xs font-semibold ${
                        overview?.luvsmmConfigured
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {overview?.luvsmmConfigured ? 'Key Configured' : 'Key Missing'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Orders placed on active catalog items dispatch server-to-server to <span className="font-mono">https://luvsmm.com/api/v2</span> using the server-side <span className="font-mono">LUVSMM_API_KEY</span> environment variable.
                  </p>
                  <div className="border-t border-slate-100 pt-3 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500">Live LuvSMM Account Balance</span>
                    <span className="font-mono tabular-nums text-base font-bold text-slate-900">
                      {overview?.luvsmmBalance
                        ? `${overview.luvsmmBalance.balance.toFixed(2)} ${overview.luvsmmBalance.currency}`
                        : overview?.luvsmmError
                          ? overview.luvsmmError
                          : 'Unavailable (set LUVSMM_API_KEY)'}
                    </span>
                  </div>
                </div>

                {/* Production Integration & Webhook Checklist */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <h2 className="text-base font-bold text-slate-900">Production Configuration & Checklist</h2>
                  <div className="divide-y divide-slate-100 text-xs">
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium flex items-center gap-1.5">
                        <Database className="h-3.5 w-3.5 text-slate-400" />
                        Neon PostgreSQL (`DATABASE_URL`)
                      </span>
                      <span className={`font-semibold ${overview?.databaseConfigured ? 'text-emerald-700' : 'text-red-700'}`}>
                        {overview?.databaseConfigured ? 'Connected' : 'Not Configured'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium flex items-center gap-1.5">
                        <DollarSign className="h-3.5 w-3.5 text-slate-400" />
                        FamGateway (`FAMGATEWAY_API_KEY`)
                      </span>
                      <span className={`font-semibold ${overview?.famgatewayConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {overview?.famgatewayConfigured ? 'Configured' : 'Missing Key'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-600 font-medium">Canonical Primary Domain</span>
                      <span className="font-mono text-slate-900 font-semibold truncate">
                        {overview?.canonicalAppUrl ?? 'https://smm-panel-beta-tan.vercel.app'}
                      </span>
                    </div>
                    <div className="py-2 space-y-1.5">
                      <div className="text-slate-600 font-medium">FamGateway Webhook Endpoint</div>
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
            </>
          )}

          {/* TAB 2: ORDERS & SYNC */}
          {tab === 'orders' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Customer Orders & Provider Sync</h2>
                  <p className="text-xs text-slate-500">
                    Reconcile statuses from LuvSMM, retry failed dispatches, or issue atomic wallet refunds.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleSyncOrders()}
                  disabled={syncingBatch || !luvsmmConfigured}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingBatch ? 'animate-spin' : ''}`} />
                  <span>{syncingBatch ? 'Syncing LuvSMM...' : 'Sync All with LuvSMM'}</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={orderQuery}
                    onChange={(e) => setOrderQuery(e.target.value)}
                    placeholder="Search order #, UID, service, LuvSMM ID, link..."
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
                  <option value="In Progress">In Progress</option>
                  <option value="Processing">Processing</option>
                  <option value="Completed">Completed</option>
                  <option value="Partial">Partial</option>
                  <option value="Cancelled">Cancelled</option>
                </select>
              </div>

              {filteredOrders.length === 0 ? (
                <div className="py-12 text-center border border-dashed border-slate-200 rounded-xl">
                  <p className="text-sm font-semibold text-slate-700">No matching orders found.</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Orders placed by customers will appear here with provider cost and LuvSMM ID tracking.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-2.5 pr-3">Order</th>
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
                              <div className="text-[11px] text-slate-500 truncate max-w-[110px]" title={o.uid}>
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
                                {o.providerOrderId ? `LuvSMM #${o.providerOrderId}` : 'Unlinked'}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {o.dispatchStatus ?? 'pending_dispatch'}
                              </div>
                            </td>
                            <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-700">
                              <div>{o.quantity.toLocaleString()}</div>
                              <div className="text-[11px] text-slate-500">Rem: {o.remains.toLocaleString()}</div>
                            </td>
                            <td className="py-3 pr-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                              {formatInr(o.chargeInr)}
                            </td>
                            <td className="py-3 pr-3 text-right font-mono tabular-nums">
                              <div className="text-slate-600">{formatInr(o.providerCostInr ?? 0)}</div>
                              <div className={profit >= 0 ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                                {formatInr(profit)}
                              </div>
                            </td>
                            <td className="py-3 pr-3">
                              <span className={`inline-block px-2 py-0.5 rounded border font-semibold ${orderStatusStyle(o.status)}`}>
                                {o.status}
                              </span>
                            </td>
                            <td className="py-3 text-right whitespace-nowrap space-x-1">
                              {o.providerOrderId && luvsmmConfigured && o.status !== 'Completed' && o.status !== 'Cancelled' && (
                                <button
                                  type="button"
                                  onClick={() => handleSyncOrders(o.id)}
                                  disabled={actingOrderId === o.id}
                                  className="px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                                >
                                  Sync
                                </button>
                              )}
                              {!o.providerOrderId && luvsmmConfigured && o.status !== 'Cancelled' && (
                                <button
                                  type="button"
                                  onClick={() => handleRetryDispatch(o.id)}
                                  disabled={actingOrderId === o.id}
                                  className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold cursor-pointer"
                                >
                                  Dispatch
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditOrderModal(o)}
                                className="px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                              >
                                Edit
                              </button>
                              {o.status !== 'Cancelled' && (
                                <button
                                  type="button"
                                  onClick={() => handleCancelAndRefundOrder(o)}
                                  disabled={actingOrderId === o.id}
                                  className="px-2 py-1 rounded border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 font-semibold cursor-pointer"
                                >
                                  Refund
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
                        {(['Pending', 'In Progress', 'Processing', 'Completed', 'Partial', 'Cancelled'] as OrderStatus[]).map((st) => (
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
                      <span className="font-semibold text-slate-700">LuvSMM Order ID</span>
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
            <div className="grid grid-cols-1 xl:grid-cols-[1.5fr_1fr] gap-6 items-start">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">Customer Accounts</h2>
                    <p className="text-xs text-slate-500">Click any account to pre-fill manual credit/debit adjustment.</p>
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
                          <th className="py-2 text-right">Updated</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredCustomers.map((c) => (
                          <tr
                            key={c.uid}
                            onClick={() => setAdjustUid(c.uid)}
                            className="hover:bg-violet-50/50 cursor-pointer"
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
                            <td className="py-2.5 text-right font-mono text-[11px] text-slate-500">
                              {formatDateTime(c.updatedAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <form onSubmit={handleAdjustWallet} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Manual Wallet Adjustment</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Every server-side credit or debit is recorded inside Neon <span className="font-mono">admin_audit_logs</span>.
                  </p>
                </div>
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
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700">Adjustment Amount (INR)</span>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={adjustAmount}
                    onChange={(e) => setAdjustAmount(e.target.value)}
                    placeholder="e.g. 250 or -100"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono text-xs"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700">Audit Reason</span>
                  <textarea
                    rows={3}
                    required
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                    placeholder="Manual UPI reconciliation / promotional credit / correction..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                  />
                </label>
                <button
                  type="submit"
                  disabled={adjustingWallet}
                  className="w-full py-2.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                >
                  {adjustingWallet ? 'Applying Adjustment...' : 'Apply Atomic Adjustment'}
                </button>
              </form>
            </div>
          )}

          {/* TAB 4: PAYMENTS & LEDGER */}
          {tab === 'payments' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">FamGateway Payments & Ledger</h2>
                  <p className="text-xs text-slate-500">Immutable Neon wallet credits paired with UPI QR sessions.</p>
                </div>
                <div className="flex items-center gap-2">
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
                    QR Sessions ({sessions.length})
                  </button>
                </div>
              </div>

              {paymentSubTab === 'ledger' ? (
                ledger.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">No verified FamGateway credits recorded yet.</p>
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
                        {ledger.map((row) => (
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
              ) : sessions.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No UPI QR sessions created yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-2 pr-3">Session / Order ID</th>
                        <th className="py-2 pr-3">User Email / UID</th>
                        <th className="py-2 pr-3">Mode</th>
                        <th className="py-2 pr-3 text-right">Amount</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 text-right">Created</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {sessions.map((s) => (
                        <tr key={s.sessionId}>
                          <td className="py-2.5 pr-3 font-mono">
                            <div className="font-semibold text-slate-900">{s.externalOrderId || s.sessionId}</div>
                            <div className="text-[11px] text-slate-500">{s.paymentRef || '—'}</div>
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-slate-900">{s.email}</div>
                            <div className="font-mono text-[11px] text-slate-500">{s.uid}</div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-700">{s.mode}</td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-semibold">{formatInr(s.amountInr)}</td>
                          <td className="py-2.5 pr-3 font-semibold text-slate-800">{s.status}</td>
                          <td className="py-2.5 text-right font-mono text-[11px] text-slate-500">{formatDateTime(s.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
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
                tickets.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">No customer support tickets opened yet.</p>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4">
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
                      {tickets.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setSelectedTicketId(t.id)}
                          className={`w-full text-left p-3 transition-colors cursor-pointer ${
                            selectedTicket?.id === t.id ? 'bg-violet-50' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono font-bold text-slate-900">#{t.id}</span>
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
                          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                            <div>
                              <h3 className="text-sm font-bold text-slate-900">{selectedTicket.subject}</h3>
                              <p className="text-xs text-slate-500">
                                {selectedTicket.category}
                                {selectedTicket.orderId ? ` · Order #${selectedTicket.orderId}` : ''}
                              </p>
                            </div>
                            <span className="text-xs font-semibold px-2 py-0.5 rounded border border-slate-200">
                              {selectedTicket.status}
                            </span>
                          </div>
                          <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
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

                        <form onSubmit={handleAdminReplyTicket} className="space-y-2.5 pt-2 border-t border-slate-100">
                          <textarea
                            rows={3}
                            required
                            value={ticketReplyText}
                            onChange={(e) => setTicketReplyText(e.target.value)}
                            placeholder="Write official staff reply..."
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <select
                              value={ticketReplyStatus}
                              onChange={(e) => setTicketReplyStatus(e.target.value as SupportTicket['status'])}
                              aria-label="Ticket status"
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white"
                            >
                              <option value="Answered">Set Answered</option>
                              <option value="Open">Keep Open</option>
                              <option value="Closed">Set Closed</option>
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
                      </div>
                    )}
                  </div>
                )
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

          {/* TAB 6: CATALOG & LUVSMM */}
          {tab === 'catalog' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">Service Catalog & Markup Manager</h2>
                    <p className="text-xs text-slate-500">
                      Only active legitimate <span className="font-mono">ad_campaign</span> & <span className="font-mono">traffic</span> services are sold publicly; legacy social engagement services remain locked.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCatServiceId('9002');
                        setCatProviderId('');
                        setCatName('');
                        setCatKind('ad_campaign');
                        setCatProviderRate('100');
                        setCatMarkup('30');
                        setCatCustomerRate('130');
                        setCatActive(true);
                        setCatalogFormOpen(true);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 cursor-pointer"
                    >
                      + Add Service
                    </button>
                    <button
                      type="button"
                      onClick={handleFetchLuvSmmServices}
                      disabled={loadingUpstream}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <RotateCcw className={`h-3.5 w-3.5 ${loadingUpstream ? 'animate-spin' : ''}`} />
                      <span>{loadingUpstream ? 'Loading LuvSMM...' : 'Fetch LuvSMM Services'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs">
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

                {/* Catalog Editor Drawer */}
                {catalogFormOpen && (
                  <form
                    onSubmit={handleSaveCatalogService}
                    className="border border-violet-200 bg-violet-50/40 rounded-xl p-4 space-y-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold text-slate-900">Configure Service #{catServiceId}</h3>
                      <button
                        type="button"
                        onClick={() => setCatalogFormOpen(false)}
                        aria-label="Close service editor"
                        className="text-slate-500 hover:text-slate-900 cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">PulseSMM Service ID</span>
                        <input
                          type="number"
                          required
                          value={catServiceId}
                          onChange={(e) => setCatServiceId(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">LuvSMM Provider ID</span>
                        <input
                          type="number"
                          value={catProviderId}
                          onChange={(e) => setCatProviderId(e.target.value)}
                          placeholder="e.g. 1526"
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

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Public Service Name</span>
                        <input
                          type="text"
                          required
                          value={catName}
                          onChange={(e) => setCatName(e.target.value)}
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
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Provider ₹ / 1k</span>
                        <input
                          type="number"
                          step="0.01"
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
                          required
                          value={catCustomerRate}
                          onChange={(e) => setCatCustomerRate(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono font-bold"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-700">Min Qty</span>
                        <input
                          type="number"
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
                          required
                          value={catMax}
                          onChange={(e) => setCatMax(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
                        <input
                          type="checkbox"
                          checked={catKind === 'legacy_restricted' ? false : catActive}
                          disabled={catKind === 'legacy_restricted'}
                          onChange={(e) => setCatActive(e.target.checked)}
                        />
                        <span>Published in live storefront</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setCatalogFormOpen(false)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingService}
                          className="px-4 py-1.5 rounded-lg bg-slate-900 text-white font-semibold cursor-pointer"
                        >
                          {savingService ? 'Saving...' : 'Save to Neon Catalog'}
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-2 pr-3">ID / LuvSMM</th>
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
                      {filteredCatalog.map((svc) => (
                        <tr key={svc.id} className="hover:bg-slate-50">
                          <td className="py-2.5 pr-3 font-mono tabular-nums">
                            <div className="font-bold text-slate-900">#{svc.id}</div>
                            <div className="text-[11px] text-slate-500">
                              {svc.providerServiceId ? `Prov #${svc.providerServiceId}` : 'Unmapped'}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 max-w-[260px]">
                            <div className="font-semibold text-slate-900 truncate">{svc.name}</div>
                            <div className="text-[11px] text-slate-500">{svc.platform} · {svc.category}</div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[11px]">
                            {svc.serviceKind === 'legacy_restricted' ? (
                              <span className="text-red-700 font-semibold">legacy_restricted</span>
                            ) : (
                              <span className="text-emerald-700 font-semibold">{svc.serviceKind ?? 'ad_campaign'}</span>
                            )}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600">
                            {formatInr(svc.providerRatePer1kInr ?? svc.ratePer1kInr)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-bold text-slate-900">
                            {formatInr(svc.ratePer1kInr)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700">
                            {svc.markupPercent ?? 0}%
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
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => populateCatalogForm(svc)}
                              className="px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                            >
                              Edit
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Upstream LuvSMM Catalog Importer */}
              {(upstreamServices.length > 0 || upstreamError) && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">Upstream LuvSMM Services Importer</h3>
                    <input
                      type="text"
                      value={upstreamQuery}
                      onChange={(e) => setUpstreamQuery(e.target.value)}
                      placeholder="Filter LuvSMM services..."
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
                            <th className="py-2 pr-3">LuvSMM #</th>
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
                  <form onSubmit={handleAddStaff} className="flex flex-col sm:flex-row gap-2.5">
                    <input
                      type="email"
                      required
                      value={newStaffEmail}
                      onChange={(e) => setNewStaffEmail(e.target.value)}
                      placeholder="staff-operator@gmail.com"
                      className="flex-1 px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono"
                    />
                    <button
                      type="submit"
                      disabled={savingStaff}
                      className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer shrink-0"
                    >
                      {savingStaff ? 'Saving...' : 'Grant Staff Access'}
                    </button>
                  </form>
                )}

                {staff.length === 0 ? (
                  <p className="text-xs text-slate-500">No additional staff accounts configured yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {staff.map((m) => (
                      <div key={m.email} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-mono font-semibold text-slate-900">{m.email}</div>
                          <div className="text-[11px] text-slate-500">
                            Added by {m.addedBy} · {formatDateTime(m.createdAt)}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`font-semibold ${m.active ? 'text-emerald-700' : 'text-slate-500'}`}>
                            {m.active ? 'Active' : 'Revoked'}
                          </span>
                          {effectiveRole === 'owner' && (
                            <button
                              type="button"
                              onClick={() => handleToggleStaff(m)}
                              disabled={savingStaff}
                              className="px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer"
                            >
                              {m.active ? 'Revoke' : 'Enable'}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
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
    </div>
  );
};
