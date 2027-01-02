import crypto from 'node:crypto';
import { SMM_SERVICES } from '../../src/data/services.ts';
import type { DeliveryCurveKey } from '../../src/utils/batchPlanner.ts';
import type {
  AdminAuditLog,
  AdminCustomerSummary,
  AdminPaymentLedgerRow,
  AdminPaymentSessionRow,
  AdminStaffMember,
  BusinessExpenseCategory,
  BusinessExpenseRecord,
  ChildPanelOrder,
  ContactInquiry,
  CurrencyCode,
  ManualAdjustmentRecord,
  OrderBatchRecord,
  OrderBatchStatus,
  OrderDispatchStatus,
  OrderNotification,
  OrderStatus,
  OrderStatusHistoryItem,
  PlatformKey,
  ProviderCurrency,
  ServiceKind,
  SmmOrder,
  SmmService,
  SupportTicket,
  WalletTransactionEntry,
} from '../../src/types/smm.ts';
import type { PlannedBatch } from '../../src/utils/batchPlanner.ts';
import {
  DEFAULT_ADMIN_STAFF,
  type AdminPermission,
} from '../../src/utils/adminPermissions.ts';
import {
  timingSafeHexEqual,
  type AdminOtpChallengeRecord,
  type AdminOtpPurpose,
} from './adminOtp.ts';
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
  status: 'pending' | 'paid' | 'expired' | 'cancelled';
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
  totalDepositedPaise: number;
  totalDepositedInr: number;
  totalOrders: number;
  ledgerCount: number;
  ledger: WalletLedgerEntry[];
  transactions: WalletTransactionEntry[];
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
  providerName?: string;
  providerCurrency?: ProviderCurrency;
  exchangeRateToInr?: number;
  providerCostRaw?: number;
  providerServiceId?: number | null;
  providerCostPaise?: number;
  estimatedCompletion?: string | null;
  deliveryCurve?: DeliveryCurveKey | null;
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
  unpaidQrSessions: number;
  schemaWarning?: string;
}

export interface CatalogUpsertInput {
  serviceId: number;
  providerServiceId: number | null;
  providerName?: string;
  providerCurrency?: ProviderCurrency;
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
  autoBatchEnabled?: boolean;
  batchSize?: number | null;
  batchIntervalMinutes?: number | null;
  batchJitterPercent?: number;
  batchMinQuantity?: number | null;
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
  listRecentUnpaidSessionsForUid(uid: string, limit?: number): Promise<QrSessionRecord[]>;
  markSessionExpired(sessionId: string): Promise<void>;
  cancelPaymentSession(input: {
    sessionId: string;
    actorEmail: string;
    reason?: string;
  }): Promise<{ ok: boolean; status?: string; error?: string }>;
  applyServerVerifiedCreditAtomic(input: AtomicCreditInput): Promise<AtomicCreditResult>;
  getWalletSummary(uid: string): Promise<WalletSummary>;

  // Server-authoritative SMM commerce & account persistence
  syncUserApiKey(uid: string, apiKey: string, email?: string): Promise<void>;
  findUidByApiKey(apiKey: string): Promise<string | null>;
  listOrders(uid: string): Promise<SmmOrder[]>;
  getOrderByIdForUser(uid: string, orderId: number): Promise<SmmOrder | null>;
  listOrderHistory(uid: string, orderId: number): Promise<OrderStatusHistoryItem[]>;
  listOrderHistoryForAdmin(orderId: number): Promise<OrderStatusHistoryItem[]>;
  listPendingSyncOrders(limit?: number): Promise<SmmOrder[]>;
  placeOrdersAtomic(uid: string, items: ServerOrderItemInput[]): Promise<AtomicOrderPlaceResult>;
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
  markOrderDispatchFailedAtomic(orderId: number, reason: string): Promise<SmmOrder | null>;
  syncOrderStatusFromProviderAtomic(input: {
    orderId: number;
    status: OrderStatus;
    rawStatus?: string | null;
    startCount: number;
    remains: number | null;
    providerChargePaise: number | null;
    providerCurrency?: ProviderCurrency;
    exchangeRateToInr?: number;
    providerCostRaw?: number | null;
    source?: 'provider_sync' | 'cron_sync';
  }): Promise<{ order: SmmOrder; statusChanged: boolean } | null>;
  recordOrderSyncError(orderId: number, errorMessage: string): Promise<void>;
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
  replyTicket(uid: string, ticketId: number, text: string): Promise<SupportTicket | 'locked' | null>;
  closeTicket(uid: string, ticketId: number): Promise<SupportTicket | null>;
  markClosedTicketsSeen(uid: string, ticketIds: number[]): Promise<void>;
  dismissClosedTicket(uid: string, ticketId: number): Promise<boolean>;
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
  getAdminStaffProfile(email: string): Promise<{
    active: boolean;
    otpEmail: string | null;
    permissions: AdminPermission[] | null;
  } | null>;
  listAdminStaff(): Promise<AdminStaffMember[]>;
  upsertAdminStaff(input: {
    email: string;
    role: 'owner' | 'staff';
    active: boolean;
    otpEmail?: string | null;
    permissions?: AdminPermission[] | null;
    addedBy: string;
  }): Promise<AdminStaffMember>;
  createAdminOtpChallenge(input: {
    challengeId: string;
    actorEmail: string;
    purpose: AdminOtpPurpose;
    actionHash: string;
    actionSummary: string;
    codeHash: string;
    maxAttempts: number;
    expiresAt: string;
  }): Promise<void>;
  getLatestAdminOtpTimestamp(
    actorEmail: string,
    purpose: AdminOtpPurpose,
    actionHash: string
  ): Promise<number | null>;
  verifyAndConsumeAdminOtp(input: {
    challengeId: string;
    actorEmail: string;
    purpose: AdminOtpPurpose;
    actionHash: string;
    codeHash: string;
  }): Promise<
    | { ok: true }
    | { ok: false; reason: 'not_found' | 'expired' | 'consumed' | 'locked' | 'mismatch' | 'wrong_scope'; error: string }
  >;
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
    actorEmail: string;
  }): Promise<{ order: SmmOrder } | null>;
  listAllCustomersForAdmin(limit?: number): Promise<AdminCustomerSummary[]>;
  applyManualAdjustmentAtomic(input: {
    uid: string;
    deltaPaise: number;
    reason: string;
    actorEmail: string;
    idempotencyKey: string;
    orderId?: number | null;
    ticketId?: number | null;
    sessionId?: string | null;
  }): Promise<{
    ok: boolean;
    duplicate?: boolean;
    balancePaise: number;
    adjustment?: ManualAdjustmentRecord;
    error?: string;
  }>;
  listManualAdjustments(limit?: number): Promise<ManualAdjustmentRecord[]>;
  recordBusinessExpense(input: {
    category: BusinessExpenseCategory;
    amountPaise: number;
    description: string;
    referenceId?: string | null;
    recordedBy: string;
  }): Promise<BusinessExpenseRecord>;
  listBusinessExpenses(limit?: number): Promise<BusinessExpenseRecord[]>;
  listAllPaymentsForAdmin(
    limit?: number
  ): Promise<{ sessions: AdminPaymentSessionRow[]; ledger: AdminPaymentLedgerRow[] }>;
  listAllTicketsForAdmin(limit?: number): Promise<Array<SupportTicket & { uid: string }>>;
  adminReplyTicket(input: {
    ticketId: number;
    text: string;
    status?: SupportTicket['status'];
    actorEmail: string;
  }): Promise<SupportTicket | 'locked' | null>;
  adminCloseTicket(input: {
    ticketId: number;
    actorEmail: string;
    note?: string;
  }): Promise<SupportTicket | null>;
  adminDeleteTicket(input: {
    ticketId: number;
    actorEmail: string;
  }): Promise<boolean>;
  adminAddTicketInternalNote(input: {
    ticketId: number;
    text: string;
    actorEmail: string;
  }): Promise<SupportTicket | null>;

  // Automated organic batch delivery queue
  createOrderBatches(orderId: number, batches: PlannedBatch[]): Promise<OrderBatchRecord[]>;
  listOrderBatches(orderId: number): Promise<OrderBatchRecord[]>;
  listBatchedOrderIds(orderIds: number[]): Promise<Set<number>>;
  claimDueOrderBatches(
    limit?: number,
    options?: { batchId?: number; forceNow?: boolean }
  ): Promise<Array<OrderBatchRecord & { order: SmmOrder }>>;
  recordOrderBatchDispatchResult(input: {
    batchId: number;
    status: 'dispatched' | 'scheduled' | 'failed';
    providerOrderId?: string | null;
    lastError?: string | null;
    nextScheduledAtMs?: number;
  }): Promise<OrderBatchRecord | null>;
  listActiveDispatchedBatches(
    limit?: number,
    orderId?: number
  ): Promise<Array<OrderBatchRecord & { order: SmmOrder }>>;
  updateOrderBatchSyncResult(input: {
    batchId: number;
    status: OrderBatchStatus;
    providerRawStatus?: string | null;
    remains: number;
    completedQuantity: number;
    providerCostPaise: number;
  }): Promise<OrderBatchRecord | null>;
  recalculateParentOrderFromBatches(
    orderId: number,
    source?: 'provider_dispatch' | 'provider_sync' | 'cron_sync' | 'admin'
  ): Promise<SmmOrder | null>;
  cancelScheduledBatchesForOrder(
    orderId: number,
    actorEmail: string
  ): Promise<{ cancelledCount: number; order: SmmOrder | null }>;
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
  private readonly walletTxByUid = new Map<string, WalletTransactionEntry[]>();
  private readonly balanceByUid = new Map<string, number>();
  private readonly spentByUid = new Map<string, number>();
  private readonly emailByUid = new Map<string, string>();
  private readonly totalOrdersByUid = new Map<string, number>();
  private readonly ordersByUid = new Map<string, SmmOrder[]>();
  private readonly historyByOrderId = new Map<number, OrderStatusHistoryItem[]>();
  private readonly batchesByOrderId = new Map<number, OrderBatchRecord[]>();
  private nextBatchId = 1;
  private readonly ticketsByUid = new Map<string, SupportTicket[]>();
  private readonly childPanelsByUid = new Map<string, ChildPanelOrder[]>();
  private readonly claimedDomains = new Set<string>();
  private readonly uidByApiKeyHash = new Map<string, string>();
  private readonly apiKeyHashByUid = new Map<string, string>();
  private readonly notificationsByUid = new Map<string, OrderNotification[]>();
  private readonly catalogById = new Map<number, SmmService>(SMM_SERVICES.map((s) => [s.id, { ...s }]));
  private readonly inquiries: ContactInquiry[] = [];
  private readonly manualAdjustments: ManualAdjustmentRecord[] = [];
  private readonly adjustmentKeys = new Set<string>();
  private readonly businessExpenses: BusinessExpenseRecord[] = [];
  private readonly staffByEmail = new Map<string, AdminStaffMember>(
    DEFAULT_ADMIN_STAFF.map((seed) => [
      seed.email.trim().toLowerCase(),
      {
        email: seed.email.trim().toLowerCase(),
        role: seed.role,
        active: seed.active,
        otpEmail: null,
        permissions: [...seed.permissions],
        addedBy: seed.addedBy,
        createdAt: new Date().toISOString(),
      },
    ])
  );
  private readonly adminOtps = new Map<string, AdminOtpChallengeRecord>();
  private readonly auditLogs: AdminAuditLog[] = [];
  private readonly locks = new Map<string, Promise<unknown>>();
  private nextOrderId = 100001;
  private nextHistoryId = 1;
  private nextTicketId = 1001;
  private nextNotificationId = 1;
  private nextInquiryId = 1;
  private nextExpenseId = 1;
  private nextAuditId = 1;

  private pushHistory(
    orderId: number,
    previousStatus: string | null,
    nextStatus: string,
    source: OrderStatusHistoryItem['source'],
    note: string
  ): void {
    const prev = this.historyByOrderId.get(orderId) ?? [];
    prev.push({
      id: this.nextHistoryId++,
      orderId,
      previousStatus,
      nextStatus,
      source,
      note: note.slice(0, 300),
      createdAt: new Date().toISOString(),
    });
    this.historyByOrderId.set(orderId, prev);
  }

  private pushWalletTx(
    uid: string,
    txType: string,
    deltaPaise: number,
    balanceAfterPaise: number,
    referenceId: string,
    description: string
  ): WalletTransactionEntry {
    const entry: WalletTransactionEntry = {
      txId: `TX_${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
      txType,
      deltaInr: deltaPaise / 100,
      balanceAfterInr: balanceAfterPaise / 100,
      referenceId,
      description: description.slice(0, 200),
      createdAt: new Date().toISOString(),
    };
    const list = this.walletTxByUid.get(uid) ?? [];
    list.unshift(entry);
    this.walletTxByUid.set(uid, list.slice(0, 200));
    return entry;
  }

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

  async listRecentUnpaidSessionsForUid(uid: string, limit = 5): Promise<QrSessionRecord[]> {
    const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
    return Array.from(this.sessions.values())
      .filter((s) => s.uid === uid && s.status !== 'paid' && s.status !== 'cancelled')
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, safeLimit)
      .map((s) => ({ ...s }));
  }

  async markSessionExpired(sessionId: string): Promise<void> {
    await this.withLock('global_credit_mutex', async () => {
      const existing = this.sessions.get(sessionId);
      if (existing && existing.status === 'pending') {
        existing.status = 'expired';
      }
    });
  }

  async cancelPaymentSession(input: {
    sessionId: string;
    actorEmail: string;
    reason?: string;
  }): Promise<{ ok: boolean; status?: string; error?: string }> {
    return this.withLock('global_credit_mutex', async () => {
      const existing = this.sessions.get(input.sessionId);
      if (!existing) {
        return { ok: false, error: 'QR session not found.' };
      }
      if (existing.status === 'paid') {
        return { ok: false, error: 'Cannot cancel a transaction that is already paid.' };
      }
      if (existing.status === 'cancelled') {
        return { ok: true, status: 'cancelled' };
      }
      existing.status = 'cancelled';
      await this.logAdminAction({
        actorEmail: input.actorEmail,
        action: 'payment_session_cancelled',
        targetType: 'payment_session',
        targetId: input.sessionId,
        details: {
          externalOrderId: existing.externalOrderId ?? null,
          amountInr: existing.amountInr,
          reason: input.reason?.trim() || null,
        },
      });
      return { ok: true, status: 'cancelled' };
    });
  }

  async applyServerVerifiedCreditAtomic(input: AtomicCreditInput): Promise<AtomicCreditResult> {
    return this.withLock('global_credit_mutex', async () => {
      const session = this.sessions.get(input.sessionId);
      if (!session) {
        return { outcome: 'not_found', reason: 'session_missing' };
      }
      if (session.status === 'cancelled') {
        return { outcome: 'mismatch', reason: 'session_cancelled' };
      }
      if (input.currency !== 'INR') {
        return { outcome: 'mismatch', reason: 'currency_mismatch' };
      }
      if (session.externalOrderId && session.externalOrderId !== input.gatewayOrderId) {
        return { outcome: 'mismatch', reason: 'order_id_mismatch' };
      }
      const matchesAmount =
        input.verifiedAmountPaise === session.payableAmountPaise ||
        input.verifiedAmountPaise === session.amountPaise;
      if (!matchesAmount) {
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
        expectedAmountPaise: input.verifiedAmountPaise,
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
    const totalDepositedPaise = (this.ledgerByUid.get(uid) ?? []).reduce(
      (acc, l) => acc + l.verifiedAmountPaise,
      0
    );
    const transactions = (this.walletTxByUid.get(uid) ?? []).slice(0, 100);
    return {
      uid,
      currency: 'INR',
      balancePaise,
      balanceInr: balancePaise / 100,
      spentPaise,
      spentInr: spentPaise / 100,
      totalDepositedPaise,
      totalDepositedInr: totalDepositedPaise / 100,
      totalOrders,
      ledgerCount: ledger.length,
      ledger,
      transactions,
      persistenceMode: this.persistenceMode,
      durable: this.durable,
      notice:
        'Database (DATABASE_URL) is not connected. Configure Neon PostgreSQL so wallet balances, orders, and tickets survive restarts.',
    };
  }

  async syncUserApiKey(uid: string, apiKey: string, email?: string): Promise<void> {
    const prevHash = this.apiKeyHashByUid.get(uid);
    if (prevHash) this.uidByApiKeyHash.delete(prevHash);
    const nextHash = hashApiKey(apiKey);
    this.apiKeyHashByUid.set(uid, nextHash);
    this.uidByApiKeyHash.set(nextHash, uid);
    if (email) this.emailByUid.set(uid, email.trim().toLowerCase());
  }

  async findUidByApiKey(apiKey: string): Promise<string | null> {
    return this.uidByApiKeyHash.get(hashApiKey(apiKey)) ?? null;
  }

  async listOrders(uid: string): Promise<SmmOrder[]> {
    return (this.ordersByUid.get(uid) ?? []).map((o) => ({ ...o }));
  }

  async getOrderByIdForUser(uid: string, orderId: number): Promise<SmmOrder | null> {
    const hit = (this.ordersByUid.get(uid) ?? []).find((o) => o.id === orderId);
    return hit ? { ...hit } : null;
  }

  async listOrderHistory(uid: string, orderId: number): Promise<OrderStatusHistoryItem[]> {
    const owns = (this.ordersByUid.get(uid) ?? []).some((o) => o.id === orderId);
    if (!owns) return [];
    return (this.historyByOrderId.get(orderId) ?? []).map((h) => ({ ...h }));
  }

  async listOrderHistoryForAdmin(orderId: number): Promise<OrderStatusHistoryItem[]> {
    return (this.historyByOrderId.get(orderId) ?? []).map((h) => ({ ...h }));
  }

  async listPendingSyncOrders(limit = 50): Promise<SmmOrder[]> {
    return Array.from(this.ordersByUid.values())
      .flat()
      .filter(
        (o) =>
          Boolean(o.providerOrderId) &&
          o.status !== 'Completed' &&
          o.status !== 'Cancelled' &&
          o.status !== 'Failed'
      )
      .slice(0, limit)
      .map((o) => ({ ...o }));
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
        const order: SmmOrder = {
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
          completedQuantity: 0,
          status: 'Pending',
          createdAt: now,
          dripFeed:
            item.dripRuns && item.dripRuns >= 2
              ? { runs: item.dripRuns, intervalMinutes: item.dripIntervalMinutes || 60 }
              : undefined,
          refillRequested: false,
          refillAllowed: item.refillAllowed,
          cancelAllowed: false,
          providerName: item.providerName ?? (item.providerServiceId ? 'luvsmm' : 'manual'),
          providerCurrency: item.providerCurrency ?? 'INR',
          exchangeRateToInr: item.exchangeRateToInr ?? 1,
          providerCostRaw: item.providerCostRaw ?? 0,
          providerServiceId: item.providerServiceId ?? null,
          providerOrderId: null,
          dispatchStatus: 'pending_dispatch',
          providerCostInr: costPaise / 100,
          profitInr: (item.chargePaise - costPaise) / 100,
          failureReason: null,
          estimatedCompletion: item.estimatedCompletion ?? null,
          providerRawStatus: null,
          lastSyncError: null,
          syncAttempts: 0,
          lastSyncedAt: null,
          deliveryCurve: item.deliveryCurve ?? null,
        };
        this.pushHistory(id, null, 'Pending', 'customer_order', `Order placed for ${item.quantity.toLocaleString()} units.`);
        return order;
      });

      this.balanceByUid.set(uid, nextBalance);
      this.spentByUid.set(uid, nextSpent);
      this.totalOrdersByUid.set(uid, nextTotalOrders);
      this.ordersByUid.set(uid, [...created.slice().reverse(), ...existing]);
      const firstId = created[0]?.id ?? 0;
      this.pushWalletTx(
        uid,
        'order_debit',
        -totalPaise,
        nextBalance,
        String(firstId),
        created.length === 1
          ? `Order #${firstId} (${items[0].serviceName})`
          : `Mass batch (${created.length} orders starting #${firstId})`
      );

      return {
        outcome: 'placed',
        orders: created,
        balancePaise: nextBalance,
        spentPaise: nextSpent,
        totalOrders: nextTotalOrders,
      };
    });
  }

  async requestOrderRefill(uid: string, orderId: number): Promise<SmmOrder | null> {
    return this.withLock(`acct:${uid}`, async () => {
      const list = this.ordersByUid.get(uid) ?? [];
      const target = list.find((o) => o.id === orderId);
      if (!target || !target.refillAllowed || target.status === 'Cancelled' || target.status === 'Failed') return null;
      const prev = target.status;
      target.refillRequested = true;
      if (target.status === 'Partial') target.status = 'In Progress';
      if (target.status !== prev) {
        this.pushHistory(target.id, prev, target.status, 'customer_order', 'Customer requested refill.');
      }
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
    const prevStatus = order.status;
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
      this.pushHistory(order.id, prevStatus, 'In Progress', 'provider_dispatch', 'Order dispatched to upstream provider.');
    }
    order.lastSyncedAt = new Date().toISOString();
    return { ...order };
  }

  async markOrderDispatchFailedAtomic(orderId: number, reason: string): Promise<SmmOrder | null> {
    const found = this.findOrderRef(orderId);
    if (!found) return null;
    return this.withLock(`acct:${found.uid}`, async () => {
      const { order, uid } = found;
      const prevStatus = order.status;
      if (order.status === 'Failed' || order.status === 'Cancelled') {
        return { ...order };
      }
      const cleanReason = reason.trim().slice(0, 240) || 'Provider rejected order';
      order.status = 'Failed';
      order.dispatchStatus = 'dispatch_failed';
      order.cancelAllowed = false;
      order.failureReason = cleanReason;
      order.lastSyncedAt = new Date().toISOString();

      this.pushHistory(
        order.id,
        prevStatus,
        'Failed',
        'provider_dispatch',
        `Dispatch failed (no automatic refund). Admin review required via Support Ticket.`
      );
      this.pushNotification(
        uid,
        'order_failed',
        `Order #${order.id} could not be processed upstream. No automatic refund is issued — please open a Support Ticket for review.`,
        order.id
      );

      return { ...order };
    });
  }

  async syncOrderStatusFromProviderAtomic(input: {
    orderId: number;
    status: OrderStatus;
    rawStatus?: string | null;
    startCount: number;
    remains: number | null;
    providerChargePaise: number | null;
    providerCurrency?: ProviderCurrency;
    exchangeRateToInr?: number;
    providerCostRaw?: number | null;
    source?: 'provider_sync' | 'cron_sync';
  }): Promise<{ order: SmmOrder; statusChanged: boolean } | null> {
    const found = this.findOrderRef(input.orderId);
    if (!found) return null;
    return this.withLock(`acct:${found.uid}`, async () => {
      const { order, uid } = found;
      const prevStatus = order.status;
      const source = input.source ?? 'provider_sync';
      if (order.status === 'Cancelled' || order.status === 'Failed') {
        order.lastSyncedAt = new Date().toISOString();
        return { order: { ...order }, statusChanged: false };
      }
      const chargePaise = Math.max(1, Math.round(order.chargeInr * 100));
      const fallbackRemains =
        order.remains > 0 && order.remains <= order.quantity ? order.remains : order.quantity;
      let nextRemains: number;
      if (input.status === 'Completed') {
        nextRemains = 0;
      } else if (input.remains === null || !Number.isFinite(input.remains)) {
        nextRemains = fallbackRemains;
      } else {
        const clamped = Math.max(0, Math.min(order.quantity, Math.floor(input.remains)));
        nextRemains =
          input.status !== 'Partial' && clamped === 0 ? fallbackRemains : clamped;
      }
      const clampedRemains = nextRemains;
      const completedQuantity = Math.max(0, order.quantity - nextRemains);

      order.status = input.status;
      order.startCount = input.startCount;
      order.remains = nextRemains;
      order.completedQuantity = completedQuantity;
      order.cancelAllowed = false;
      order.providerRawStatus = input.rawStatus ?? order.providerRawStatus ?? null;
      order.lastSyncError = null;
      order.syncAttempts = (order.syncAttempts ?? 0) + 1;
      if (input.providerCurrency) order.providerCurrency = input.providerCurrency;
      if (input.exchangeRateToInr !== undefined) order.exchangeRateToInr = input.exchangeRateToInr;
      if (input.providerCostRaw !== undefined && input.providerCostRaw !== null) {
        order.providerCostRaw = input.providerCostRaw;
      }
      if (input.providerChargePaise !== null) {
        order.providerCostInr = input.providerChargePaise / 100;
        order.profitInr = (chargePaise - input.providerChargePaise) / 100;
      }

      const statusChanged = input.status !== prevStatus;
      if (statusChanged) {
        this.pushHistory(
          order.id,
          prevStatus,
          input.status,
          source,
          input.status === 'Partial'
            ? `Provider reported Partial (${completedQuantity.toLocaleString()} delivered, ${clampedRemains.toLocaleString()} remaining). No automatic refund.`
            : input.status === 'Cancelled' || input.status === 'Failed'
              ? `Provider reported ${input.status}. No automatic refund — review via Support Ticket.`
              : `Status updated from ${prevStatus} to ${input.status}.`
        );
        if (input.status === 'Completed') {
          this.pushNotification(
            uid,
            'order_completed',
            `Order #${order.id} (${order.serviceName}) completed successfully.`,
            order.id
          );
        } else if (input.status === 'Partial') {
          this.pushNotification(
            uid,
            'order_partial',
            `Order #${order.id} finished partially (${clampedRemains.toLocaleString()} remaining). No automatic refund — open a Support Ticket if you need review.`,
            order.id
          );
        } else if (input.status === 'Failed') {
          this.pushNotification(
            uid,
            'order_failed',
            `Order #${order.id} was marked Failed upstream. No automatic refund — open a Support Ticket for review.`,
            order.id
          );
        } else if (input.status === 'Cancelled') {
          this.pushNotification(
            uid,
            'order_cancelled',
            `Order #${order.id} was marked Cancelled upstream. No automatic refund — open a Support Ticket for review.`,
            order.id
          );
        }
      }

      order.dispatchStatus = 'synced';
      order.lastSyncedAt = new Date().toISOString();
      return { order: { ...order }, statusChanged };
    });
  }

  async recordOrderSyncError(orderId: number, errorMessage: string): Promise<void> {
    const found = this.findOrderRef(orderId);
    if (!found) return;
    found.order.lastSyncError = errorMessage.trim().slice(0, 240);
    found.order.syncAttempts = (found.order.syncAttempts ?? 0) + 1;
    found.order.lastSyncedAt = new Date().toISOString();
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
      providerName: input.providerName ?? existing?.providerName ?? 'luvsmm',
      providerCurrency: input.providerCurrency ?? existing?.providerCurrency ?? 'USD',
      providerServiceId: input.providerServiceId,
      providerRatePer1kInr: input.providerRatePer1kInr,
      markupPercent: input.markupPercent,
      autoBatchEnabled: Boolean(input.autoBatchEnabled ?? existing?.autoBatchEnabled ?? false),
      batchSize:
        input.batchSize !== undefined
          ? input.batchSize
          : existing?.batchSize ?? null,
      batchIntervalMinutes:
        input.batchIntervalMinutes !== undefined
          ? input.batchIntervalMinutes
          : existing?.batchIntervalMinutes ?? null,
      batchJitterPercent:
        input.batchJitterPercent !== undefined
          ? input.batchJitterPercent
          : existing?.batchJitterPercent ?? 0,
      batchMinQuantity:
        input.batchMinQuantity !== undefined
          ? input.batchMinQuantity
          : existing?.batchMinQuantity ?? null,
    };
    this.catalogById.set(input.serviceId, next);
    return { ...next };
  }

  async listTickets(uid: string): Promise<SupportTicket[]> {
    const list = this.ticketsByUid.get(uid) ?? [];
    const remaining: Array<SupportTicket & { customerDeletedAt?: string | null }> = [];
    for (const t of list as Array<SupportTicket & { customerDeletedAt?: string | null }>) {
      // Auto-delete closed tickets after user has viewed them once
      if (t.status === 'Closed' && t.customerSeenClosedAt && !t.customerDeletedAt) {
        t.customerDeletedAt = new Date().toISOString();
      }
      if (t.customerDeletedAt) continue;
      remaining.push(t);
    }
    return remaining.map(({ internalNotes: _internalNotes, customerDeletedAt: _deleted, ...rest }) => ({
      ...rest,
      messages: [...rest.messages],
    }));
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
      isLocked: false,
      lockedAt: null,
      closedBy: null,
      customerSeenClosedAt: null,
      updatedAt: now,
      messages: [{ sender: 'user', text: input.message.trim(), time: now }],
    };
    const existing = this.ticketsByUid.get(uid) ?? [];
    this.ticketsByUid.set(uid, [ticket, ...existing]);
    return { ...ticket, messages: [...ticket.messages] };
  }

  async replyTicket(uid: string, ticketId: number, text: string): Promise<SupportTicket | 'locked' | null> {
    const list = this.ticketsByUid.get(uid) ?? [];
    const ticket = list.find((t) => t.id === ticketId) as
      | (SupportTicket & { customerDeletedAt?: string | null })
      | undefined;
    if (!ticket || ticket.customerDeletedAt) return null;
    if (ticket.status === 'Closed' || ticket.isLocked) {
      return 'locked';
    }
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
    ticket.status = 'Open';
    ticket.updatedAt = now;
    ticket.messages = [...ticket.messages, { sender: 'user', text: text.trim(), time: now }];
    return { ...ticket, messages: [...ticket.messages] };
  }

  async closeTicket(uid: string, ticketId: number): Promise<SupportTicket | null> {
    const list = this.ticketsByUid.get(uid) ?? [];
    const ticket = list.find((t) => t.id === ticketId) as
      | (SupportTicket & { customerDeletedAt?: string | null })
      | undefined;
    if (!ticket || ticket.customerDeletedAt) return null;
    if (ticket.status !== 'Closed') {
      const nowIso = new Date().toISOString();
      const now = nowIso.slice(0, 16).replace('T', ' ');
      ticket.status = 'Closed';
      ticket.isLocked = true;
      ticket.lockedAt = ticket.lockedAt ?? nowIso;
      ticket.closedBy = ticket.closedBy ?? 'customer';
      ticket.updatedAt = now;
    }
    return { ...ticket, messages: [...ticket.messages] };
  }

  async markClosedTicketsSeen(uid: string, ticketIds: number[]): Promise<void> {
    if (ticketIds.length === 0) return;
    const set = new Set(ticketIds);
    const list = this.ticketsByUid.get(uid) ?? [];
    const nowIso = new Date().toISOString();
    for (const t of list) {
      if (set.has(t.id) && t.status === 'Closed' && !t.customerSeenClosedAt) {
        t.customerSeenClosedAt = nowIso;
      }
    }
  }

  async dismissClosedTicket(uid: string, ticketId: number): Promise<boolean> {
    const list = this.ticketsByUid.get(uid) ?? [];
    const hit = list.find((t) => t.id === ticketId) as
      | (SupportTicket & { customerDeletedAt?: string | null })
      | undefined;
    if (!hit || hit.status !== 'Closed') return false;
    const nowIso = new Date().toISOString();
    hit.customerSeenClosedAt = hit.customerSeenClosedAt ?? nowIso;
    hit.customerDeletedAt = nowIso;
    return true;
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

  async getAdminStaffProfile(email: string): Promise<{
    active: boolean;
    otpEmail: string | null;
    permissions: AdminPermission[] | null;
  } | null> {
    const row = this.staffByEmail.get(email.trim().toLowerCase());
    if (!row) return null;
    return {
      active: Boolean(row.active),
      otpEmail: row.otpEmail ?? null,
      permissions: row.permissions === undefined ? null : row.permissions === null ? null : [...row.permissions],
    };
  }

  async listAdminStaff(): Promise<AdminStaffMember[]> {
    return Array.from(this.staffByEmail.values()).map((s) => ({
      ...s,
      otpEmail: s.otpEmail ?? null,
      permissions: Array.isArray(s.permissions) ? [...s.permissions] : s.permissions ?? null,
    }));
  }

  async upsertAdminStaff(input: {
    email: string;
    role: 'owner' | 'staff';
    active: boolean;
    otpEmail?: string | null;
    permissions?: AdminPermission[] | null;
    addedBy: string;
  }): Promise<AdminStaffMember> {
    const cleanEmail = input.email.trim().toLowerCase();
    const existing = this.staffByEmail.get(cleanEmail);
    const nextOtpEmail =
      input.otpEmail !== undefined
        ? input.otpEmail
          ? input.otpEmail.trim().toLowerCase()
          : null
        : existing?.otpEmail ?? null;
    const nextPermissions =
      input.permissions !== undefined
        ? Array.isArray(input.permissions)
          ? [...input.permissions]
          : null
        : existing?.permissions ?? null;
    const row: AdminStaffMember = {
      email: cleanEmail,
      role: input.role,
      active: input.active,
      otpEmail: nextOtpEmail,
      permissions: nextPermissions,
      addedBy: input.addedBy,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };
    this.staffByEmail.set(cleanEmail, row);
    return {
      ...row,
      permissions: Array.isArray(row.permissions) ? [...row.permissions] : row.permissions ?? null,
    };
  }

  async createAdminOtpChallenge(input: {
    challengeId: string;
    actorEmail: string;
    purpose: AdminOtpPurpose;
    actionHash: string;
    actionSummary: string;
    codeHash: string;
    maxAttempts: number;
    expiresAt: string;
  }): Promise<void> {
    const cleanEmail = input.actorEmail.trim().toLowerCase();
    const nowIso = new Date().toISOString();
    // Invalidate any prior active OTP for the same actor + purpose + action
    for (const existing of this.adminOtps.values()) {
      if (
        !existing.consumedAt &&
        existing.actorEmail === cleanEmail &&
        existing.purpose === input.purpose &&
        existing.actionHash === input.actionHash
      ) {
        existing.consumedAt = nowIso;
      }
    }
    this.adminOtps.set(input.challengeId, {
      challengeId: input.challengeId,
      actorEmail: cleanEmail,
      purpose: input.purpose,
      actionHash: input.actionHash,
      actionSummary: input.actionSummary,
      codeHash: input.codeHash,
      attempts: 0,
      maxAttempts: input.maxAttempts,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: nowIso,
    });
  }

  async getLatestAdminOtpTimestamp(
    actorEmail: string,
    purpose: AdminOtpPurpose,
    actionHash: string
  ): Promise<number | null> {
    const cleanEmail = actorEmail.trim().toLowerCase();
    let latest: number | null = null;
    for (const row of this.adminOtps.values()) {
      if (
        row.actorEmail === cleanEmail &&
        row.purpose === purpose &&
        row.actionHash === actionHash
      ) {
        const ts = Date.parse(row.createdAt);
        if (Number.isFinite(ts) && (latest === null || ts > latest)) {
          latest = ts;
        }
      }
    }
    return latest;
  }

  async verifyAndConsumeAdminOtp(input: {
    challengeId: string;
    actorEmail: string;
    purpose: AdminOtpPurpose;
    actionHash: string;
    codeHash: string;
  }): Promise<
    | { ok: true }
    | { ok: false; reason: 'not_found' | 'expired' | 'consumed' | 'locked' | 'mismatch' | 'wrong_scope'; error: string }
  > {
    return this.withLock(`otp:${input.challengeId}`, async () => {
      const row = this.adminOtps.get(input.challengeId);
      if (!row) {
        return { ok: false, reason: 'not_found', error: 'OTP challenge not found. Please request a new OTP.' };
      }
      const cleanEmail = input.actorEmail.trim().toLowerCase();
      if (row.actorEmail !== cleanEmail || row.purpose !== input.purpose || row.actionHash !== input.actionHash) {
        return {
          ok: false,
          reason: 'wrong_scope',
          error: 'This OTP does not match the requested action or account. Please request a fresh OTP.',
        };
      }
      if (row.consumedAt) {
        return { ok: false, reason: 'consumed', error: 'This OTP has already been used. Please request a new OTP.' };
      }
      if (Date.now() > Date.parse(row.expiresAt)) {
        return { ok: false, reason: 'expired', error: 'This OTP has expired. Please request a new OTP.' };
      }
      if (row.attempts >= row.maxAttempts) {
        return {
          ok: false,
          reason: 'locked',
          error: 'Too many invalid OTP attempts. Please request a new OTP.',
        };
      }
      if (!timingSafeHexEqual(row.codeHash, input.codeHash)) {
        row.attempts += 1;
        const left = Math.max(0, row.maxAttempts - row.attempts);
        return {
          ok: false,
          reason: left === 0 ? 'locked' : 'mismatch',
          error:
            left === 0
              ? 'Too many invalid OTP attempts. This code is locked — request a new OTP.'
              : `Invalid OTP code. ${left} attempt(s) remaining.`,
        };
      }
      row.consumedAt = new Date().toISOString();
      return { ok: true };
    });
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
    let totalOrderSpendingPaise = 0;
    for (const s of this.spentByUid.values()) totalOrderSpendingPaise += s;
    let totalDepositsPaise = 0;
    let promoBonusesPaise = 0;
    for (const entries of this.ledgerByUid.values()) {
      for (const e of entries) {
        totalDepositsPaise += e.verifiedAmountPaise;
        promoBonusesPaise += e.bonusPaise;
      }
    }
    let totalRevenuePaise = 0;
    let totalCostPaise = 0;
    let pendingOrders = 0;
    let failedOrders = 0;
    for (const o of allOrders) {
      totalRevenuePaise += Math.round(o.chargeInr * 100);
      totalCostPaise += Math.round((o.providerCostInr ?? 0) * 100);
      if (o.status === 'Pending' || o.status === 'In Progress' || o.status === 'Processing') {
        pendingOrders += 1;
      }
      if (o.status === 'Failed') {
        failedOrders += 1;
      }
    }
    const grossMarginPaise = totalRevenuePaise - totalCostPaise;

    let manualCreditsPaise = 0;
    let manualDebitsPaise = 0;
    for (const adj of this.manualAdjustments) {
      const p = Math.round(adj.deltaInr * 100);
      if (p > 0) manualCreditsPaise += p;
      else manualDebitsPaise += Math.abs(p);
    }
    const manualNetPaise = manualCreditsPaise - manualDebitsPaise;

    let gatewayFeesPaise = 0;
    let providerTopupsPaise = 0;
    let otherExpensesPaise = 0;
    for (const exp of this.businessExpenses) {
      const p = Math.round(exp.amountInr * 100);
      if (exp.category === 'gateway_fee') gatewayFeesPaise += p;
      else if (exp.category === 'provider_topup') providerTopupsPaise += p;
      else otherExpensesPaise += p;
    }

    const netProfitPaise =
      grossMarginPaise - promoBonusesPaise - gatewayFeesPaise - otherExpensesPaise - manualNetPaise;

    const openTickets = Array.from(this.ticketsByUid.values())
      .flat()
      .filter((t) => t.status === 'Open' || t.status === 'Under Review').length;
    const newInquiries = this.inquiries.filter((i) => i.status === 'New').length;
    const unpaidQrSessions = Array.from(this.sessions.values()).filter(
      (s) => s.status !== 'paid' && s.status !== 'cancelled'
    ).length;
    const uids = new Set([...this.balanceByUid.keys(), ...this.ordersByUid.keys()]);
    return {
      totalUsers: uids.size,
      totalWalletLiabilityInr: totalWalletLiabilityPaise / 100,
      totalDepositsInr: totalDepositsPaise / 100,
      totalOrderSpendingInr: totalOrderSpendingPaise / 100,
      totalOrders: allOrders.length,
      pendingOrders,
      failedOrders,
      totalRevenueInr: totalRevenuePaise / 100,
      totalProviderCostInr: totalCostPaise / 100,
      grossMarginInr: grossMarginPaise / 100,
      promoBonusesInr: promoBonusesPaise / 100,
      manualAdjustmentCreditsInr: manualCreditsPaise / 100,
      manualAdjustmentDebitsInr: manualDebitsPaise / 100,
      manualAdjustmentsNetInr: manualNetPaise / 100,
      gatewayFeesInr: gatewayFeesPaise / 100,
      providerTopupsInr: providerTopupsPaise / 100,
      otherExpensesInr: otherExpensesPaise / 100,
      netProfitInr: netProfitPaise / 100,
      openTickets,
      newInquiries,
      unpaidQrSessions,
    };
  }

  async listAllOrdersForAdmin(limit = 200): Promise<SmmOrder[]> {
    const emailByUid = new Map<string, string>(this.emailByUid);
    for (const sess of this.sessions.values()) {
      if (sess.email) emailByUid.set(sess.uid, sess.email);
    }
    return Array.from(this.ordersByUid.values())
      .flat()
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((o) => {
        const customerEmail = o.uid ? emailByUid.get(o.uid) ?? null : null;
        const batches = this.batchesByOrderId.get(o.id);
        if (!batches || batches.length === 0) return { ...o, customerEmail };
        let scheduled = 0;
        let dispatched = 0;
        let completed = 0;
        let failed = 0;
        let cancelled = 0;
        let nextScheduledAt: string | null = null;
        for (const b of batches) {
          if (b.status === 'scheduled' || b.status === 'dispatching') {
            scheduled += 1;
            if (!nextScheduledAt || b.scheduledAt < nextScheduledAt) {
              nextScheduledAt = b.scheduledAt;
            }
          } else if (b.status === 'dispatched' || b.status === 'partial') {
            dispatched += 1;
          } else if (b.status === 'completed') {
            completed += 1;
          } else if (b.status === 'failed') {
            failed += 1;
          } else if (b.status === 'cancelled') {
            cancelled += 1;
          }
        }
        return {
          ...o,
          customerEmail,
          batchSummary: {
            totalBatches: batches.length,
            scheduled,
            dispatched,
            completed,
            failed,
            cancelled,
            nextScheduledAt,
          },
        };
      });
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
    actorEmail: string;
  }): Promise<{ order: SmmOrder } | null> {
    const found = this.findOrderRef(input.orderId);
    if (!found) return null;
    const { order } = found;
    const prevStatus = order.status;
    if (input.status) {
      order.status = input.status;
      if (input.status === 'Completed') {
        order.remains = 0;
        order.completedQuantity = order.quantity;
        order.cancelAllowed = false;
      } else if (input.status !== 'Partial' && order.remains === 0 && order.quantity > 0) {
        order.remains = order.quantity;
        order.completedQuantity = 0;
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
    if (input.status && input.status !== prevStatus) {
      this.pushHistory(order.id, prevStatus, input.status, 'admin', `Updated by ${input.actorEmail}.`);
    }
    await this.logAdminAction({
      actorEmail: input.actorEmail,
      action: 'order_admin_update',
      targetType: 'smm_order',
      targetId: String(input.orderId),
      details: { status: order.status, dispatchStatus: order.dispatchStatus },
    });
    return { order: { ...order } };
  }

  async listAllCustomersForAdmin(limit = 200): Promise<AdminCustomerSummary[]> {
    const emailByUid = new Map<string, string>(this.emailByUid);
    for (const sess of this.sessions.values()) {
      if (sess.email) emailByUid.set(sess.uid, sess.email);
    }
    const uids = new Set([
      ...this.balanceByUid.keys(),
      ...this.ordersByUid.keys(),
      ...this.ledgerByUid.keys(),
      ...Array.from(this.sessions.values()).map((s) => s.uid),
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

  async applyManualAdjustmentAtomic(input: {
    uid: string;
    deltaPaise: number;
    reason: string;
    actorEmail: string;
    idempotencyKey: string;
    orderId?: number | null;
    ticketId?: number | null;
    sessionId?: string | null;
  }): Promise<{
    ok: boolean;
    duplicate?: boolean;
    balancePaise: number;
    adjustment?: ManualAdjustmentRecord;
    error?: string;
  }> {
    return this.withLock(`acct:${input.uid}`, async () => {
      const cleanKey = input.idempotencyKey.trim();
      if (this.adjustmentKeys.has(cleanKey)) {
        return {
          ok: false,
          duplicate: true,
          balancePaise: this.balanceByUid.get(input.uid) ?? 0,
          error: 'This manual adjustment key was already processed (duplicate blocked).',
        };
      }
      const cur = this.balanceByUid.get(input.uid) ?? 0;
      const next = cur + input.deltaPaise;
      if (next < 0) {
        return { ok: false, balancePaise: cur, error: 'Wallet balance cannot go below ₹0.00.' };
      }
      this.balanceByUid.set(input.uid, next);
      this.adjustmentKeys.add(cleanKey);

      const txType = input.deltaPaise >= 0 ? 'manual_adjustment_credit' : 'manual_adjustment_debit';
      const tx = this.pushWalletTx(
        input.uid,
        txType,
        input.deltaPaise,
        next,
        input.orderId
          ? `ORDER-${input.orderId}`
          : input.ticketId
            ? `TKT-${input.ticketId}`
            : input.sessionId
              ? `SESS-${input.sessionId}`
              : cleanKey,
        `Manual adjustment by ${input.actorEmail}: ${input.reason}`
      );
      const adjustment: ManualAdjustmentRecord = {
        adjustmentId: `ADJ_${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
        idempotencyKey: cleanKey,
        uid: input.uid,
        orderId: input.orderId ?? null,
        ticketId: input.ticketId ?? null,
        deltaInr: input.deltaPaise / 100,
        reason: input.reason,
        actorEmail: input.actorEmail,
        txId: tx.txId,
        createdAt: new Date().toISOString(),
      };
      this.manualAdjustments.unshift(adjustment);
      this.pushNotification(
        input.uid,
        'manual_adjustment',
        `A manual wallet adjustment of ${input.deltaPaise >= 0 ? '+' : '-'}₹${(Math.abs(input.deltaPaise) / 100).toFixed(2)} was applied by support: ${input.reason}`,
        input.orderId ?? null
      );
      await this.logAdminAction({
        actorEmail: input.actorEmail,
        action: txType,
        targetType: 'wallet_account',
        targetId: input.uid,
        details: {
          adjustmentId: adjustment.adjustmentId,
          idempotencyKey: cleanKey,
          deltaPaise: input.deltaPaise,
          balanceAfterPaise: next,
          orderId: input.orderId ?? null,
          ticketId: input.ticketId ?? null,
          sessionId: input.sessionId ?? null,
          reason: input.reason,
        },
      });
      let targetSessionId = input.sessionId?.trim() || null;
      if (!targetSessionId) {
        const match = input.reason.match(/(?:reconciliation for|session:?\s*|order:?\s*)([a-zA-Z0-9_-]{6,64})/i);
        if (match && match[1]) targetSessionId = match[1];
      }
      if (targetSessionId) {
        let sess = this.sessions.get(targetSessionId);
        if (!sess) {
          for (const s of this.sessions.values()) {
            if (s.externalOrderId === targetSessionId || s.sessionId === targetSessionId) {
              sess = s;
              break;
            }
          }
        }
        if (sess) {
          sess.status = 'paid';
          sess.paymentRef = sess.paymentRef || adjustment.adjustmentId;
          sess.creditedAt = sess.creditedAt || new Date().toISOString();
        }
      }
      return { ok: true, balancePaise: next, adjustment };
    });
  }

  async listManualAdjustments(limit = 100): Promise<ManualAdjustmentRecord[]> {
    return this.manualAdjustments.slice(0, limit).map((a) => ({ ...a }));
  }

  async recordBusinessExpense(input: {
    category: BusinessExpenseCategory;
    amountPaise: number;
    description: string;
    referenceId?: string | null;
    recordedBy: string;
  }): Promise<BusinessExpenseRecord> {
    const rec: BusinessExpenseRecord = {
      id: this.nextExpenseId++,
      category: input.category,
      amountInr: input.amountPaise / 100,
      description: input.description.trim().slice(0, 240),
      referenceId: input.referenceId?.trim() || null,
      recordedBy: input.recordedBy,
      createdAt: new Date().toISOString(),
    };
    this.businessExpenses.unshift(rec);
    await this.logAdminAction({
      actorEmail: input.recordedBy,
      action: 'business_expense_recorded',
      targetType: 'business_expense',
      targetId: String(rec.id),
      details: { category: rec.category, amountPaise: input.amountPaise },
    });
    return { ...rec };
  }

  async listBusinessExpenses(limit = 100): Promise<BusinessExpenseRecord[]> {
    return this.businessExpenses.slice(0, limit).map((e) => ({ ...e }));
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
        payableAmountInr: s.payableAmountInr,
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
        out.push({
          ...t,
          uid,
          messages: [...t.messages],
          internalNotes: t.internalNotes ? [...t.internalNotes] : [],
        });
      }
    }
    return out.sort((a, b) => b.id - a.id).slice(0, limit);
  }

  async adminReplyTicket(input: {
    ticketId: number;
    text: string;
    status?: SupportTicket['status'];
    actorEmail: string;
  }): Promise<SupportTicket | 'locked' | null> {
    for (const [uid, list] of this.ticketsByUid.entries()) {
      const hit = list.find((t) => t.id === input.ticketId);
      if (!hit) continue;
      if (hit.status === 'Closed' || hit.isLocked) {
        return 'locked';
      }
      const nowIso = new Date().toISOString();
      const now = nowIso.slice(0, 16).replace('T', ' ');
      hit.status = input.status ?? 'Awaiting Customer';
      if (hit.status === 'Closed') {
        hit.isLocked = true;
        hit.lockedAt = hit.lockedAt ?? nowIso;
        hit.closedBy = hit.closedBy ?? 'admin';
      }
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
      return { ...hit, messages: [...hit.messages], internalNotes: hit.internalNotes ? [...hit.internalNotes] : [] };
    }
    return null;
  }

  async adminCloseTicket(input: {
    ticketId: number;
    actorEmail: string;
    note?: string;
  }): Promise<SupportTicket | null> {
    for (const [uid, list] of this.ticketsByUid.entries()) {
      const hit = list.find((t) => t.id === input.ticketId);
      if (!hit) continue;
      const nowIso = new Date().toISOString();
      const now = nowIso.slice(0, 16).replace('T', ' ');
      hit.status = 'Closed';
      hit.isLocked = true;
      hit.lockedAt = hit.lockedAt ?? nowIso;
      hit.closedBy = hit.closedBy ?? 'admin';
      hit.updatedAt = now;
      if (input.note && input.note.trim()) {
        hit.messages = [...hit.messages, { sender: 'support', text: input.note.trim(), time: now }];
      }
      this.pushNotification(
        uid,
        'ticket_replied',
        `Ticket #${hit.id} was closed & locked by support. View the final notice once in Support Tickets.`,
        null
      );
      await this.logAdminAction({
        actorEmail: input.actorEmail,
        action: 'ticket_closed_locked',
        targetType: 'support_ticket',
        targetId: String(input.ticketId),
      });
      return { ...hit, messages: [...hit.messages], internalNotes: hit.internalNotes ? [...hit.internalNotes] : [] };
    }
    return null;
  }

  async adminDeleteTicket(input: {
    ticketId: number;
    actorEmail: string;
  }): Promise<boolean> {
    for (const [uid, list] of this.ticketsByUid.entries()) {
      const idx = list.findIndex((t) => t.id === input.ticketId);
      if (idx === -1) continue;
      if (list[idx].status !== 'Closed') return false;
      list.splice(idx, 1);
      this.ticketsByUid.set(uid, list);
      await this.logAdminAction({
        actorEmail: input.actorEmail,
        action: 'ticket_deleted_from_history',
        targetType: 'support_ticket',
        targetId: String(input.ticketId),
      });
      return true;
    }
    return false;
  }

  async adminAddTicketInternalNote(input: {
    ticketId: number;
    text: string;
    actorEmail: string;
  }): Promise<SupportTicket | null> {
    for (const list of this.ticketsByUid.values()) {
      const hit = list.find((t) => t.id === input.ticketId);
      if (!hit) continue;
      const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
      hit.internalNotes = [
        ...(hit.internalNotes ?? []),
        { actorEmail: input.actorEmail, text: input.text.trim(), time: now },
      ];
      await this.logAdminAction({
        actorEmail: input.actorEmail,
        action: 'ticket_internal_note_added',
        targetType: 'support_ticket',
        targetId: String(input.ticketId),
        details: { noteLength: input.text.trim().length },
      });
      return { ...hit, messages: [...hit.messages], internalNotes: [...hit.internalNotes] };
    }
    return null;
  }

  private findBatchRef(batchId: number): OrderBatchRecord | null {
    for (const list of this.batchesByOrderId.values()) {
      const hit = list.find((b) => b.batchId === batchId);
      if (hit) return hit;
    }
    return null;
  }

  async createOrderBatches(orderId: number, batches: PlannedBatch[]): Promise<OrderBatchRecord[]> {
    const nowIso = new Date().toISOString();
    const created: OrderBatchRecord[] = batches.map((b) => ({
      batchId: this.nextBatchId++,
      orderId,
      batchIndex: b.batchIndex,
      totalBatches: b.totalBatches,
      quantity: b.quantity,
      scheduledAt: new Date(b.scheduledAtMs).toISOString(),
      status: 'scheduled',
      providerOrderId: null,
      providerRawStatus: null,
      remains: b.quantity,
      completedQuantity: 0,
      providerCostPaise: 0,
      attempts: 0,
      lastError: null,
      dispatchedAt: null,
      syncedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    }));
    this.batchesByOrderId.set(orderId, created);
    return created.map((b) => ({ ...b }));
  }

  async listOrderBatches(orderId: number): Promise<OrderBatchRecord[]> {
    const list = this.batchesByOrderId.get(orderId) ?? [];
    return [...list].sort((a, b) => a.batchIndex - b.batchIndex).map((b) => ({ ...b }));
  }

  async listBatchedOrderIds(orderIds: number[]): Promise<Set<number>> {
    const batched = new Set<number>();
    for (const id of orderIds) {
      const list = this.batchesByOrderId.get(id);
      if (list && list.length > 0) batched.add(id);
    }
    return batched;
  }

  async claimDueOrderBatches(
    limit = 20,
    options?: { batchId?: number; forceNow?: boolean }
  ): Promise<Array<OrderBatchRecord & { order: SmmOrder }>> {
    return this.withLock('batch_claim_mutex', async () => {
      const nowMs = Date.now();
      const candidates: OrderBatchRecord[] = [];
      for (const list of this.batchesByOrderId.values()) {
        for (const b of list) {
          if (b.status !== 'scheduled') continue;
          if (options?.batchId !== undefined) {
            if (b.batchId !== options.batchId) continue;
            if (!options.forceNow && new Date(b.scheduledAt).getTime() > nowMs) continue;
          } else if (new Date(b.scheduledAt).getTime() > nowMs) {
            continue;
          }
          candidates.push(b);
        }
      }
      candidates.sort(
        (a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
      );
      const claimed: Array<OrderBatchRecord & { order: SmmOrder }> = [];
      for (const b of candidates.slice(0, Math.max(1, limit))) {
        const orderRef = this.findOrderRef(b.orderId);
        if (!orderRef || orderRef.order.status === 'Cancelled') continue;
        b.status = 'dispatching';
        b.attempts += 1;
        b.updatedAt = new Date().toISOString();
        claimed.push({ ...b, order: { ...orderRef.order } });
      }
      return claimed;
    });
  }

  async recordOrderBatchDispatchResult(input: {
    batchId: number;
    status: 'dispatched' | 'scheduled' | 'failed';
    providerOrderId?: string | null;
    lastError?: string | null;
    nextScheduledAtMs?: number;
  }): Promise<OrderBatchRecord | null> {
    const batch = this.findBatchRef(input.batchId);
    if (!batch) return null;
    const nowIso = new Date().toISOString();
    batch.status = input.status;
    if (input.providerOrderId !== undefined) batch.providerOrderId = input.providerOrderId;
    batch.lastError = input.lastError ?? null;
    if (input.status === 'dispatched') {
      batch.dispatchedAt = nowIso;
    }
    if (input.nextScheduledAtMs !== undefined) {
      batch.scheduledAt = new Date(input.nextScheduledAtMs).toISOString();
    }
    batch.updatedAt = nowIso;
    return { ...batch };
  }

  async listActiveDispatchedBatches(
    limit = 100,
    orderId?: number
  ): Promise<Array<OrderBatchRecord & { order: SmmOrder }>> {
    const results: Array<OrderBatchRecord & { order: SmmOrder }> = [];
    for (const [oid, list] of this.batchesByOrderId.entries()) {
      if (orderId !== undefined && oid !== orderId) continue;
      const orderRef = this.findOrderRef(oid);
      if (!orderRef) continue;
      for (const b of list) {
        if (
          (b.status === 'dispatched' || b.status === 'partial') &&
          b.providerOrderId
        ) {
          results.push({ ...b, order: { ...orderRef.order } });
        }
      }
    }
    return results.slice(0, Math.max(1, limit));
  }

  async updateOrderBatchSyncResult(input: {
    batchId: number;
    status: OrderBatchStatus;
    providerRawStatus?: string | null;
    remains: number;
    completedQuantity: number;
    providerCostPaise: number;
  }): Promise<OrderBatchRecord | null> {
    const batch = this.findBatchRef(input.batchId);
    if (!batch) return null;
    const nowIso = new Date().toISOString();
    batch.status = input.status;
    if (input.providerRawStatus !== undefined) {
      batch.providerRawStatus = input.providerRawStatus;
    }
    batch.remains = Math.max(0, Math.min(batch.quantity, Math.floor(input.remains)));
    batch.completedQuantity = Math.max(
      0,
      Math.min(batch.quantity, Math.floor(input.completedQuantity))
    );
    batch.providerCostPaise = Math.max(0, Math.floor(input.providerCostPaise));
    batch.lastError = null;
    batch.syncedAt = nowIso;
    batch.updatedAt = nowIso;
    return { ...batch };
  }

  async recalculateParentOrderFromBatches(
    orderId: number,
    source: 'provider_dispatch' | 'provider_sync' | 'cron_sync' | 'admin' = 'provider_sync'
  ): Promise<SmmOrder | null> {
    const orderRef = this.findOrderRef(orderId);
    const batches = this.batchesByOrderId.get(orderId);
    if (!orderRef || !batches || batches.length === 0) return orderRef ? { ...orderRef.order } : null;
    const order = orderRef.order;
    const prevStatus = order.status;

    let totalRemains = 0;
    let totalCompleted = 0;
    let totalCostPaise = 0;
    let hasActive = false;
    let hasCompleted = false;
    let hasFailedOrCancelled = false;
    let firstProviderOrderId: string | null = null;
    let completedBatches = 0;
    let dispatchedOrDone = 0;

    for (const b of batches) {
      const safeWaveRemains =
        b.status === 'completed'
          ? 0
          : b.status !== 'partial' && b.remains === 0 && b.quantity > 0
            ? b.quantity
            : b.remains;
      const safeWaveCompleted =
        b.status === 'completed'
          ? b.quantity
          : Math.max(0, b.quantity - safeWaveRemains);
      totalRemains += safeWaveRemains;
      totalCompleted += safeWaveCompleted;
      totalCostPaise += b.providerCostPaise;
      if (b.providerOrderId && !firstProviderOrderId) {
        firstProviderOrderId = b.providerOrderId;
      }
      if (b.status === 'scheduled' || b.status === 'dispatching' || b.status === 'dispatched' || b.status === 'partial') {
        hasActive = true;
      }
      if (b.status === 'dispatched' || b.status === 'completed' || b.status === 'partial') {
        dispatchedOrDone += 1;
      }
      if (b.status === 'completed') {
        hasCompleted = true;
        completedBatches += 1;
      }
      if (b.status === 'failed' || b.status === 'cancelled') {
        hasFailedOrCancelled = true;
      }
    }

    let nextStatus: OrderStatus = order.status;
    if (completedBatches === batches.length) {
      nextStatus = 'Completed';
    } else if (hasActive) {
      nextStatus = dispatchedOrDone > 0 ? 'In Progress' : 'Pending';
    } else if (hasCompleted || (totalCompleted > 0 && hasFailedOrCancelled)) {
      nextStatus = 'Partial';
    } else if (batches.every((b) => b.status === 'cancelled')) {
      nextStatus = 'Cancelled';
    } else if (batches.some((b) => b.status === 'failed')) {
      nextStatus = 'Failed';
    }

    order.remains = Math.max(0, Math.min(order.quantity, totalRemains));
    order.completedQuantity = Math.max(0, Math.min(order.quantity, totalCompleted));
    order.providerCostInr = totalCostPaise / 100;
    order.profitInr = (Math.round(order.chargeInr * 100) - totalCostPaise) / 100;
    order.status = nextStatus;
    if (firstProviderOrderId && !order.providerOrderId) {
      order.providerOrderId = firstProviderOrderId;
    }
    if (dispatchedOrDone > 0) {
      order.dispatchStatus = nextStatus === 'Completed' ? 'synced' : 'dispatched';
    } else if (batches.some((b) => b.status === 'failed')) {
      order.dispatchStatus = 'dispatch_failed';
    }
    order.lastSyncedAt = new Date().toISOString();

    if (prevStatus !== nextStatus) {
      this.pushHistory(
        orderId,
        prevStatus,
        nextStatus,
        source,
        `Batch update: ${completedBatches}/${batches.length} waves completed upstream`
      );
    }
    return { ...order };
  }

  async cancelScheduledBatchesForOrder(
    orderId: number,
    actorEmail: string
  ): Promise<{ cancelledCount: number; order: SmmOrder | null }> {
    const batches = this.batchesByOrderId.get(orderId) ?? [];
    let cancelledCount = 0;
    const nowIso = new Date().toISOString();
    for (const b of batches) {
      if (b.status === 'scheduled') {
        b.status = 'cancelled';
        b.lastError = `Cancelled by ${actorEmail}`;
        b.updatedAt = nowIso;
        cancelledCount += 1;
      }
    }
    await this.logAdminAction({
      actorEmail,
      action: 'order_batches_cancelled',
      targetType: 'smm_order',
      targetId: String(orderId),
      details: { cancelledCount },
    });
    const order = await this.recalculateParentOrderFromBatches(orderId, 'admin');
    return { cancelledCount, order };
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
