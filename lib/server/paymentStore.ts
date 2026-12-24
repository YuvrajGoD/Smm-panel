import crypto from 'node:crypto';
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
  ledgerCount: number;
  ledger: WalletLedgerEntry[];
  persistenceMode: WalletPersistenceMode;
  durable: boolean;
  notice: string;
}

/**
 * Durable-ready storage contract for server-authoritative payment sessions,
 * immutable financial ledger entries, and atomic idempotent wallet credits.
 *
 * Starter Tier (current): uses `EphemeralSerializedStore` (single-process in-memory
 * mutex). Does NOT claim cross-restart or multi-instance durability.
 * Production Blaze / SQL upgrade: plug in a Firestore Admin transaction or Postgres
 * serializable transaction adapter implementing this exact interface.
 */
export interface PaymentStore {
  readonly persistenceMode: WalletPersistenceMode;
  readonly durable: boolean;
  saveSession(record: QrSessionRecord): Promise<void>;
  getSession(sessionId: string): Promise<QrSessionRecord | null>;
  findSessionByExternalOrderId(externalOrderId: string): Promise<QrSessionRecord | null>;
  markSessionExpired(sessionId: string): Promise<void>;
  applyServerVerifiedCreditAtomic(input: AtomicCreditInput): Promise<AtomicCreditResult>;
  getWalletSummary(uid: string): Promise<WalletSummary>;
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
  private readonly locks = new Map<string, Promise<unknown>>();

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

  /**
   * Serializes credit settlement so concurrent webhook + poll deliveries for the
   * same order OR same UTR/transaction reference can NEVER double-credit.
   */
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
    const ledger = (this.ledgerByUid.get(uid) ?? []).slice(0, 100);
    return {
      uid,
      currency: 'INR',
      balancePaise,
      balanceInr: balancePaise / 100,
      ledgerCount: ledger.length,
      ledger,
      persistenceMode: this.persistenceMode,
      durable: this.durable,
      notice:
        'Server-verified credits use an ephemeral single-process store on AI Studio Starter Tier. Enable Firebase Admin Firestore transactions or a hosted SQL database before accepting real customer money.',
    };
  }
}

let ephemeralStore: PaymentStore = new EphemeralSerializedStore();
let neonStoreInstance: NeonPaymentStore | null = null;
let overrideStoreForTests: PaymentStore | null = null;

export function getDatabaseUrl(): string | null {
  const raw = (process.env.DATABASE_URL || '').trim();
  if (!raw || !isValidPostgresUrl(raw)) return null;
  return raw;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(getDatabaseUrl());
}

export function isProductionDatabaseMissing(): boolean {
  return process.env.VERCEL_ENV === 'production' && !isDatabaseConfigured();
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

