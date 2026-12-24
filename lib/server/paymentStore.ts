import crypto from 'node:crypto';
import type {
  ChildPanelOrder,
  CurrencyCode,
  PlatformKey,
  SmmOrder,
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
  private readonly locks = new Map<string, Promise<unknown>>();
  private nextOrderId = 100001;
  private nextTicketId = 1001;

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
        return {
          id,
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
