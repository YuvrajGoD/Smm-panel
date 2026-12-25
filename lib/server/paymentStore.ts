import crypto from 'node:crypto';
import { SMM_SERVICES } from '../../src/data/services.ts';
import type {
  AdminAuditLog,
  AdminCustomerSummary,
  AdminPaymentLedgerRow,
  AdminPaymentSessionRow,
  AdminStaffMember,
  ChildPanelOrder,
  ContactInquiry,
  CurrencyCode,
  OrderDispatchStatus,
  OrderNotification,
  OrderStatus,
  PlatformKey,
  ServiceKind,
  SmmOrder,
  SmmService,
  SupportTicket,
} from '../../src/types/smm.ts';
import { getOrCreateNeonPool, isValidPostgresUrl, NeonPaymentStore } from './neonPaymentStore.ts';

export type WalletPersistenceMode =
  | 'neon_postgresql'
  | 'ephemeral_starter_tier_not_durable'
  | 'firestore_admin_transactions';

export interface QrSessionRecord {
  sessionId: string;
  uid: string;
  email: string;
  mode: 'famgateway' | 'direct_upi';
  externalOrderId?: string;
  payableAmountInr: number;
  payableAmountPaise: number;
  amountInr: number;
  amountPaise: number;
  bonusRate: number;
  bonusInr: number;
  bonusPaise: number;
  totalCreditInr: number;
  totalCreditPaise: number;
  status: 'pending' | 'paid' | 'expired';
  paymentRef?: string;
  creditedAt?: string;
  createdAt: number;
  expiresAt: number;
}

export interface WalletLedgerEntry {
  transactionId: string;
  uid: string;
  provider: 'famgateway';
  sessionId: string;
  gatewayOrderId: string;
  transactionReference: string;
  expectedAmountPaise: number;
  verifiedAmountPaise: number;
  currency: 'INR';
  bonusPaise: number;
  totalCreditPaise: number;
  source: 'webhook' | 'poll';
  status: 'completed';
  createdAt: string;
  verifiedAt: string;
}

export interface AtomicCreditInput {
  sessionId: string;
  gatewayOrderId: string;
  transactionReference: string;
  verifiedAmountPaise: number;
  currency: 'INR';
  source: 'webhook' | 'poll';
}

export interface AtomicCreditResult {
  outcome: 'credited' | 'duplicate' | 'not_found' | 'mismatch';
  session?: QrSessionRecord;
  ledgerEntry?: WalletLedgerEntry;
  balancePaise?: number;
  reason?: string;
}

export interface WalletSummary {
  uid: string;
  currency: 'INR';
  balancePaise: number;
  balanceInr: number;
  spentPaise: number;
  spentInr: number;
  totalOrders: number;
  ledgerCount: number;
  ledger: WalletLedgerEntry[];
  persistenceMode: WalletPersistenceMode;
  durable: boolean;
  notice: string;
}

export interface ServerOrderItemInput {
  serviceId: number;
  serviceName: string;
  platform: Exclude<PlatformKey, 'All'>;
  link: string;
  quantity: number;
  chargePaise: number;
  dripRuns?: number;
  dripIntervalMinutes?: number;
  refillAllowed: boolean;
  cancelAllowed: boolean;
  providerServiceId?: number | null;
  providerCostPaise?: number;
}

export interface AtomicOrderPlaceResult {
  outcome: 'placed' | 'insufficient_balance' | 'invalid';
  orders: SmmOrder[];
  balancePaise: number;
  spentPaise: number;
  totalOrders: number;
  reason?: string;
}

export interface AtomicOrderCancelResult {
  outcome: 'cancelled' | 'not_found' | 'not_cancellable' | 'already_cancelled';
  order?: SmmOrder;
  refundedPaise: number;
  balancePaise?: number;
}

export interface AtomicChildPanelResult {
  outcome: 'created' | 'insufficient_balance' | 'domain_taken';
  panel?: ChildPanelOrder;
  balancePaise?: number;
}

export interface AdminOverviewStats {
  totalUsers: number;
  totalWalletLiabilityInr: number;
  totalDepositsInr: number;
  totalOrders: number;
  pendingOrders: number;
  totalRevenueInr: number;
  totalProviderCostInr: number;
  netProfitInr: number;
  openTickets: number;
  newInquiries: number;
}

export interface CatalogUpsertInput {
  serviceId: number;
  providerServiceId: number | null;
  platform: Exclude<PlatformKey, 'All'>;
  category: string;
  name: string;
  type: 'Default' | 'Custom Comments' | 'Drip-feed';
  serviceKind: ServiceKind;
  providerRatePer1kInr: number;
  ratePer1kInr: number;
  markupPercent: number;
  min: number;
  max: number;
  avgTime: string;
  startTime: string;
  speed: string;
  refill: boolean;
  refillLabel: string;
  cancel: boolean;
  dropRate: string;
  description: string;
  isActive: boolean;
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey.trim(), 'utf8').digest('hex');
}

export interface PaymentStore {
  readonly persistenceMode: WalletPersistenceMode;
  readonly durable: boolean;
  saveSession(record: QrSessionRecord): Promise<void>;
  getSession(sessionId: string): Promise<QrSessionRecord | null>;
  findSessionByExternalOrderId(externalOrderId: string): Promise<QrSessionRecord | null>;
  markSessionExpired(sessionId: string): Promise<void>;
  applyServerVerifiedCreditAtomic(input: AtomicCreditInput): Promise<AtomicCreditResult>;
  getWalletSummary(uid: string): Promise<WalletSummary>;

  // Server-authoritative SMM commerce & account persistence
  syncUserApiKey(uid: string, apiKey: string): Promise<void>;
  findUidByApiKey(apiKey: string): Promise<string | null>;
  listOrders(uid: string): Promise<SmmOrder[]>;
  placeOrdersAtomic(uid: string, items: ServerOrderItemInput[]): Promise<AtomicOrderPlaceResult>;
  cancelOrderAtomic(uid: string, orderId: number): Promise<AtomicOrderCancelResult>;
  requestOrderRefill(uid: string, orderId: number): Promise<SmmOrder | null>;
  recordOrderDispatchResult(input: {
    orderId: number;
    dispatchStatus: OrderDispatchStatus;
    providerName?: string;
    providerServiceId?: number | null;
    providerOrderId?: string | null;
    providerCostPaise?: number;
    failureReason?: string | null;
  }): Promise<SmmOrder | null>;
  refundFailedDispatchAtomic(orderId: number, reason: string): Promise<{ order: SmmOrder; refundedPaise: number } | null>;
  syncOrderStatusFromProviderAtomic(input: {
    orderId: number;
    status: OrderStatus;
    startCount: number;
    remains: number;
    providerChargePaise: number | null;
  }): Promise<{ order: SmmOrder; refundedPaise: number } | null>;
  listNotifications(uid: string): Promise<OrderNotification[]>;
  markNotificationsRead(uid: string, notificationIds?: number[]): Promise<void>;

  // Dynamic Catalog
  listCatalogServices(options?: { activeOnly?: boolean }): Promise<SmmService[]>;
  getCatalogService(serviceId: number): Promise<SmmService | null>;
  upsertCatalogService(input: CatalogUpsertInput): Promise<SmmService>;

  // Tickets & Child Panels
  listTickets(uid: string): Promise<SupportTicket[]>;
  createTicket(
    uid: string,
    input: { subject: string; category: SupportTicket['category']; orderId?: string; message: string }
  ): Promise<SupportTicket>;
  replyTicket(uid: string, ticketId: number, text: string): Promise<SupportTicket | null>;
  listChildPanels(uid: string): Promise<ChildPanelOrder[]>;
  createChildPanelAtomic(
    uid: string,
    input: { domain: string; currency: CurrencyCode; adminUsername: string; monthlyPricePaise: number }
  ): Promise<AtomicChildPanelResult>;

  // Public Contact Inquiries
  createContactInquiry(input: {
    name: string;
    email: string;
    message: string;
    uid?: string | null;
  }): Promise<ContactInquiry>;
  listContactInquiries(): Promise<ContactInquiry[]>;
  updateContactInquiry(
    inquiryId: number,
    patch: { status?: ContactInquiry['status']; adminNote?: string }
  ): Promise<ContactInquiry | null>;

  // Server-Gated Admin Console Operations
  isAdminStaffEmail(email: string): Promise<boolean>;
  listAdminStaff(): Promise<AdminStaffMember[]>;
  upsertAdminStaff(input: {
    email: string;
    role: 'owner' | 'staff';
    active: boolean;
    addedBy: string;
  }): Promise<AdminStaffMember>;
  logAdminAction(input: {
    actorEmail: string;
    action: string;
    targetType: string;
    targetId: string;
    details?: Record<string, unknown>;
  }): Promise<void>;
  listAdminAuditLogs(limit?: number): Promise<AdminAuditLog[]>;
  getAdminOverviewStats(): Promise<AdminOverviewStats>;
  listAllOrdersForAdmin(limit?: number): Promise<SmmOrder[]>;
  getOrderByIdForAdmin(orderId: number): Promise<SmmOrder | null>;
  adminUpdateOrderStatus(input: {
    orderId: number;
    status?: OrderStatus;
    dispatchStatus?: OrderDispatchStatus;
    providerOrderId?: string | null;
    providerCostPaise?: number;
    failureReason?: string | null;
    refundFull?: boolean;
    actorEmail: string;
  }): Promise<{ order: SmmOrder; refundedPaise: number } | null>;
  listAllCustomersForAdmin(limit?: number): Promise<AdminCustomerSummary[]>;
  adjustCustomerWalletAtomic(input: {
    uid: string;
    deltaPaise: number;
    reason: string;
    actorEmail: string;
  }): Promise<{ ok: boolean; balancePaise: number; error?: string }>;
  listAllPaymentsForAdmin(
    limit?: number
  ): Promise<{ sessions: AdminPaymentSessionRow[]; ledger: AdminPaymentLedgerRow[] }>;
  listAllTicketsForAdmin(limit?: number): Promise<Array<SupportTicket & { uid: string }>>;
  adminReplyTicket(input: {
    ticketId: number;
    text: string;
    status?: SupportTicket['status'];
    actorEmail: string;
  }): Promise<SupportTicket | null>;
}

const MAX_STORED_SESSIONS = 2000;
const SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;

export class EphemeralSerializedStore implements PaymentStore {
  readonly persistenceMode: WalletPersistenceMode = 'ephemeral_starter_tier_not_durable';
  readonly durable = false;

  private readonly sessions = new Map<string, QrSessionRecord>();
  private readonly orderToSessionId = new Map<string, string>();
  private readonly consumedKeys = new Set<string>();
  private readonly ledgerByUid = new Map<string, WalletLedgerEntry[]>();
  private readonly balanceByUid = new Map<string, number>();
  private readonly spentByUid = new Map<string, number>();
  private readonly totalOrdersByUid = new Map<string, number>();
  private readonly ordersByUid = new Map<string, SmmOrder[]>();
  private readonly ticketsByUid = new Map<string, SupportTicket[]>();
  private readonly childPanelsByUid = new Map<string, ChildPanelOrder[]>();
  private readonly claimedDomains = new Set<string>();
  private readonly uidByApiKeyHash = new Map<string, string>();
  private readonly apiKeyHashByUid = new Map<string, string>();
  private readonly notificationsByUid = new Map<string, OrderNotification[]>();
  private readonly catalogById = new Map<number, SmmService>(SMM_SERVICES.map((s) => [s.id, { ...s }]));
  private readonly inquiries: ContactInquiry[] = [];
  private readonly staffByEmail = new Map<string, AdminStaffMember>();
  private readonly auditLogs: AdminAuditLog[] = [];
  private readonly locks = new Map<string, Promise<unknown>>();
  private nextOrderId = 100001;
  private nextTicketId = 1001;
  private nextNotificationId = 1;
  private nextInquiryId = 1;
  private nextAuditId = 1;

  private async withLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.locks.set(lockKey, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(lockKey) === chained) {
        this.locks.delete(lockKey);
      }
    }
  }

  private findOrderRef(orderId: number): { uid: string; list: SmmOrder[]; order: SmmOrder } | null {
    for (const [uid, list] of this.ordersByUid.entries()) {
      const hit = list.find((o) => o.id === orderId);
      if (hit) return { uid, list, order: hit };
    }
    return null;
  }

  private pushNotification(
    uid: string,
    kind: OrderNotification['kind'],
    message: string,
    orderId?: number | null
  ): void {
    const prev = this.notificationsByUid.get(uid) ?? [];
    const note: OrderNotification = {
      id: this.nextNotificationId++,
      orderId: orderId ?? null,
      kind,
      message: message.slice(0, 500),
      isRead: false,
      createdAt: new Date().toISOString(),
    };
    this.notificationsByUid.set(uid, [note, ...prev].slice(0, 100));
  }

  private pruneExpiredSessions(): void {
    const cutoff = Date.now() - SESSION_RETENTION_MS;
    for (const [id, session] of this.sessions.entries()) {
      if (session.createdAt < cutoff && session.status !== 'paid') {
        this.sessions.delete(id);
        if (session.externalOrderId) {
          this.orderToSessionId.delete(session.externalOrderId);
        }
      }
    }
    while (this.sessions.size >= MAX_STORED_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.sessions.get(oldestKey);
      this.sessions.delete(oldestKey);
      if (oldest?.externalOrderId) {
        this.orderToSessionId.delete(oldest.externalOrderId);
      }
    }
  }

  async saveSession(record: QrSessionRecord): Promise<void> {
    this.pruneExpiredSessions();
    const copy: QrSessionRecord = { ...record };
    this.sessions.set(copy.sessionId, copy);
    if (copy.externalOrderId) {
      this.orderToSessionId.set(copy.externalOrderId, copy.sessionId);
    }
  }

  async getSession(sessionId: string): Promise<QrSessionRecord | null> {
    const hit = this.sessions.get(sessionId);
    return hit ? { ...hit } : null;
  }

  async findSessionByExternalOrderId(externalOrderId: string): Promise<QrSessionRecord | null> {
    const sid = this.orderToSessionId.get(externalOrderId);
    if (!sid) return null;
    const hit = this.sessions.get(sid);
    return hit ? { ...hit } : null;
  }

  async markSessionExpired(sessionId: string): Promise<void> {
    await this.withLock('global_credit_mutex', async () => {
      const existing = this.sessions.get(sessionId);
      if (existing && existing.status === 'pending') {
        existing.status = 'expired';
      }
    });
  }

  async applyServerVerifiedCreditAtomic(input: AtomicCreditInput): Promise<AtomicCreditResult> {
    return this.withLock('global_credit_mutex', async () => {
      const session = this.sessions.get(input.sessionId);
      if (!session) {
        return { outcome: 'not_found', reason: 'session_missing' };
      }
      if (input.currency !== 'INR') {
        return { outcome: 'mismatch', reason: 'currency_mismatch' };
      }
      if (session.externalOrderId && session.externalOrderId !== input.gatewayOrderId) {
        return { outcome: 'mismatch', reason: 'order_id_mismatch' };
      }
      if (session.payableAmountPaise !== input.verifiedAmountPaise) {
        return { outcome: 'mismatch', reason: 'amount_mismatch' };
      }
      const cleanRef = input.transactionReference.trim();
      if (!cleanRef || cleanRef.length < 2) {
        return { outcome: 'mismatch', reason: 'missing_transaction_reference' };
      }

      const orderKey = `fg:order:${input.gatewayOrderId}`;
      const refKey = `fg:ref:${cleanRef.toUpperCase()}`;
      if (
        session.status === 'paid' ||
        this.consumedKeys.has(orderKey) ||
        this.consumedKeys.has(refKey)
      ) {
        return {
          outcome: 'duplicate',
          session: { ...session },
          balancePaise: this.balanceByUid.get(session.uid) ?? 0,
        };
      }

      const nowIso = new Date().toISOString();
      const entry: WalletLedgerEntry = Object.freeze({
        transactionId: `TXN_${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
        uid: session.uid,
        provider: 'famgateway',
        sessionId: session.sessionId,
        gatewayOrderId: input.gatewayOrderId,
        transactionReference: cleanRef,
        expectedAmountPaise: session.payableAmountPaise,
        verifiedAmountPaise: input.verifiedAmountPaise,
        currency: 'INR',
        bonusPaise: session.bonusPaise,
        totalCreditPaise: session.totalCreditPaise,
        source: input.source,
        status: 'completed',
        createdAt: new Date(session.createdAt).toISOString(),
        verifiedAt: nowIso,
      });

      this.consumedKeys.add(orderKey);
      this.consumedKeys.add(refKey);
      session.status = 'paid';
      session.paymentRef = cleanRef;
      session.creditedAt = nowIso;

      const nextBalance = (this.balanceByUid.get(session.uid) ?? 0) + entry.totalCreditPaise;
      this.balanceByUid.set(session.uid, nextBalance);

      const userLedger = this.ledgerByUid.get(session.uid) ?? [];
      userLedger.unshift(entry);
      this.ledgerByUid.set(session.uid, userLedger);

      return {
        outcome: 'credited',
        session: { ...session },
        ledgerEntry: entry,
        balancePaise: nextBalance,
      };
    });
  }

  async getWalletSummary(uid: string): Promise<WalletSummary> {
    const balancePaise = this.balanceByUid.get(uid) ?? 0;
    const spentPaise = this.spentByUid.get(uid) ?? 0;
    const totalOrders = this.totalOrdersByUid.get(uid) ?? 0;
    const ledger = (this.ledgerByUid.get(uid) ?? []).slice(0, 100);
    return {
      uid,
      currency: 'INR',
      balancePaise,
      balanceInr: balancePaise / 100,
      spentPaise,
      spentInr: spentPaise / 100,
      totalOrders,
      ledgerCount: ledger.length,
      ledger,
      persistenceMode: this.persistenceMode,
      durable: this.durable,
      notice:
        'Database (DATABASE_URL) is not connected. Configure Neon PostgreSQL so wallet balances, orders, and tickets survive restarts.',
    };
  }

  async syncUserApiKey(uid: string, apiKey: string): Promise<void> {
    const prevHash = this.apiKeyHashByUid.get(uid);
    if (prevHash) this.uidByApiKeyHash.delete(prevHash);
    const nextHash = hashApiKey(apiKey);
    this.apiKeyHashByUid.set(uid, nextHash);
    this.uidByApiKeyHash.set(nextHash, uid);
  }

  async findUidByApiKey(apiKey: string): Promise<string | null> {
    return this.uidByApiKeyHash.get(hashApiKey(apiKey)) ?? null;
  }

  async listOrders(uid: string): Promise<SmmOrder[]> {
    return (this.ordersByUid.get(uid) ?? []).map((o) => ({ ...o }));
  }

  async placeOrdersAtomic(uid: string, items: ServerOrderItemInput[]): Promise<AtomicOrderPlaceResult> {
    return this.withLock(`acct:${uid}`, async () => {
      if (items.length === 0) {
        return {
          outcome: 'invalid',
          orders: [],
          balancePaise: this.balanceByUid.get(uid) ?? 0,
          spentPaise: this.spentByUid.get(uid) ?? 0,
          totalOrders: this.totalOrdersByUid.get(uid) ?? 0,
          reason: 'no_items',
        };
      }
      const totalPaise = items.reduce((acc, item) => acc + item.chargePaise, 0);
      const currentBalance = this.balanceByUid.get(uid) ?? 0;
      if (totalPaise <= 0) {
        return {
          outcome: 'invalid',
          orders: [],
          balancePaise: currentBalance,
          spentPaise: this.spentByUid.get(uid) ?? 0,
          totalOrders: this.totalOrdersByUid.get(uid) ?? 0,
          reason: 'invalid_charge',
        };
      }
      if (currentBalance < totalPaise) {
        return {
          outcome: 'insufficient_balance',
          orders: [],
          balancePaise: currentBalance,
          spentPaise: this.spentByUid.get(uid) ?? 0,
          totalOrders: this.totalOrdersByUid.get(uid) ?? 0,
        };
      }

      const nextBalance = currentBalance - totalPaise;
      const nextSpent = (this.spentByUid.get(uid) ?? 0) + totalPaise;
      const nextTotalOrders = (this.totalOrdersByUid.get(uid) ?? 0) + items.length;
      const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const existing = this.ordersByUid.get(uid) ?? [];
      const created: SmmOrder[] = items.map((item) => {
        const id = this.nextOrderId++;
        const costPaise = Math.max(0, item.providerCostPaise ?? 0);
        return {
          id,
          uid,
          serviceId: item.serviceId,
          serviceName: item.serviceName,
          platform: item.platform,
          link: item.link,
          quantity: item.quantity,
          chargeInr: item.chargePaise / 100,
          startCount: 0,
          remains: item.quantity,
          status: 'Pending',
          createdAt: now,
          dripFeed:
            item.dripRuns && item.dripRuns >= 2
              ? { runs: item.dripRuns, intervalMinutes: item.dripIntervalMinutes || 60 }
              : undefined,
          refillRequested: false,
          refillAllowed: item.refillAllowed,
          cancelAllowed: item.cancelAllowed,
          providerName: item.providerServiceId ? 'luvsmm' : 'manual',
          providerServiceId: item.providerServiceId ?? null,
          providerOrderId: null,
          dispatchStatus: 'pending_dispatch',
          providerCostInr: costPaise / 100,
          profitInr: (item.chargePaise - costPaise) / 100,
          failureReason: null,
          lastSyncedAt: null,
        };
      });

      this.balanceByUid.set(uid, nextBalance);
      this.spentByUid.set(uid, nextSpent);
      this.totalOrdersByUid.set(uid, nextTotalOrders);
      this.ordersByUid.set(uid, [...created.slice().reverse(), ...existing]);

      return {
        outcome: 'placed',
        orders: created,
        balancePaise: nextBalance,
        spentPaise: nextSpent,
        totalOrders: nextTotalOrders,
      };
    });
  }

  async cancelOrderAtomic(uid: string, orderId: number): Promise<AtomicOrderCancelResult> {
    return this.withLock(`acct:${uid}`, async () => {
      const list = this.ordersByUid.get(uid) ?? [];
      const target = list.find((o) => o.id === orderId);
      if (!target) {
        return { outcome: 'not_found', refundedPaise: 0 };
      }
      if (target.status === 'Cancelled') {
        return { outcome: 'already_cancelled', order: { ...target }, refundedPaise: 0 };
      }
      if (!target.cancelAllowed || target.status === 'Completed' || target.status === 'Partial') {
        return { outcome: 'not_cancellable', order: { ...target }, refundedPaise: 0 };
      }
      const refundPaise = Math.max(1, Math.round(target.chargeInr * 100));
      target.status = 'Cancelled';
      target.cancelAllowed = false;
      target.remains = 0;
      target.providerCostInr = 0;
      target.profitInr = 0;

      const nextBalance = (this.balanceByUid.get(uid) ?? 0) + refundPaise;
      this.balanceByUid.set(uid, nextBalance);
      const currentSpent = this.spentByUid.get(uid) ?? 0;
      this.spentByUid.set(uid, Math.max(0, currentSpent - refundPaise));

      return {
        outcome: 'cancelled',
        order: { ...target },
        refundedPaise: refundPaise,
        balancePaise: nextBalance,
      };
    });
  }

  async requestOrderRefill(uid: string, orderId: number): Promise<SmmOrder | null> {
    return this.withLock(`acct:${uid}`, async () => {
      const list = this.ordersByUid.get(uid) ?? [];
      const target = list.find((o) => o.id === orderId);
      if (!target || !target.refillAllowed || target.status === 'Cancelled') return null;
      target.refillRequested = true;
      if (target.status === 'Partial') target.status = 'In Progress';
      return { ...target };
    });
  }

  async recordOrderDispatchResult(input: {
    orderId: number;
    dispatchStatus: OrderDispatchStatus;
    providerName?: string;
    providerServiceId?: number | null;
    providerOrderId?: string | null;
    providerCostPaise?: number;
    failureReason?: string | null;
  }): Promise<SmmOrder | null> {
    const found = this.findOrderRef(input.orderId);
    if (!found) return null;
    const { order } = found;
    order.dispatchStatus = input.dispatchStatus;
    if (input.providerName !== undefined) order.providerName = input.providerName;
    if (input.providerServiceId !== undefined) order.providerServiceId = input.providerServiceId;
    if (input.providerOrderId !== undefined) order.providerOrderId = input.providerOrderId;
    if (input.failureReason !== undefined) order.failureReason = input.failureReason;
    if (input.providerCostPaise !== undefined) {
      order.providerCostInr = input.providerCostPaise / 100;
      order.profitInr = (Math.round(order.chargeInr * 100) - input.providerCostPaise) / 100;
    }
    if (input.dispatchStatus === 'dispatched' && order.status === 'Pending') {
      order.status = 'In Progress';
    }
    order.lastSyncedAt = new Date().toISOString();
    return { ...order };
  }

  async refundFailedDispatchAtomic(
    orderId: number,
    reason: string
  ): Promise<{ order: SmmOrder; refundedPaise: number } | null> {
    const found = this.findOrderRef(orderId);
    if (!found) return null;
    return this.withLock(`acct:${found.uid}`, async () => {
      const { order, uid } = found;
      if (order.status === 'Cancelled') {
        return { order: { ...order }, refundedPaise: 0 };
      }
      const refundPaise = Math.max(1, Math.round(order.chargeInr * 100));
      order.status = 'Cancelled';
      order.dispatchStatus = 'dispatch_failed';
      order.cancelAllowed = false;
      order.remains = 0;
      order.providerCostInr = 0;
      order.profitInr = 0;
      order.failureReason = reason.slice(0, 240);
      order.lastSyncedAt = new Date().toISOString();

      const nextBalance = (this.balanceByUid.get(uid) ?? 0) + refundPaise;
      this.balanceByUid.set(uid, nextBalance);
      this.spentByUid.set(uid, Math.max(0, (this.spentByUid.get(uid) ?? 0) - refundPaise));

      this.pushNotification(
        uid,
        'dispatch_failed_refunded',
        `Order #${order.id} could not be fulfilled (${order.failureReason}). ₹${(refundPaise / 100).toFixed(2)} was refunded to your wallet.`,
        order.id
      );

      return { order: { ...order }, refundedPaise: refundPaise };
    });
  }

  async syncOrderStatusFromProviderAtomic(input: {
    orderId: number;
    status: OrderStatus;
    startCount: number;
    remains: number;
    providerChargePaise: number | null;
  }): Promise<{ order: SmmOrder; refundedPaise: number } | null> {
    const found = this.findOrderRef(input.orderId);
    if (!found) return null;
    return this.withLock(`acct:${found.uid}`, async () => {
      const { order, uid } = found;
      if (order.status === 'Cancelled') {
        order.lastSyncedAt = new Date().toISOString();
        return { order: { ...order }, refundedPaise: 0 };
      }
      const prevStatus = order.status;
      const chargePaise = Math.max(1, Math.round(order.chargeInr * 100));
      const clampedRemains = Math.max(0, Math.min(order.quantity, Math.floor(input.remains)));
      let refundedPaise = 0;

      if (input.status === 'Cancelled') {
        refundedPaise = chargePaise;
        order.status = 'Cancelled';
        order.remains = 0;
        order.cancelAllowed = false;
        order.providerCostInr = 0;
        order.profitInr = 0;
        this.balanceByUid.set(uid, (this.balanceByUid.get(uid) ?? 0) + refundedPaise);
        this.spentByUid.set(uid, Math.max(0, (this.spentByUid.get(uid) ?? 0) - refundedPaise));
        this.pushNotification(
          uid,
          'dispatch_failed_refunded',
          `Order #${order.id} was cancelled upstream. ₹${(refundedPaise / 100).toFixed(2)} has been refunded to your wallet.`,
          order.id
        );
      } else if (input.status === 'Partial' && prevStatus !== 'Partial' && clampedRemains > 0) {
        refundedPaise = Math.min(chargePaise, Math.round((chargePaise * clampedRemains) / order.quantity));
        order.status = 'Partial';
        order.startCount = input.startCount;
        order.remains = clampedRemains;
        order.cancelAllowed = false;
        if (input.providerChargePaise !== null) {
          order.providerCostInr = input.providerChargePaise / 100;
        }
        const netCharge = chargePaise - refundedPaise;
        const costPaise = Math.round((order.providerCostInr ?? 0) * 100);
        order.profitInr = (netCharge - costPaise) / 100;
        if (refundedPaise > 0) {
          this.balanceByUid.set(uid, (this.balanceByUid.get(uid) ?? 0) + refundedPaise);
          this.spentByUid.set(uid, Math.max(0, (this.spentByUid.get(uid) ?? 0) - refundedPaise));
          this.pushNotification(
            uid,
            'partial_refunded',
            `Order #${order.id} finished partially (${clampedRemains} remaining). ₹${(refundedPaise / 100).toFixed(2)} was refunded to your wallet.`,
            order.id
          );
        }
      } else {
        order.status = input.status;
        order.startCount = input.startCount;
        order.remains = input.status === 'Completed' ? 0 : clampedRemains;
        if (input.status === 'Completed') order.cancelAllowed = false;
        if (input.providerChargePaise !== null) {
          order.providerCostInr = input.providerChargePaise / 100;
          order.profitInr = (chargePaise - input.providerChargePaise) / 100;
        }
        if (input.status === 'Completed' && prevStatus !== 'Completed') {
          this.pushNotification(
            uid,
            'order_completed',
            `Order #${order.id} (${order.serviceName}) completed successfully.`,
            order.id
          );
        }
      }

      order.dispatchStatus = 'synced';
      order.lastSyncedAt = new Date().toISOString();
      return { order: { ...order }, refundedPaise };
    });
  }

  async listNotifications(uid: string): Promise<OrderNotification[]> {
    return (this.notificationsByUid.get(uid) ?? []).map((n) => ({ ...n }));
  }

  async markNotificationsRead(uid: string, notificationIds?: number[]): Promise<void> {
    const list = this.notificationsByUid.get(uid) ?? [];
    const idSet = notificationIds && notificationIds.length > 0 ? new Set(notificationIds) : null;
    for (const item of list) {
      if (!idSet || idSet.has(item.id)) {
        item.isRead = true;
      }
    }
  }

  async listCatalogServices(options?: { activeOnly?: boolean }): Promise<SmmService[]> {
    const all = Array.from(this.catalogById.values()).sort((a, b) => a.id - b.id);
    if (options?.activeOnly) {
      return all.filter((s) => s.isActive && (s.serviceKind === 'ad_campaign' || s.serviceKind === 'traffic'));
    }
    return all.map((s) => ({ ...s }));
  }

  async getCatalogService(serviceId: number): Promise<SmmService | null> {
    const hit = this.catalogById.get(serviceId);
    return hit ? { ...hit } : null;
  }

  async upsertCatalogService(input: CatalogUpsertInput): Promise<SmmService> {
    const existing = this.catalogById.get(input.serviceId);
    const next: SmmService = {
      id: input.serviceId,
      platform: input.platform,
      category: input.category,
      name: input.name,
      type: input.type,
      ratePer1kInr: input.ratePer1kInr,
      min: input.min,
      max: input.max,
      avgTime: input.avgTime,
      startTime: input.startTime,
      speed: input.speed,
      refill: input.refill,
      refillLabel: input.refillLabel,
      cancel: input.cancel,
      dropRate: input.dropRate,
      description: input.description,
      featured: existing?.featured ?? true,
      rating: existing?.rating ?? 4.9,
      reviewsCount: existing?.reviewsCount ?? 'New',
      serviceKind: input.serviceKind,
      isActive: input.isActive,
      providerServiceId: input.providerServiceId,
      providerRatePer1kInr: input.providerRatePer1kInr,
      markupPercent: input.markupPercent,
    };
    this.catalogById.set(input.serviceId, next);
    return { ...next };
  }

  async listTickets(uid: string): Promise<SupportTicket[]> {
    return (this.ticketsByUid.get(uid) ?? []).map((t) => ({ ...t, messages: [...t.messages] }));
  }

  async createTicket(
    uid: string,
    input: { subject: string; category: SupportTicket['category']; orderId?: string; message: string }
  ): Promise<SupportTicket> {
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const ticket: SupportTicket = {
      id: this.nextTicketId++,
      subject: input.subject.trim(),
      category: input.category,
      orderId: input.orderId?.trim() || undefined,
      status: 'Open',
      updatedAt: now,
      messages: [{ sender: 'user', text: input.message.trim(), time: now }],
    };
    const existing = this.ticketsByUid.get(uid) ?? [];
    this.ticketsByUid.set(uid, [ticket, ...existing]);
    return { ...ticket, messages: [...ticket.messages] };
  }

  async replyTicket(uid: string, ticketId: number, text: string): Promise<SupportTicket | null> {
    const list = this.ticketsByUid.get(uid) ?? [];
    const ticket = list.find((t) => t.id === ticketId);
    if (!ticket) return null;
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
    ticket.status = 'Open';
    ticket.updatedAt = now;
    ticket.messages = [...ticket.messages, { sender: 'user', text: text.trim(), time: now }];
    return { ...ticket, messages: [...ticket.messages] };
  }

  async listChildPanels(uid: string): Promise<ChildPanelOrder[]> {
    return (this.childPanelsByUid.get(uid) ?? []).map((p) => ({ ...p }));
  }

  async createChildPanelAtomic(
    uid: string,
    input: { domain: string; currency: CurrencyCode; adminUsername: string; monthlyPricePaise: number }
  ): Promise<AtomicChildPanelResult> {
    return this.withLock(`acct:${uid}`, async () => {
      const normalizedDomain = input.domain.trim().toLowerCase();
      if (this.claimedDomains.has(normalizedDomain)) {
        return { outcome: 'domain_taken' };
      }
      const balance = this.balanceByUid.get(uid) ?? 0;
      if (balance < input.monthlyPricePaise) {
        return { outcome: 'insufficient_balance', balancePaise: balance };
      }
      const nextBalance = balance - input.monthlyPricePaise;
      this.balanceByUid.set(uid, nextBalance);
      this.spentByUid.set(uid, (this.spentByUid.get(uid) ?? 0) + input.monthlyPricePaise);
      this.claimedDomains.add(normalizedDomain);

      const panel: ChildPanelOrder = {
        id: `CP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        domain: normalizedDomain,
        currency: input.currency,
        adminUsername: input.adminUsername.trim(),
        monthlyPriceInr: input.monthlyPricePaise / 100,
        status: 'Deploying',
        createdAt: new Date().toISOString().slice(0, 10),
      };
      const existing = this.childPanelsByUid.get(uid) ?? [];
      this.childPanelsByUid.set(uid, [panel, ...existing]);
      return { outcome: 'created', panel, balancePaise: nextBalance };
    });
  }

  async createContactInquiry(input: {
    name: string;
    email: string;
    message: string;
    uid?: string | null;
  }): Promise<ContactInquiry> {
    const now = new Date().toISOString();
    const row: ContactInquiry = {
      id: this.nextInquiryId++,
      name: input.name.trim(),
      email: input.email.trim(),
      message: input.message.trim(),
      uid: input.uid ?? null,
      status: 'New',
      adminNote: null,
      createdAt: now,
      updatedAt: now,
    };
    this.inquiries.unshift(row);
    return { ...row };
  }

  async listContactInquiries(): Promise<ContactInquiry[]> {
    return this.inquiries.map((i) => ({ ...i }));
  }

  async updateContactInquiry(
    inquiryId: number,
    patch: { status?: ContactInquiry['status']; adminNote?: string }
  ): Promise<ContactInquiry | null> {
    const hit = this.inquiries.find((i) => i.id === inquiryId);
    if (!hit) return null;
    if (patch.status) hit.status = patch.status;
    if (patch.adminNote !== undefined) hit.adminNote = patch.adminNote;
    hit.updatedAt = new Date().toISOString();
    return { ...hit };
  }

  async isAdminStaffEmail(email: string): Promise<boolean> {
    const row = this.staffByEmail.get(email.trim().toLowerCase());
    return Boolean(row && row.active);
  }

  async listAdminStaff(): Promise<AdminStaffMember[]> {
    return Array.from(this.staffByEmail.values()).map((s) => ({ ...s }));
  }

  async upsertAdminStaff(input: {
    email: string;
    role: 'owner' | 'staff';
    active: boolean;
    addedBy: string;
  }): Promise<AdminStaffMember> {
    const cleanEmail = input.email.trim().toLowerCase();
    const row: AdminStaffMember = {
      email: cleanEmail,
      role: input.role,
      active: input.active,
      addedBy: input.addedBy,
      createdAt: this.staffByEmail.get(cleanEmail)?.createdAt ?? new Date().toISOString(),
    };
    this.staffByEmail.set(cleanEmail, row);
    return { ...row };
  }

  async logAdminAction(input: {
    actorEmail: string;
    action: string;
    targetType: string;
    targetId: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    this.auditLogs.unshift({
      id: this.nextAuditId++,
      actorEmail: input.actorEmail,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      details: input.details ?? {},
      createdAt: new Date().toISOString(),
    });
  }

  async listAdminAuditLogs(limit = 100): Promise<AdminAuditLog[]> {
    return this.auditLogs.slice(0, limit).map((l) => ({ ...l }));
  }

  async getAdminOverviewStats(): Promise<AdminOverviewStats> {
    const allOrders = Array.from(this.ordersByUid.values()).flat();
    let totalWalletLiabilityPaise = 0;
    for (const bal of this.balanceByUid.values()) totalWalletLiabilityPaise += bal;
    let totalDepositsPaise = 0;
    for (const entries of this.ledgerByUid.values()) {
      for (const e of entries) totalDepositsPaise += e.verifiedAmountPaise;
    }
    let totalRevenuePaise = 0;
    let totalCostPaise = 0;
    let totalProfitPaise = 0;
    let pendingOrders = 0;
    for (const o of allOrders) {
      if (o.status !== 'Cancelled') {
        totalRevenuePaise += Math.round(o.chargeInr * 100);
        totalCostPaise += Math.round((o.providerCostInr ?? 0) * 100);
        totalProfitPaise += Math.round((o.profitInr ?? 0) * 100);
      }
      if (o.status === 'Pending' || o.status === 'In Progress' || o.status === 'Processing') {
        pendingOrders += 1;
      }
    }
    const openTickets = Array.from(this.ticketsByUid.values())
      .flat()
      .filter((t) => t.status === 'Open').length;
    const newInquiries = this.inquiries.filter((i) => i.status === 'New').length;
    const uids = new Set([...this.balanceByUid.keys(), ...this.ordersByUid.keys()]);
    return {
      totalUsers: uids.size,
      totalWalletLiabilityInr: totalWalletLiabilityPaise / 100,
      totalDepositsInr: totalDepositsPaise / 100,
      totalOrders: allOrders.length,
      pendingOrders,
      totalRevenueInr: totalRevenuePaise / 100,
      totalProviderCostInr: totalCostPaise / 100,
      netProfitInr: totalProfitPaise / 100,
      openTickets,
      newInquiries,
    };
  }

  async listAllOrdersForAdmin(limit = 200): Promise<SmmOrder[]> {
    return Array.from(this.ordersByUid.values())
      .flat()
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((o) => ({ ...o }));
  }

  async getOrderByIdForAdmin(orderId: number): Promise<SmmOrder | null> {
    const found = this.findOrderRef(orderId);
    return found ? { ...found.order } : null;
  }

  async adminUpdateOrderStatus(input: {
    orderId: number;
    status?: OrderStatus;
    dispatchStatus?: OrderDispatchStatus;
    providerOrderId?: string | null;
    providerCostPaise?: number;
    failureReason?: string | null;
    refundFull?: boolean;
    actorEmail: string;
  }): Promise<{ order: SmmOrder; refundedPaise: number } | null> {
    const found = this.findOrderRef(input.orderId);
    if (!found) return null;
    if (input.refundFull) {
      const refunded = await this.refundFailedDispatchAtomic(
        input.orderId,
        input.failureReason || `Refunded by admin (${input.actorEmail})`
      );
      if (refunded) {
        await this.logAdminAction({
          actorEmail: input.actorEmail,
          action: 'order_manual_refund',
          targetType: 'smm_order',
          targetId: String(input.orderId),
          details: { refundedPaise: refunded.refundedPaise, reason: input.failureReason ?? null },
        });
      }
      return refunded;
    }
    const { order } = found;
    if (input.status) {
      order.status = input.status;
      if (input.status === 'Completed') {
        order.remains = 0;
        order.cancelAllowed = false;
      }
    }
    if (input.dispatchStatus) order.dispatchStatus = input.dispatchStatus;
    if (input.providerOrderId !== undefined) order.providerOrderId = input.providerOrderId;
    if (input.failureReason !== undefined) order.failureReason = input.failureReason;
    if (input.providerCostPaise !== undefined) {
      order.providerCostInr = input.providerCostPaise / 100;
      order.profitInr = (Math.round(order.chargeInr * 100) - input.providerCostPaise) / 100;
    }
    order.lastSyncedAt = new Date().toISOString();
    await this.logAdminAction({
      actorEmail: input.actorEmail,
      action: 'order_admin_update',
      targetType: 'smm_order',
      targetId: String(input.orderId),
      details: { status: order.status, dispatchStatus: order.dispatchStatus },
    });
    return { order: { ...order }, refundedPaise: 0 };
  }

  async listAllCustomersForAdmin(limit = 200): Promise<AdminCustomerSummary[]> {
    const emailByUid = new Map<string, string>();
    for (const sess of this.sessions.values()) {
      if (sess.email) emailByUid.set(sess.uid, sess.email);
    }
    const uids = new Set([
      ...this.balanceByUid.keys(),
      ...this.ordersByUid.keys(),
      ...this.ledgerByUid.keys(),
    ]);
    const now = new Date().toISOString();
    return Array.from(uids)
      .slice(0, limit)
      .map((uid) => ({
        uid,
        email: emailByUid.get(uid) ?? null,
        balanceInr: (this.balanceByUid.get(uid) ?? 0) / 100,
        spentInr: (this.spentByUid.get(uid) ?? 0) / 100,
        totalOrders: this.totalOrdersByUid.get(uid) ?? 0,
        ledgerCount: (this.ledgerByUid.get(uid) ?? []).length,
        createdAt: now,
        updatedAt: now,
      }));
  }

  async adjustCustomerWalletAtomic(input: {
    uid: string;
    deltaPaise: number;
    reason: string;
    actorEmail: string;
  }): Promise<{ ok: boolean; balancePaise: number; error?: string }> {
    return this.withLock(`acct:${input.uid}`, async () => {
      const cur = this.balanceByUid.get(input.uid) ?? 0;
      const next = cur + input.deltaPaise;
      if (next < 0) {
        return { ok: false, balancePaise: cur, error: 'Wallet balance cannot go below ₹0.00.' };
      }
      this.balanceByUid.set(input.uid, next);
      await this.logAdminAction({
        actorEmail: input.actorEmail,
        action: input.deltaPaise >= 0 ? 'wallet_admin_credit' : 'wallet_admin_debit',
        targetType: 'wallet_account',
        targetId: input.uid,
        details: { deltaPaise: input.deltaPaise, balanceAfterPaise: next, reason: input.reason },
      });
      return { ok: true, balancePaise: next };
    });
  }

  async listAllPaymentsForAdmin(
    limit = 150
  ): Promise<{ sessions: AdminPaymentSessionRow[]; ledger: AdminPaymentLedgerRow[] }> {
    const sessions = Array.from(this.sessions.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((s) => ({
        sessionId: s.sessionId,
        uid: s.uid,
        email: s.email,
        mode: s.mode,
        externalOrderId: s.externalOrderId ?? null,
        amountInr: s.amountInr,
        bonusInr: s.bonusInr,
        totalCreditInr: s.totalCreditInr,
        status: s.status,
        paymentRef: s.paymentRef ?? null,
        createdAt: new Date(s.createdAt).toISOString(),
        creditedAt: s.creditedAt ?? null,
      }));
    const ledger = Array.from(this.ledgerByUid.values())
      .flat()
      .sort((a, b) => Date.parse(b.verifiedAt) - Date.parse(a.verifiedAt))
      .slice(0, limit)
      .map((l) => ({
        transactionId: l.transactionId,
        uid: l.uid,
        sessionId: l.sessionId,
        gatewayOrderId: l.gatewayOrderId,
        transactionReference: l.transactionReference,
        verifiedAmountInr: l.verifiedAmountPaise / 100,
        bonusInr: l.bonusPaise / 100,
        totalCreditInr: l.totalCreditPaise / 100,
        source: l.source,
        verifiedAt: l.verifiedAt,
      }));
    return { sessions, ledger };
  }

  async listAllTicketsForAdmin(limit = 150): Promise<Array<SupportTicket & { uid: string }>> {
    const out: Array<SupportTicket & { uid: string }> = [];
    for (const [uid, list] of this.ticketsByUid.entries()) {
      for (const t of list) {
        out.push({ ...t, uid, messages: [...t.messages] });
      }
    }
    return out.sort((a, b) => b.id - a.id).slice(0, limit);
  }

  async adminReplyTicket(input: {
    ticketId: number;
    text: string;
    status?: SupportTicket['status'];
    actorEmail: string;
  }): Promise<SupportTicket | null> {
    for (const [uid, list] of this.ticketsByUid.entries()) {
      const hit = list.find((t) => t.id === input.ticketId);
      if (!hit) continue;
      const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
      hit.status = input.status ?? 'Answered';
      hit.updatedAt = now;
      hit.messages = [...hit.messages, { sender: 'support', text: input.text.trim(), time: now }];
      this.pushNotification(
        uid,
        'ticket_replied',
        `Support replied to your ticket #${hit.id}: "${hit.subject}"`,
        null
      );
      await this.logAdminAction({
        actorEmail: input.actorEmail,
        action: 'ticket_admin_reply',
        targetType: 'support_ticket',
        targetId: String(input.ticketId),
        details: { status: hit.status },
      });
      return { ...hit, messages: [...hit.messages] };
    }
    return null;
  }
}

let ephemeralStore: PaymentStore = new EphemeralSerializedStore();
let neonStoreInstance: NeonPaymentStore | null = null;
let overrideStoreForTests: PaymentStore | null = null;

export function getDatabaseUrl(): string | null {
  const candidates = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.DATABASE_URL_UNPOOLED,
  ];
  for (const candidate of candidates) {
    const raw = (candidate || '').trim();
    if (raw && isValidPostgresUrl(raw)) {
      return raw;
    }
  }
  return null;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(getDatabaseUrl());
}

/**
 * Fails closed whenever running in ANY hosted/Vercel or production runtime
 * without a valid DATABASE_URL, so real INR payments can never be accepted into RAM.
 */
export function isProductionDatabaseMissing(): boolean {
  const isHostedOrProd =
    Boolean(process.env.VERCEL) ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview' ||
    process.env.NODE_ENV === 'production';
  return isHostedOrProd && !isDatabaseConfigured();
}

export function getPaymentStore(): PaymentStore {
  if (overrideStoreForTests) return overrideStoreForTests;
  const dbUrl = getDatabaseUrl();
  if (dbUrl) {
    if (!neonStoreInstance) {
      neonStoreInstance = new NeonPaymentStore(getOrCreateNeonPool(dbUrl));
    }
    return neonStoreInstance;
  }
  return ephemeralStore;
}

export function setPaymentStoreForTests(store: PaymentStore): void {
  overrideStoreForTests = store;
}

export function resetPaymentStoreForTests(): void {
  overrideStoreForTests = null;
  ephemeralStore = new EphemeralSerializedStore();
}
